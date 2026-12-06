import { readFileSync } from 'node:fs';
import { SignJWT, importPKCS8 } from 'jose';

function envValue(name: string): string | undefined {
  if (process.env[name]) return process.env[name];
  try {
    const line = readFileSync('.env', 'utf8').split('\n').find((l) => l.startsWith(`${name}=`));
    return line?.slice(name.length + 1).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Signs a test JWT with the local private key. Issuer/audience come from .env so tokens match the server. */
export async function signToken(opts: { sub: string; scope: string; ttl: string; keyPath?: string }): Promise<string> {
  const key = await importPKCS8(readFileSync(opts.keyPath ?? '.keys/jwt-private.pem', 'utf8'), 'EdDSA');
  return new SignJWT({ scope: opts.scope })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
    .setSubject(opts.sub)
    .setIssuer(envValue('JWT_ISSUER') ?? 'agent-gateway-dev')
    .setAudience(envValue('JWT_AUDIENCE') ?? 'agent-gateway')
    .setIssuedAt()
    .setExpirationTime(opts.ttl)
    .setJti(crypto.randomUUID())
    .sign(key);
}
