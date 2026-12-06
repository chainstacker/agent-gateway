import path from 'node:path';
import { z } from 'zod';

/**
 * All configuration comes from environment variables and is validated once at
 * startup. The process refuses to boot with a missing or malformed value rather
 * than limping along with an insecure default.
 */
const boolish = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  // false: use the socket address. A number N: trust the last N proxies in X-Forwarded-For
  // (1 behind API Gateway or Railway) so a client can't spoof its IP. true: trust every hop.
  TRUST_PROXY: z
    .string()
    .regex(/^(true|false|\d{1,2})$/, 'use true, false or a hop count')
    .transform((v): boolean | number => (v === 'true' ? true : v === 'false' || v === '0' ? false : Number(v)))
    .default(false),

  // Auth: the service only ever holds the PUBLIC key. Tokens are minted elsewhere.
  JWT_PUBLIC_KEY: z.string().min(1, 'JWT_PUBLIC_KEY is required (run `npm run setup`)'),
  JWT_ISSUER: z.string().min(1).default('agent-gateway-dev'),
  JWT_AUDIENCE: z.string().min(1).default('agent-gateway'),
  JWT_MAX_TOKEN_AGE: z.string().default('24h'),

  // Login (optional). Enabled when AUTH_USERS is set; then the service also needs the PRIVATE key to sign tokens.
  // Format: username:role:scrypt-hash, comma separated. Generate with `npm run users`.
  AUTH_USERS: z.string().optional(),
  JWT_PRIVATE_KEY: z.string().optional(),
  AUTH_TOKEN_TTL: z.string().default('1h'),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60_000),

  // Rate limiting
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  REDIS_URL: z.string().url().optional(),

  // LLM
  LLM_PROVIDER: z.enum(['bedrock', 'mock']).default('mock'),
  AWS_REGION: z.string().default('us-east-1'),
  BEDROCK_MODEL_ID: z.string().default('us.anthropic.claude-sonnet-4-5-20250929-v1:0'),
  LLM_MAX_TOKENS: z.coerce.number().int().positive().max(8192).default(1024),

  // Agent limits
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(6),
  AGENT_MAX_TOOL_CALLS: z.coerce.number().int().min(1).max(50).default(8),
  CHAT_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  MAX_MESSAGE_CHARS: z.coerce.number().int().positive().max(20_000).default(4_000),
  TOOL_OUTPUT_MAX_CHARS: z.coerce.number().int().positive().default(8_000),

  // Tools
  SANDBOX_DIR: z.string().default('./sandbox'),
  READ_FILE_MAX_BYTES: z.coerce.number().int().positive().default(64 * 1024),
  FETCH_TIMEOUT_MS: z.coerce.number().int().positive().default(8_000),
  FETCH_MAX_BYTES: z.coerce.number().int().positive().default(512 * 1024),

  // Audit log. Postgres when DATABASE_URL (or PGHOST + PG* vars) is set, otherwise in memory.
  DATABASE_URL: z.string().optional(),
  PGHOST: z.string().optional(),
  DB_SSL_MODE: z.enum(['disable', 'require', 'verify-full']).default('disable'),
  DB_SSL_CA_FILE: z.string().optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  // On AWS: the RDS-managed master secret. The password is fetched at connect time (handles rotation).
  DB_PASSWORD_SECRET_ARN: z.string().optional(),

  // Web console at /
  UI_ENABLED: boolish.default(true),

  // Observability
  METRICS_TOKEN: z.string().min(16).optional(),
});

export type Config = z.infer<typeof EnvSchema> & { JWT_PUBLIC_KEY_PEM: string; JWT_PRIVATE_KEY_PEM?: string };

/** Accepts the key as raw PEM, PEM with literal "\n", or base64-encoded PEM (easiest for PaaS env vars). */
export function normalizePem(value: string, kind: 'PUBLIC' | 'PRIVATE' = 'PUBLIC'): string {
  const trimmed = value.trim();
  const pem = trimmed.startsWith('-----BEGIN') ? trimmed.replace(/\\n/g, '\n') : Buffer.from(trimmed, 'base64').toString('utf8').trim();
  if (!pem.startsWith(`-----BEGIN ${kind} KEY-----`)) {
    throw new Error(`JWT_${kind}_KEY must be a PEM ${kind.toLowerCase()} key or base64-encoded PEM`);
  }
  return pem;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as unset so `.env` placeholders like `REDIS_URL=` behave.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.AUTH_USERS && !cfg.JWT_PRIVATE_KEY) {
    throw new Error('Invalid configuration:\n  - JWT_PRIVATE_KEY: required when AUTH_USERS is set (run `npm run users`)');
  }
  if (cfg.JWT_PUBLIC_KEY.includes('PRIVATE KEY') || Buffer.from(cfg.JWT_PUBLIC_KEY, 'base64').toString().includes('PRIVATE KEY')) {
    throw new Error('JWT_PUBLIC_KEY contains a PRIVATE key. The private key belongs in JWT_PRIVATE_KEY, and only when login is enabled.');
  }
  return {
    ...cfg,
    SANDBOX_DIR: path.resolve(cfg.SANDBOX_DIR),
    JWT_PUBLIC_KEY_PEM: normalizePem(cfg.JWT_PUBLIC_KEY),
    JWT_PRIVATE_KEY_PEM: cfg.AUTH_USERS && cfg.JWT_PRIVATE_KEY ? normalizePem(cfg.JWT_PRIVATE_KEY, 'PRIVATE') : undefined,
  };
}
