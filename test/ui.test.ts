import { describe, expect, it } from 'vitest';
import { testApp } from './helpers.js';

describe('web console', () => {
  it('serves the UI with a strict Content-Security-Policy', async () => {
    const { app } = await testApp();
    const page = await app.inject({ method: 'GET', url: '/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');

    const js = await app.inject({ method: 'GET', url: '/ui/app.js' });
    expect(js.statusCode).toBe(200);
    expect(js.body).not.toMatch(/\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
    const docs = await app.inject({ method: 'GET', url: '/docs' });
    expect(docs.statusCode).toBe(200);
    expect(docs.headers['content-security-policy']).toContain("script-src 'self'");
    for (const tab of ['user-guide', 'api', 'developer-guide', 'extended-scope']) expect(docs.body).toContain(`data-tab="${tab}"`);
    const docsJs = await app.inject({ method: 'GET', url: '/ui/docs.js' });
    expect(docsJs.statusCode).toBe(200);
    expect(docsJs.body).toContain("path: '/chat'");
    expect(docsJs.body).not.toMatch(/\.(innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write/);
    // Only the fixed assets exist: no generic static file serving to traverse.
    expect((await app.inject({ method: 'GET', url: '/ui/../package.json' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/ui/server.ts' })).statusCode).toBe(404);
    await app.close();
  });

  it('can be disabled for API-only deployments', async () => {
    const { app } = await testApp({ config: { UI_ENABLED: 'false' } });
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
    await app.close();
  });
});
