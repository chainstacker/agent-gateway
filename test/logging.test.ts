import { describe, expect, it } from 'vitest';
import { fakeFetch, mintToken, testApp } from './helpers.js';

describe('structured logging hygiene', () => {
  it('never logs tokens, message bodies, file contents or fetched content', async () => {
    const secretMessage = 'my password is hunter2 please read file notes.txt';
    const fetchImpl = fakeFetch({ 'https://example.com/private-path?apikey=abc123': { body: 'PAGE-BODY-MARKER' } });
    const { app, logs } = await testApp({ fetchImpl });
    const token = await mintToken({ scope: 'chat tools:read_file' });

    await app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${token}` }, payload: { message: secretMessage } });
    await app.inject({
      method: 'POST',
      url: '/chat?debug=sensitive-query',
      headers: { authorization: `Bearer ${token}` },
      payload: { message: 'fetch https://example.com/private-path?apikey=abc123' },
    });
    await app.close();

    const text = logs.text;
    expect(logs.lines.length).toBeGreaterThan(5);
    for (const forbidden of [token, 'hunter2', 'Q3 launch', 'PAGE-BODY-MARKER', 'apikey=abc123', 'sensitive-query', 'private-path']) {
      expect(text).not.toContain(forbidden);
    }
    // Every line is valid JSON with a request id, and we still log useful metadata.
    for (const line of logs.lines) expect(() => JSON.parse(line)).not.toThrow();
    expect(logs.events('chat_request')[0]).toMatchObject({ userId: 'alice', messageChars: secretMessage.length, reqId: expect.any(String) });
    expect(logs.events('tool_call').find((e) => e.tool === 'fetch_url')).toMatchObject({ status: 'ok', host: 'example.com' });
  });

  it('honours a well-formed upstream X-Request-Id and ignores a malicious one', async () => {
    const { app } = await testApp();
    const good = await app.inject({ method: 'GET', url: '/healthz', headers: { 'x-request-id': 'abc-123-def-456' } });
    expect(good.headers['x-request-id']).toBe('abc-123-def-456');
    const bad = await app.inject({ method: 'GET', url: '/healthz', headers: { 'x-request-id': 'x\n{"forged":true}' } });
    expect(bad.headers['x-request-id']).not.toContain('forged');
    await app.close();
  });

  it('protects /metrics when METRICS_TOKEN is set', async () => {
    const { app } = await testApp({ config: { METRICS_TOKEN: 'metrics-token-0123456789' } });
    expect((await app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer metrics-token-0123456789' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('http_requests_total');
    await app.close();
  });
});

describe('client IP behind proxies', () => {
  it('with TRUST_PROXY=1, a spoofed X-Forwarded-For entry cannot dodge the login rate limit', async () => {
    const { hashPassword } = await import('../src/auth/passwords.js');
    const { privatePem } = await import('./helpers.js');
    const users = `admin:admin:${await hashPassword('admin-pass-123456')}`;
    const { app } = await testApp({
      config: { TRUST_PROXY: '1', LOGIN_RATE_LIMIT_MAX: '2', AUTH_USERS: users, JWT_PRIVATE_KEY: Buffer.from(privatePem).toString('base64') },
    });
    // API Gateway appends the real client IP (203.0.113.9) after whatever the client sent.
    const attempt = (spoofed: string) =>
      app.inject({ method: 'POST', url: '/auth/login', headers: { 'x-forwarded-for': `${spoofed}, 203.0.113.9` }, payload: { username: 'admin', password: 'wrong-password-x' } });
    expect((await attempt('1.1.1.1')).statusCode).toBe(401);
    expect((await attempt('2.2.2.2')).statusCode).toBe(401);
    expect((await attempt('3.3.3.3')).statusCode).toBe(429); // same real IP despite new spoofed values
    await app.close();
  });
});
