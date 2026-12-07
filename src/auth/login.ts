import { createPrivateKey, createPublicKey } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT, importPKCS8 } from 'jose';
import { JWT_ALG, Scopes } from './jwt.js';
import { hashPassword, isPasswordHash, verifyPassword } from './passwords.js';
import type { AuditEvent } from '../audit/store.js';

/**
 * Optional username/password login that issues the same short-lived EdDSA JWTs
 * the rest of the API verifies.
 *
 * Roles live here, on the server: the client never chooses its own scopes.
 * Turning login on means this process holds the signing key; leave AUTH_USERS
 * unset to run as a pure verifier (tokens issued elsewhere, e.g. an IdP).
 */
export const ROLE_SCOPES = {
  user: [Scopes.CHAT],
  admin: [Scopes.CHAT, Scopes.READ_FILE, Scopes.AUDIT_READ],
} as const;
export type Role = keyof typeof ROLE_SCOPES;

export interface Account {
  username: string;
  role: Role;
  passwordHash: string;
}

const USERNAME = /^[a-z0-9._-]{2,32}$/;

/** Parses AUTH_USERS ("alice:user:<hash>,admin:admin:<hash>"). Fails fast on anything malformed. */
export function parseAccounts(value: string): Map<string, Account> {
  const accounts = new Map<string, Account>();
  for (const entry of value.split(',').map((e) => e.trim()).filter(Boolean)) {
    const [username, role, passwordHash, ...rest] = entry.split(':');
    if (rest.length || !username || !role || !passwordHash) throw new Error('AUTH_USERS: each entry must be username:role:hash');
    if (!USERNAME.test(username)) throw new Error(`AUTH_USERS: invalid username "${username}"`);
    if (!(role in ROLE_SCOPES)) throw new Error(`AUTH_USERS: unknown role "${role}" (use user or admin)`);
    if (!isPasswordHash(passwordHash)) throw new Error(`AUTH_USERS: password for "${username}" is not a scrypt hash (run npm run users)`);
    if (accounts.has(username)) throw new Error(`AUTH_USERS: duplicate username "${username}"`);
    accounts.set(username, { username, role: role as Role, passwordHash });
  }
  if (accounts.size === 0) throw new Error('AUTH_USERS is set but contains no accounts');
  return accounts;
}

export interface LoginOptions {
  accounts: string;
  privateKeyPem: string;
  publicKeyPem: string;
  issuer: string;
  audience: string;
  tokenTtl: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  audit?: (event: AuditEvent) => void;
}

export async function registerLogin(app: FastifyInstance, opts: LoginOptions): Promise<void> {
  const accounts = parseAccounts(opts.accounts);

  // Refuse to start if the signing key doesn't match the verifying key: every token would be rejected.
  const derived = createPublicKey(createPrivateKey(opts.privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString().trim();
  if (derived !== opts.publicKeyPem.trim()) throw new Error('JWT_PRIVATE_KEY does not match JWT_PUBLIC_KEY');
  const signingKey = await importPKCS8(opts.privateKeyPem, JWT_ALG);

  // Unknown usernames still pay the full scrypt cost, so response time doesn't reveal which accounts exist.
  const dummyHash = await hashPassword('dummy-password-for-timing');

  app.post<{ Body: { username: string; password: string } }>(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: opts.rateLimitMax,
          timeWindow: opts.rateLimitWindowMs,
          // Per IP + username: slows guessing one account without letting an attacker lock everyone out.
          keyGenerator: (req) => {
            const body = req.body as { username?: unknown } | undefined;
            const name = typeof body?.username === 'string' ? body.username.toLowerCase().slice(0, 32) : '';
            return `login:${req.ip}:${name}`;
          },
        },
      },
      schema: {
        body: {
          type: 'object',
          required: ['username', 'password'],
          additionalProperties: false,
          properties: {
            username: { type: 'string', minLength: 1, maxLength: 64 },
            password: { type: 'string', minLength: 1, maxLength: 256 },
          },
        },
      },
    },
    async (req, reply) => {
      const username = req.body.username.trim().toLowerCase();
      const account = accounts.get(username);
      const ok = await verifyPassword(req.body.password, account?.passwordHash ?? dummyHash);

      if (!account || !ok) {
        const actor = USERNAME.test(username) ? username : '[invalid]';
        req.log.info({ event: 'login_failed', username: actor });
        opts.audit?.({ type: 'login_failed', actor, requestId: req.id });
        return reply.status(401).send({ error: { code: 'invalid_credentials', message: 'Invalid username or password' }, requestId: req.id });
      }

      const scopes = ROLE_SCOPES[account.role];
      const token = await new SignJWT({ scope: scopes.join(' '), role: account.role })
        .setProtectedHeader({ alg: JWT_ALG, typ: 'JWT' })
        .setSubject(account.username)
        .setIssuer(opts.issuer)
        .setAudience(opts.audience)
        .setIssuedAt()
        .setExpirationTime(opts.tokenTtl)
        .setJti(crypto.randomUUID())
        .sign(signingKey);

      req.log.info({ event: 'login_succeeded', username: account.username, role: account.role });
      opts.audit?.({ type: 'login_succeeded', actor: account.username, requestId: req.id });
      reply.header('cache-control', 'no-store');
      return { token, tokenType: 'Bearer', expiresIn: opts.tokenTtl, user: { username: account.username, role: account.role, scopes } };
    },
  );
}
