import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    httpRequests: new Counter({
      name: 'http_requests_total',
      help: 'HTTP requests by route and status',
      labelNames: ['method', 'route', 'status'] as const,
      registers: [registry],
    }),
    toolCalls: new Counter({
      name: 'agent_tool_calls_total',
      help: 'Tool calls by tool and outcome (ok, error, denied:<code>)',
      labelNames: ['tool', 'outcome'] as const,
      registers: [registry],
    }),
    llmLatency: new Histogram({
      name: 'llm_request_duration_seconds',
      help: 'LLM provider latency',
      labelNames: ['provider'] as const,
      buckets: [0.25, 0.5, 1, 2, 4, 8, 16, 32],
      registers: [registry],
    }),
    llmTokens: new Counter({
      name: 'llm_tokens_total',
      help: 'LLM tokens consumed',
      labelNames: ['direction'] as const,
      registers: [registry],
    }),
    auditWriteFailures: new Counter({ name: 'audit_write_failures_total', help: 'Audit events that could not be stored', registers: [registry] }),
    rateLimited: new Counter({ name: 'rate_limited_total', help: 'Requests rejected by rate limiting', registers: [registry] }),
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
