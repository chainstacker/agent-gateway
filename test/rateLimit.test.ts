import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mintToken, testApp } from './helpers.js';

describe('per-user rate limiting', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    ({ app } = await testApp({ config: { RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW_MS: '60000' } }));
  });
  afterAll(() => app.close());

  const chat = (token: string) =>
    app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message: 'hi' } });

  it('allows up to the limit, then returns 429 with Retry-After', async () => {
    const alice = await mintToken({ sub: 'alice' });
    for (let i = 0; i < 3; i++) expect((await chat(alice)).statusCode).toBe(200);
    const limited = await chat(alice);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('keys on the verified user, not the IP or the token string', async () => {
    // Same IP (inject), different user: unaffected by alice being limited.
    expect((await chat(await mintToken({ sub: 'bob' }))).statusCode).toBe(200);
    // Same user, freshly minted token: still limited (no bypass by re-minting).
    expect((await chat(await mintToken({ sub: 'alice' }))).statusCode).toBe(429);
  });

  it('does not count unauthenticated requests against a user', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ method: 'POST', url: '/chat', payload: { message: 'hi' } });
      expect(res.statusCode).toBe(401);
    }
    expect((await chat(await mintToken({ sub: 'carol' }))).statusCode).toBe(200);
  });
});
