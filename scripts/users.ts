/**
 * Creates the demo login accounts and enables login in .env.
 *
 *   npm run users                      # create admin + alice with random passwords (once)
 *   npm run users -- --reset           # new random passwords
 *   npm run users -- --reset --admin-password 'S3cure!pass' --user-password 'An0ther!pass'
 *
 * Writes AUTH_USERS (scrypt hashes, never plaintext) and JWT_PRIVATE_KEY to .env.
 * Passwords are printed once; they are not stored anywhere.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { hashPassword } from '../src/auth/passwords.js';

const { values } = parseArgs({
  options: {
    reset: { type: 'boolean', default: false },
    'admin-name': { type: 'string', default: 'admin' },
    'user-name': { type: 'string', default: 'alice' },
    'admin-password': { type: 'string' },
    'user-password': { type: 'string' },
  },
});

const PRIVATE_KEY_FILE = '.keys/jwt-private.pem';
if (!existsSync('.env') || !existsSync(PRIVATE_KEY_FILE)) {
  console.error('Run `npm run setup` first (it creates .env and the signing keys).');
  process.exit(1);
}

let env = readFileSync('.env', 'utf8');
const current = /^AUTH_USERS=(.+)$/m.exec(env)?.[1]?.trim();
if (current && !values.reset) {
  console.log('Login accounts already exist in .env. Use `npm run users -- --reset` to create new passwords.');
  process.exit(0);
}

const randomPassword = () => randomBytes(12).toString('base64url');
const accounts = [
  { username: values['admin-name'].toLowerCase(), role: 'admin', password: values['admin-password'] ?? randomPassword() },
  { username: values['user-name'].toLowerCase(), role: 'user', password: values['user-password'] ?? randomPassword() },
];
for (const a of accounts) {
  if (a.password.length < 10) {
    console.error(`Password for ${a.username} must be at least 10 characters.`);
    process.exit(1);
  }
}

const authUsers = (await Promise.all(accounts.map(async (a) => `${a.username}:${a.role}:${await hashPassword(a.password)}`))).join(',');
const privateKeyB64 = Buffer.from(readFileSync(PRIVATE_KEY_FILE, 'utf8')).toString('base64');

function setVar(name: string, value: string) {
  const line = `${name}=${value}`;
  const re = new RegExp(`^${name}=.*$`, 'm');
  env = re.test(env) ? env.replace(re, () => line) : `${env.trimEnd()}\n${line}\n`;
}
setVar('AUTH_USERS', authUsers);
setVar('JWT_PRIVATE_KEY', privateKeyB64);
writeFileSync('.env', env, { mode: 0o600 });

console.log('Login enabled. Restart the server, then sign in at http://localhost:8080/\n');
for (const a of accounts) console.log(`  ${a.role.padEnd(5)}  username: ${a.username.padEnd(10)} password: ${a.password}`);
console.log('\nSave these passwords now; only their hashes are stored.');
