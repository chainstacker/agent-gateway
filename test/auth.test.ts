import { SignJWT, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mintToken, publicPem, testApp } from './helpers.js';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('JWT authentication on POST /chat', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    ({ app } = await testApp());
  });
  afterAll(() => app.close());

  const chat = (headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/chat', headers, payload: { message: 'hello' } });

  it('accepts a valid token', async () => {
    const res = await chat({ authorization: `Bearer ${await mintToken()}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reply: expect.any(String), toolCalls: [] });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('rejects a missing token', async () => {
    const res = await chat();
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('unauthorized');
  });

  it('rejects an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await mintToken({ iat: now - 600, ttl: now - 300 });
    expect((await chat({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
  });

  it('rejects wrong issuer and wrong audience', async () => {
    expect((await chat({ authorization: `Bearer ${await mintToken({ issuer: 'evil' })}` })).statusCode).toBe(401);
    expect((await chat({ authorization: `Bearer ${await mintToken({ audience: 'other-service' })}` })).statusCode).toBe(401);
  });

  it('rejects a token signed by a different key', async () => {
    const other = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    expect((await chat({ authorization: `Bearer ${await mintToken({ key: other.privateKey })}` })).statusCode).toBe(401);
  });

  it('rejects alg=none', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: 'admin', scope: 'chat tools:read_file', iss: 'test-issuer', aud: 'test-audience', iat: now, exp: now + 300 })}.`;
    expect((await chat({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
  });

  it('rejects HS256 key-confusion (public key used as HMAC secret)', async () => {
    const token = await new SignJWT({ scope: 'chat tools:read_file' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('admin')
      .setIssuer('test-issuer')
      .setAudience('test-audience')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(publicPem));
    expect((await chat({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
  });

  it('rejects very long-lived tokens beyond JWT_MAX_TOKEN_AGE', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await mintToken({ iat: now - 2 * 86400, ttl: now + 86400 });
    expect((await chat({ authorization: `Bearer ${token}` })).statusCode).toBe(401);
  });

  it('returns 403 when the token lacks the chat scope', async () => {
    const res = await chat({ authorization: `Bearer ${await mintToken({ scope: 'tools:read_file' })}` });
    expect(res.statusCode).toBe(403);
  });

  it('validates the request body', async () => {
    const token = await mintToken();
    const res = await app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message: '' } });
    expect(res.statusCode).toBe(400);
  });
});
