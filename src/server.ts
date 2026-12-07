import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import type { DestinationStream } from 'pino';
import { runAgent } from './agent/agent.js';
import { AuthError, Scopes, createVerifier, extractBearer, type AuthUser } from './auth/jwt.js';
import { registerLogin } from './auth/login.js';
import { PostgresAuditStore } from './audit/postgres.js';
import { MemoryAuditStore, type AuditEvent, type AuditStore } from './audit/store.js';
import type { Config } from './config.js';
import { createLLMProvider, type LLMProvider } from './llm/index.js';
import { genReqId, loggerOptions } from './observability/logger.js';
import { createMetrics } from './observability/metrics.js';
import { createTools } from './tools/index.js';
import type { FetchImpl } from './tools/fetchUrl.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
  }
}

export interface AppDeps {
  config: Config;
  llm?: LLMProvider;
  fetchImpl?: FetchImpl;
  logStream?: DestinationStream;
  /** Inject a store in tests; otherwise Postgres if configured, else memory. */
  audit?: AuditStore;
  /** Observe every registered route (used by the test that keeps API Gateway's routes in sync). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

const trustHops = (hops: number) => (_address: string, hop: number) => hop < hops;

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const app = Fastify({
    logger: loggerOptions(config.LOG_LEVEL, deps.logStream),
    genReqId,
    requestIdHeader: false, // handled by genReqId with validation
    // A hop count N trusts only the nearest N proxies, so client-supplied X-Forwarded-For entries are ignored.
    trustProxy: typeof config.TRUST_PROXY === 'number' ? trustHops(config.TRUST_PROXY) : config.TRUST_PROXY,
    bodyLimit: 16 * 1024,
  });

  if (deps.onRoute) app.addHook('onRoute', (r) => deps.onRoute!({ method: r.method, url: r.url }));

  const metrics = createMetrics();
  const llm = deps.llm ?? createLLMProvider(config);
  const tools = createTools(config, { fetchImpl: deps.fetchImpl });
  const verify = await createVerifier({
    publicKeyPem: config.JWT_PUBLIC_KEY_PEM,
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    maxTokenAge: config.JWT_MAX_TOKEN_AGE,
  });
  const audit: AuditStore =
    deps.audit ??
    (config.DATABASE_URL || config.PGHOST
      ? await PostgresAuditStore.connect({
          connectionString: config.DATABASE_URL,
          sslMode: config.DB_SSL_MODE,
          sslCaFile: config.DB_SSL_CA_FILE,
          maxConnections: config.DB_POOL_MAX,
          passwordSecretArn: config.DB_PASSWORD_SECRET_ARN,
          region: config.AWS_REGION,
        })
      : new MemoryAuditStore());
  // Best effort: an audit write failure is logged and counted, but never fails the user's request.
  const recordAudit = (event: AuditEvent) => {
    audit.record(event).catch((err: Error) => {
      metrics.auditWriteFailures.inc();
      app.log.error({ event: 'audit_write_failed', type: event.type, err: { name: err.name, code: (err as { code?: string }).code } });
    });
  };
  const redis = config.REDIS_URL ? new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 2_000 }) : undefined;

  app.decorateRequest('user', null);
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  await app.register(rateLimit, {
    global: false,
    hook: 'preHandler', // runs AFTER auth so we can key on the verified user
    ...(redis ? { redis, nameSpace: 'agent-gateway:rl:' } : {}),
    // Fail closed: if Redis is down we reject rather than serve unmetered LLM calls.
    skipOnError: false,
    onExceeded: () => metrics.rateLimited.inc(),
    errorResponseBuilder: (_req, ctx) => new HttpError(429, 'rate_limited', `Rate limit exceeded. Retry in ${Math.ceil(ctx.ttl / 1000)}s.`),
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });
  app.addHook('onResponse', async (req, reply) => {
    metrics.httpRequests.inc({ method: req.method, route: req.routeOptions.url ?? 'unmatched', status: reply.statusCode });
  });
  app.addHook('onClose', async () => {
    redis?.disconnect();
    await audit.close();
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message }, requestId: req.id });
    }
    if (err.validation) {
      return reply.status(400).send({ error: { code: 'bad_request', message: err.message }, requestId: req.id });
    }
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ event: 'unhandled_error', err: { name: err.name, code: err.code } });
    return reply
      .status(status)
      .send({ error: { code: status === 500 ? 'internal_error' : 'bad_request', message: status === 500 ? 'Internal server error' : err.message }, requestId: req.id });
  });

  const requireScope = (scope: string) => async (req: FastifyRequest) => {
    try {
      req.user = await verify(extractBearer(req.headers.authorization));
    } catch (err) {
      if (err instanceof AuthError) {
        req.log.info({ event: 'auth_failed', code: err.code, detail: err.message });
        throw new HttpError(401, 'unauthorized', 'Invalid or missing bearer token');
      }
      throw err;
    }
    if (!req.user.scopes.has(scope)) throw new HttpError(403, 'forbidden', `Token lacks the "${scope}" scope`);
  };
  const userRateLimit = {
    max: config.RATE_LIMIT_MAX,
    timeWindow: config.RATE_LIMIT_WINDOW_MS,
    keyGenerator: (req: FastifyRequest) => `user:${req.user?.sub ?? 'anonymous'}`,
  };

  app.get('/healthz', async () => ({ status: 'ok' }));

  // ---- Optional login: only when accounts are configured ----
  const loginEnabled = Boolean(config.AUTH_USERS && config.JWT_PRIVATE_KEY_PEM);
  if (loginEnabled) {
    await registerLogin(app, {
      accounts: config.AUTH_USERS!,
      privateKeyPem: config.JWT_PRIVATE_KEY_PEM!,
      publicKeyPem: config.JWT_PUBLIC_KEY_PEM,
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      tokenTtl: config.AUTH_TOKEN_TTL,
      rateLimitMax: config.LOGIN_RATE_LIMIT_MAX,
      rateLimitWindowMs: config.LOGIN_RATE_LIMIT_WINDOW_MS,
      audit: recordAudit,
    });
  }
  app.get('/auth/config', async () => ({ loginEnabled }));

  // ---- Web console and docs (static, same-origin, fixed routes) ----
  if (config.UI_ENABLED) {
    const publicDir = path.join(import.meta.dirname, '..', 'public');
    const assets: Record<string, { type: string; body: string }> = {
      '/': { type: 'text/html; charset=utf-8', body: readFileSync(path.join(publicDir, 'index.html'), 'utf8') },
      '/ui/app.js': { type: 'text/javascript; charset=utf-8', body: readFileSync(path.join(publicDir, 'app.js'), 'utf8') },
      '/ui/markdown.js': { type: 'text/javascript; charset=utf-8', body: readFileSync(path.join(publicDir, 'markdown.js'), 'utf8') },
      '/ui/docs.js': { type: 'text/javascript; charset=utf-8', body: readFileSync(path.join(publicDir, 'docs.js'), 'utf8') },
      '/ui/app.css': { type: 'text/css; charset=utf-8', body: readFileSync(path.join(publicDir, 'app.css'), 'utf8') },
      '/docs': { type: 'text/html; charset=utf-8', body: readFileSync(path.join(publicDir, 'docs.html'), 'utf8') },
    };
    // Strict CSP: only our own script/style, API calls only to this origin, no inline code, no framing.
    const UI_CSP =
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; " +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    for (const [route, asset] of Object.entries(assets)) {
      app.get(route, async (_req, reply) => {
        reply.header('content-type', asset.type).header('content-security-policy', UI_CSP).header('cache-control', 'no-cache');
        return asset.body;
      });
    }
  }

  app.get('/readyz', async (_req, reply) => {
    if (redis) {
      try {
        await redis.ping();
      } catch {
        return reply.status(503).send({ status: 'unavailable', redis: 'down' });
      }
    }
    if (!(await audit.healthy())) return reply.status(503).send({ status: 'unavailable', auditStore: 'down' });
    return { status: 'ready', llm: llm.name, model: llm.model, redis: redis ? 'up' : 'not_configured', auditStore: audit.kind };
  });

  app.get<{ Querystring: { limit?: number; before?: string; actor?: string; type?: AuditEvent['type']; status?: 'ok' | 'error' | 'denied' } }>(
    '/admin/audit',
    {
      onRequest: requireScope(Scopes.AUDIT_READ),
      config: { rateLimit: userRateLimit },
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
            before: { type: 'string', pattern: '^[0-9]{1,19}$' },
            actor: { type: 'string', maxLength: 128 },
            type: { type: 'string', enum: ['login_succeeded', 'login_failed', 'tool_call'] },
            status: { type: 'string', enum: ['ok', 'error', 'denied'] },
          },
        },
      },
    },
    async (req) => {
      const limit = req.query.limit ?? 50;
      const events = await audit.list({ ...req.query, limit });
      req.log.info({ event: 'audit_read', userId: req.user!.sub, count: events.length });
      return { events, nextBefore: events.length === limit ? events.at(-1)!.id : null, store: audit.kind };
    },
  );

  // The caller's own checkpoint history (tool-call decisions), read back from the audit store.
  app.get<{ Querystring: { limit?: number } }>(
    '/checkpoints',
    {
      onRequest: requireScope(Scopes.CHAT),
      config: { rateLimit: userRateLimit },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } } },
    },
    async (req) => {
      const events = await audit.list({ actor: req.user!.sub, type: 'tool_call', limit: req.query.limit ?? 100 });
      return { events };
    },
  );

  app.get('/metrics', async (req: FastifyRequest, reply: FastifyReply) => {
    if (config.METRICS_TOKEN) {
      const given = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${config.METRICS_TOKEN}`);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        throw new HttpError(401, 'unauthorized', 'Metrics token required');
      }
    }
    reply.header('content-type', metrics.registry.contentType);
    return metrics.registry.metrics();
  });

  app.post<{ Body: { message: string } }>(
    '/chat',
    {
      onRequest: requireScope(Scopes.CHAT),
      config: { rateLimit: userRateLimit },
      schema: {
        body: {
          type: 'object',
          required: ['message'],
          additionalProperties: false,
          properties: { message: { type: 'string', minLength: 1, maxLength: config.MAX_MESSAGE_CHARS } },
        },
      },
    },
    async (req) => {
      const user = req.user!;
      const signal = AbortSignal.timeout(config.CHAT_TIMEOUT_MS);
      req.log.info({ event: 'chat_request', userId: user.sub, messageChars: req.body.message.length });
      try {
        const result = await runAgent(req.body.message, user, {
          llm,
          tools,
          log: req.log,
          metrics,
          onToolCall: (e) => recordAudit({ type: 'tool_call', actor: user.sub, requestId: req.id, ...e }),
          limits: {
            maxSteps: config.AGENT_MAX_STEPS,
            maxToolCalls: config.AGENT_MAX_TOOL_CALLS,
            maxTokens: config.LLM_MAX_TOKENS,
            toolOutputMaxChars: config.TOOL_OUTPUT_MAX_CHARS,
          },
        }, signal);
        req.log.info({
          event: 'chat_complete',
          userId: user.sub,
          stopReason: result.stopReason,
          toolCalls: result.toolCalls.map((c) => `${c.name}:${c.status}`),
          usage: result.usage,
          replyChars: result.reply.length,
        });
        return {
          reply: result.reply,
          toolCalls: result.toolCalls,
          stopReason: result.stopReason,
          usage: result.usage,
          model: { id: llm.model.id, displayName: llm.model.displayName },
          requestId: req.id,
        };
      } catch (err) {
        if (signal.aborted) throw new HttpError(504, 'timeout', 'The agent took too long to respond');
        req.log.error({ event: 'llm_error', provider: llm.name, err: { name: (err as Error).name } });
        throw new HttpError(502, 'upstream_error', 'The model provider returned an error');
      }
    },
  );

  return app;
}
