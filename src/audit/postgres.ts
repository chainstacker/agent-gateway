import { readFileSync } from 'node:fs';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import pg from 'pg';
import { sanitizeEvent, type AuditEvent, type AuditQuery, type AuditRecord, type AuditStore } from './store.js';

/**
 * Versioned, forward-only migrations. Applied at startup under a Postgres
 * advisory lock so several ECS tasks starting together don't race.
 */
export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE audit_events (
        id          BIGSERIAL PRIMARY KEY,
        at          TIMESTAMPTZ NOT NULL DEFAULT now(),
        type        TEXT NOT NULL CHECK (type IN ('login_succeeded', 'login_failed', 'tool_call')),
        actor       TEXT NOT NULL,
        request_id  TEXT NOT NULL,
        tool        TEXT,
        status      TEXT CHECK (status IN ('ok', 'error', 'denied')),
        reason_code TEXT,
        target      TEXT
      );
      CREATE INDEX audit_events_actor_id_idx ON audit_events (actor, id DESC);
      CREATE INDEX audit_events_at_idx ON audit_events (at DESC);

      -- Append-only: rows can be inserted and read, never changed or removed by the app.
      CREATE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'audit_events is append-only';
      END $$;
      CREATE TRIGGER audit_events_no_update_delete
        BEFORE UPDATE OR DELETE ON audit_events
        FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
    `,
  },
];

const LOCK_ID = 727_001; // arbitrary, constant per application

export interface PostgresOptions {
  connectionString?: string;
  sslMode: 'disable' | 'require' | 'verify-full';
  sslCaFile?: string;
  maxConnections?: number;
  /** Secrets Manager secret (JSON with a `password` field, as RDS manages it). Read at connect time so rotation needs no restart. */
  passwordSecretArn?: string;
  region?: string;
}

/** Fetches the DB password from Secrets Manager, cached for 5 minutes. RDS rotates managed passwords on a schedule. */
export function secretPasswordProvider(secretArn: string, region?: string, ttlMs = 5 * 60_000): () => Promise<string> {
  const client = new SecretsManagerClient({ region });
  let cached: { value: string; expires: number } | undefined;
  return async () => {
    if (cached && cached.expires > Date.now()) return cached.value;
    const out = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
    const password = (JSON.parse(out.SecretString ?? '{}') as { password?: string }).password;
    if (!password) throw new Error('Database secret has no password field');
    cached = { value: password, expires: Date.now() + ttlMs };
    return password;
  };
}

export function poolConfig(opts: PostgresOptions): pg.PoolConfig {
  let ssl: pg.PoolConfig['ssl'] = false;
  if (opts.sslMode === 'verify-full') {
    ssl = { rejectUnauthorized: true, ...(opts.sslCaFile ? { ca: readFileSync(opts.sslCaFile, 'utf8') } : {}) };
  } else if (opts.sslMode === 'require') {
    ssl = { rejectUnauthorized: false };
  }
  return {
    // When connectionString is absent, pg reads PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE.
    ...(opts.connectionString ? { connectionString: opts.connectionString } : {}),
    ...(opts.passwordSecretArn ? { password: secretPasswordProvider(opts.passwordSecretArn, opts.region) } : {}),
    ssl,
    max: opts.maxConnections ?? 5,
    connectionTimeoutMillis: 3_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 5_000,
    application_name: 'agent-gateway',
  };
}

export class PostgresAuditStore implements AuditStore {
  readonly kind = 'postgres';

  constructor(private readonly pool: pg.Pool) {}

  static async connect(opts: PostgresOptions): Promise<PostgresAuditStore> {
    const store = new PostgresAuditStore(new pg.Pool(poolConfig(opts)));
    await store.migrate();
    return store;
  }

  async migrate(): Promise<number[]> {
    const client = await this.pool.connect();
    const applied: number[] = [];
    try {
      await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
      const { rows } = await client.query<{ version: number }>('SELECT version FROM schema_migrations');
      const done = new Set(rows.map((r) => Number(r.version)));
      for (const m of MIGRATIONS) {
        if (done.has(m.version)) continue;
        await client.query('BEGIN');
        try {
          await client.query(m.sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
          await client.query('COMMIT');
          applied.push(m.version);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
      client.release();
    }
    return applied;
  }

  async record(event: AuditEvent): Promise<void> {
    const e = sanitizeEvent(event);
    await this.pool.query(
      'INSERT INTO audit_events (type, actor, request_id, tool, status, reason_code, target) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [e.type, e.actor, e.requestId, e.tool ?? null, e.status ?? null, e.reasonCode ?? null, e.target ?? null],
    );
  }

  async list(q: AuditQuery): Promise<AuditRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (q.before) add('id < ?', q.before);
    if (q.actor) add('actor = ?', q.actor);
    if (q.type) add('type = ?', q.type);
    if (q.status) add('status = ?', q.status);
    params.push(q.limit);
    const sql =
      'SELECT id::text, at, type, actor, request_id, tool, status, reason_code, target FROM audit_events' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ` ORDER BY id DESC LIMIT $${params.length}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => ({
      id: r.id,
      at: new Date(r.at).toISOString(),
      type: r.type,
      actor: r.actor,
      requestId: r.request_id,
      ...(r.tool ? { tool: r.tool } : {}),
      ...(r.status ? { status: r.status } : {}),
      ...(r.reason_code ? { reasonCode: r.reason_code } : {}),
      ...(r.target ? { target: r.target } : {}),
    }));
  }

  async healthy(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
