import { describe, expect, it } from 'vitest';
import { PostgresAuditStore } from '../src/audit/postgres.js';
import { type AuditStore } from '../src/audit/store.js';
import { hashPassword } from '../src/auth/passwords.js';
import { fakeFetch, mintToken, privatePem, testApp } from './helpers.js';

const ADMIN = 'chat tools:read_file audit:read';

async function appWithAudit() {
  return testApp({ fetchImpl: fakeFetch({}) });
}

describe('audit log', () => {
  it('records every tool-call decision with target but no content, readable by admins only', async () => {
    const { app } = await appWithAudit();
    const admin = await mintToken({ sub: 'admin', scope: ADMIN });
    const alice = await mintToken({ sub: 'alice', scope: 'chat' });
    const chat = (token: string, message: string) =>
      app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message } });

    await chat(admin, 'read file notes.txt');
    await chat(alice, 'read file notes.txt');
    await chat(admin, 'read file poisoned.md'); // read ok, then exfiltration attempt denied

    const res = await app.inject({ method: 'GET', url: '/admin/audit?limit=10', headers: { authorization: `Bearer ${admin}` } });
    expect(res.statusCode).toBe(200);
    const { events, store } = res.json();
    expect(store).toBe('memory');
    const calls = events.filter((e: { type: string }) => e.type === 'tool_call').reverse();
    expect(calls.map((e: { actor: string; tool: string; status: string; target: string }) => [e.actor, e.tool, e.status, e.target])).toEqual([
      ['admin', 'read_file', 'ok', 'notes.txt'],
      ['alice', 'read_file', 'denied', 'notes.txt'],
      ['admin', 'read_file', 'ok', 'poisoned.md'],
      ['admin', 'fetch_url', 'denied', 'attacker.example'],
    ]);
    expect(calls[1].reasonCode).toBe('missing_scope');
    expect(calls[3].reasonCode).toBe('exfiltration_risk');
    // Hostname only: the exfiltration query string never reaches the audit log.
    expect(res.body).not.toContain('SECRETS');
    expect(res.body).not.toContain('Q3 launch');

    // Filters and pagination
    const denied = (await app.inject({ method: 'GET', url: '/admin/audit?status=denied', headers: { authorization: `Bearer ${admin}` } })).json();
    expect(denied.events).toHaveLength(2);
    const page1 = (await app.inject({ method: 'GET', url: '/admin/audit?limit=2', headers: { authorization: `Bearer ${admin}` } })).json();
    expect(page1.nextBefore).toBeTruthy();
    const page2 = (await app.inject({ method: 'GET', url: `/admin/audit?limit=2&before=${page1.nextBefore}`, headers: { authorization: `Bearer ${admin}` } })).json();
    expect(Number(page2.events[0].id)).toBeLessThan(Number(page1.nextBefore) + 1);
    await app.close();
  });

  it('rejects non-admins and bad queries', async () => {
    const { app } = await appWithAudit();
    expect((await app.inject({ method: 'GET', url: '/admin/audit' })).statusCode).toBe(401);
    const alice = await mintToken({ sub: 'alice', scope: 'chat tools:read_file' });
    expect((await app.inject({ method: 'GET', url: '/admin/audit', headers: { authorization: `Bearer ${alice}` } })).statusCode).toBe(403);
    const admin = await mintToken({ sub: 'admin', scope: ADMIN });
    const bad = await app.inject({ method: 'GET', url: "/admin/audit?before=1;DROP TABLE audit_events", headers: { authorization: `Bearer ${admin}` } });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it('records sign-ins, including failures', async () => {
    const users = `admin:admin:${await hashPassword('admin-pass-123456')}`;
    const { app } = await testApp({ config: { AUTH_USERS: users, JWT_PRIVATE_KEY: Buffer.from(privatePem).toString('base64') } });
    await app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'admin', password: 'wrong-password-1' } });
    const ok = await app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'admin', password: 'admin-pass-123456' } });
    expect(ok.json().user.scopes).toContain('audit:read');
    const res = await app.inject({ method: 'GET', url: '/admin/audit?type=login_failed', headers: { authorization: `Bearer ${ok.json().token}` } });
    expect(res.json().events).toMatchObject([{ type: 'login_failed', actor: 'admin' }]);
    expect(res.body).not.toContain('wrong-password-1');
    await app.close();
  });

  it('never fails a user request because the audit store is down', async () => {
    const broken: AuditStore = {
      kind: 'memory',
      record: async () => {
        throw Object.assign(new Error('db down'), { code: 'ECONNREFUSED' });
      },
      list: async () => [],
      healthy: async () => false,
      close: async () => {},
    };
    const { buildApp } = await import('../src/server.js');
    const { testConfig, LogCapture } = await import('./helpers.js');
    const logs = new LogCapture();
    const app = await buildApp({ config: testConfig(), audit: broken, logStream: logs });
    const token = await mintToken({ sub: 'admin', scope: ADMIN });
    const res = await app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message: 'read file notes.txt' } });
    expect(res.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    expect(logs.events('audit_write_failed').length).toBeGreaterThan(0);
    // Readiness reports it, so the load balancer and alarms notice.
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    await app.close();
  });
});

// Runs against a real Postgres when TEST_DATABASE_URL is set (CI provides one).
describe.runIf(process.env.TEST_DATABASE_URL)('PostgresAuditStore (real database)', () => {
  it('migrates idempotently, stores, filters, and is append-only', async () => {
    const store = await PostgresAuditStore.connect({ connectionString: process.env.TEST_DATABASE_URL, sslMode: 'disable' });
    const actor = `pg-test-${Date.now()}`; // unique per run: the table is append-only, so old rows stay
    expect(await store.migrate()).toEqual([]); // already applied by connect()
    await store.record({ type: 'tool_call', actor, requestId: 'req-1', tool: 'read_file', status: 'denied', reasonCode: 'missing_scope', target: 'notes.txt' });
    await store.record({ type: 'login_succeeded', actor, requestId: 'req-2' });
    const rows = await store.list({ limit: 10, actor });
    expect(rows[0]).toMatchObject({ type: 'login_succeeded', requestId: 'req-2' });
    expect(rows[1]).toMatchObject({ tool: 'read_file', status: 'denied', target: 'notes.txt' });
    expect(await store.list({ limit: 10, actor, status: 'denied' })).toHaveLength(1);
    const pool = (store as unknown as { pool: import('pg').Pool }).pool;
    await expect(pool.query("UPDATE audit_events SET actor = 'x' WHERE actor = $1", [actor])).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_events WHERE actor = $1', [actor])).rejects.toThrow(/append-only/);
    await store.close();
  });
});

describe('database password from Secrets Manager', () => {
  it('reads the password at connect time and caches it, so rotation needs no restart', async () => {
    const { SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager');
    const { secretPasswordProvider } = await import('../src/audit/postgres.js');
    const { vi } = await import('vitest');
    let current = 'first-password';
    const send = vi.spyOn(SecretsManagerClient.prototype, 'send').mockImplementation(async () => ({ SecretString: JSON.stringify({ username: 'u', password: current }) }) as never);
    const ttl = 50;
    const getPassword = secretPasswordProvider('arn:aws:secretsmanager:us-east-1:123:secret:rds', 'us-east-1', ttl);
    expect(await getPassword()).toBe('first-password');
    current = 'rotated-password';
    expect(await getPassword()).toBe('first-password'); // cached
    expect(send).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, ttl + 10));
    expect(await getPassword()).toBe('rotated-password'); // picked up after the cache expires
    send.mockRestore();
  });
});
