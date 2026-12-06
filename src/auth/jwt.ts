import { errors, importSPKI, jwtVerify, type CryptoKey, type KeyObject } from 'jose';

export const JWT_ALG = 'EdDSA';

/** Scopes understood by this service. Space-delimited in the `scope` claim (OAuth 2 convention). */
export const Scopes = {
  CHAT: 'chat',
  READ_FILE: 'tools:read_file',
  AUDIT_READ: 'audit:read',
} as const;

export interface AuthUser {
  sub: string;
  scopes: ReadonlySet<string>;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code: 'missing_token' | 'invalid_token' | 'insufficient_scope',
  ) {
    super(message);
  }
}

export interface VerifierOptions {
  publicKeyPem: string;
  issuer: string;
  audience: string;
  maxTokenAge: string;
}

export type TokenVerifier = (token: string) => Promise<AuthUser>;

const SUB_PATTERN = /^[A-Za-z0-9._@:-]{1,128}$/;

export async function createVerifier(opts: VerifierOptions): Promise<TokenVerifier> {
  const key: CryptoKey | KeyObject = await importSPKI(opts.publicKeyPem, JWT_ALG);

  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, key, {
        // Pin the algorithm: rejects `alg: none` and HS256/RS256 key-confusion tricks.
        algorithms: [JWT_ALG],
        issuer: opts.issuer,
        audience: opts.audience,
        requiredClaims: ['sub', 'exp', 'iat'],
        // Even if someone mints a 10-year token, we won't honour it past this age.
        maxTokenAge: opts.maxTokenAge,
        clockTolerance: 5,
      });
      if (typeof payload.sub !== 'string' || !SUB_PATTERN.test(payload.sub)) {
        throw new AuthError('Invalid subject', 'invalid_token');
      }
      const scopeClaim = typeof payload.scope === 'string' ? payload.scope : '';
      const scopes = new Set(scopeClaim.split(' ').filter(Boolean));
      return { sub: payload.sub, scopes };
    } catch (err) {
      if (err instanceof AuthError) throw err;
      if (err instanceof errors.JOSEError) {
        // Deliberately vague to the client; the precise reason is only a code in logs.
        throw new AuthError(err.code, 'invalid_token');
      }
      throw new AuthError('Token verification failed', 'invalid_token');
    }
  };
}

export function extractBearer(header: string | undefined): string {
  if (!header) throw new AuthError('Missing Authorization header', 'missing_token');
  const match = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/.exec(header);
  if (!match?.[1]) throw new AuthError('Malformed Authorization header', 'invalid_token');
  return match[1];
}
