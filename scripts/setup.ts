/**
 * One-time local setup:
 *  1. generates an Ed25519 keypair in .keys/ (gitignored) if absent;
 *  2. creates .env from .env.example with JWT_PUBLIC_KEY filled in.
 *
 * The private key never leaves your machine and is never read by the service.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose';

const KEY_DIR = '.keys';
const PRIV = `${KEY_DIR}/jwt-private.pem`;
const PUB = `${KEY_DIR}/jwt-public.pem`;

if (!existsSync(PRIV)) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  writeFileSync(PRIV, await exportPKCS8(privateKey), { mode: 0o600 });
  writeFileSync(PUB, await exportSPKI(publicKey));
  console.log(`Generated Ed25519 keypair in ${KEY_DIR}/`);
} else {
  console.log(`Keypair already exists in ${KEY_DIR}/ (delete it to rotate)`);
}

const randomSecret = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url');
const publicB64 = Buffer.from(readFileSync(PUB, 'utf8')).toString('base64');

if (!existsSync('.env')) {
  const template = readFileSync('.env.example', 'utf8');
  const filled = template
    .replace(/^JWT_PUBLIC_KEY=.*$/m, `JWT_PUBLIC_KEY=${publicB64}`)
    .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${randomSecret()}`);
  writeFileSync('.env', filled, { mode: 0o600 });
  console.log('Created .env with JWT_PUBLIC_KEY set.');
} else {
  console.log('.env already exists; not modified. Public key (base64) for JWT_PUBLIC_KEY:');
  console.log(publicB64);
}
