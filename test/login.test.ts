import { generateKeyPair, exportPKCS8 } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseAccounts } from '../src/auth/login.js';
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';
import { privatePem, testApp } from './helpers.js';

const ADMIN_PW = 'admin-pass-123456';
const USER_PW = 'alice-pass-123456';
let authUsers: string;

beforeAll(async () => {
  authUsers = `admin:admin:${await hashPassword(ADMIN_PW)},alice:user:${await hashPassword(USER_PW)}`;
});

const loginConfig = (extra: Record<string, string> = {}) => ({
  AUTH_USERS: authUsers,
  JWT_PRIVATE_KEY: Buffer.from(privatePem).toString('base64'),
  ...extra,
});

async function login(app: Awaited<ReturnType<typeof testApp>>['app'], username: string, password: string) {
  return app.inject({ method: 'POST', url: '/auth/login', payload: { username, password } });
}

describe('password hashing', () => {
  it('verifies the right password and rejects others', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^scrypt\.32768\.8\.1\./);
    expect(hash).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('correct horse batterx', hash)).toBe(false);
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false);
  });

  it('rejects malformed AUTH_USERS at startup', () => {
    expect(() => parseAccounts('alice:user:plaintextpassword')).toThrow(/not a scrypt hash/);
    expect(() => parseAccounts('alice:superuser:scrypt.1.1.1.a.b')).toThrow(/unknown role/);
  });
});

describe('POST /auth/login', () => {
  it('issues tokens whose scopes come from the server-side role', async () => {
    const { app } = await testApp({ config: loginConfig() });
    const admin = await login(app, 'admin', ADMIN_PW);
    expect(admin.statusCode).toBe(200);
    expect(admin.headers['cache-control']).toBe('no-store');
    expect(admin.json().user).toEqual({ username: 'admin', role: 'admin', scopes: ['chat', 'tools:read_file', 'audit:read'] });

    // The issued token works end to end: admin can read files, alice cannot.
    const chat = (token: string) =>
      app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message: 'read file notes.txt' } });
    expect((await chat(admin.json().token)).json().toolCalls[0].status).toBe('ok');
    const alice = await login(app, 'Alice', USER_PW); // usernames are case-insensitive
    expect(alice.json().user.role).toBe('user');
    expect((await chat(alice.json().token)).json().toolCalls[0].status).toBe('denied');
    await app.close();
  });

  it('gives the same generic error for a wrong password and an unknown user', async () => {
    const { app } = await testApp({ config: loginConfig() });
    const wrong = await login(app, 'admin', 'nope-nope-nope');
    const unknown = await login(app, 'mallory', 'nope-nope-nope');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toEqual(unknown.json().error);
    await app.close();
  });

  it('rate-limits password guessing per IP and username', async () => {
    const { app } = await testApp({ config: loginConfig({ LOGIN_RATE_LIMIT_MAX: '3' }) });
    for (let i = 0; i < 3; i++) expect((await login(app, 'admin', `guess-${i}-xxxxx`)).statusCode).toBe(401);
    expect((await login(app, 'admin', ADMIN_PW)).statusCode).toBe(429); // even the right password, once limited
    expect((await login(app, 'alice', USER_PW)).statusCode).toBe(200); // other accounts unaffected
    await app.close();
  });

  it('never logs passwords', async () => {
    const { app, logs } = await testApp({ config: loginConfig() });
    await login(app, 'admin', ADMIN_PW);
    await login(app, 'admin', 'wrong-secret-xyz');
    await app.close();
    expect(logs.text).not.toContain(ADMIN_PW);
    expect(logs.text).not.toContain('wrong-secret-xyz');
    expect(logs.events('login_failed')[0]).toMatchObject({ username: 'admin' });
    expect(logs.events('login_succeeded')[0]).toMatchObject({ username: 'admin', role: 'admin' });
  });

  it('is absent when login is not configured', async () => {
    const { app } = await testApp();
    expect((await login(app, 'admin', ADMIN_PW)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/auth/config' })).json()).toEqual({ loginEnabled: false });
    await app.close();
  });

  it('refuses to start if the private key does not match the public key', async () => {
    const other = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    const otherPem = await exportPKCS8(other.privateKey);
    await expect(testApp({ config: loginConfig({ JWT_PRIVATE_KEY: Buffer.from(otherPem).toString('base64') }) })).rejects.toThrow(/does not match/);
  });
});
