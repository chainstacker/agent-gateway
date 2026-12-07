/**
 * Security audit log: who signed in, and every tool call the model attempted
 * with the server's decision. Kept separate from operational logs because it
 * answers a different question ("who accessed what, and was it allowed?"),
 * has different retention, and is readable by admins through the API.
 *
 * Content policy: event metadata only. Never message text, file contents,
 * fetched pages, passwords or tokens. `target` is the file path or the
 * hostname a tool touched, which is what an auditor needs.
 */
export type AuditEventType = 'login_succeeded' | 'login_failed' | 'tool_call';

export interface AuditEvent {
  type: AuditEventType;
  actor: string;
  requestId: string;
  tool?: string;
  status?: 'ok' | 'error' | 'denied';
  reasonCode?: string;
  target?: string;
}

export interface AuditRecord extends AuditEvent {
  id: string;
  at: string;
}

export interface AuditQuery {
  limit: number;
  /** Keyset pagination: return records with id lower than this. */
  before?: string;
  actor?: string;
  type?: AuditEventType;
  status?: 'ok' | 'error' | 'denied';
}

export interface AuditStore {
  readonly kind: 'memory' | 'postgres';
  record(event: AuditEvent): Promise<void>;
  list(query: AuditQuery): Promise<AuditRecord[]>;
  healthy(): Promise<boolean>;
  close(): Promise<void>;
}

const clip = (v: string | undefined, n: number) => (v === undefined ? undefined : v.slice(0, n));

/** Normalises and bounds every field before it is stored, whatever the store. */
export function sanitizeEvent(e: AuditEvent): AuditEvent {
  return {
    type: e.type,
    actor: clip(e.actor, 128)!,
    requestId: clip(e.requestId, 64)!,
    tool: clip(e.tool, 64),
    status: e.status,
    reasonCode: clip(e.reasonCode, 64),
    target: clip(e.target, 255),
  };
}

/** Local development and tests: a bounded in-process ring buffer. Lost on restart. */
export class MemoryAuditStore implements AuditStore {
  readonly kind = 'memory';
  private readonly records: AuditRecord[] = [];
  private nextId = 1;

  constructor(private readonly capacity = 1000) {}

  async record(event: AuditEvent): Promise<void> {
    this.records.push({ ...sanitizeEvent(event), id: String(this.nextId++), at: new Date().toISOString() });
    if (this.records.length > this.capacity) this.records.shift();
  }

  async list(q: AuditQuery): Promise<AuditRecord[]> {
    const before = q.before ? Number(q.before) : Infinity;
    return this.records
      .filter((r) => Number(r.id) < before && (!q.actor || r.actor === q.actor) && (!q.type || r.type === q.type) && (!q.status || r.status === q.status))
      .reverse()
      .slice(0, q.limit);
  }

  async healthy() {
    return true;
  }

  async close() {}
}
