import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/server.js';
import { LogCapture, testConfig } from './helpers.js';
import { hashPassword } from '../src/auth/passwords.js';
import { privatePem } from './helpers.js';

// API Gateway exposes an explicit route allowlist (infra/terraform/modules/api-gateway/api.tf).
// If the app gains or loses a route, this test fails until the allowlist is updated.
describe('API Gateway route allowlist matches the app', () => {
  it('exposes exactly the routes the app serves', async () => {
    const tf = readFileSync(path.resolve(import.meta.dirname, '../infra/terraform/modules/api-gateway/api.tf'), 'utf8');
    const gateway = new Set([...tf.matchAll(/\{ path = "([^"]+)", method = "(get|post)"/g)].map((m) => `${m[2]!.toUpperCase()} ${m[1]}`));

    const appRoutes = new Set<string>();
    const app = await buildApp({
      // Every optional feature on, so every route is registered.
      config: testConfig({ AUTH_USERS: `admin:admin:${await hashPassword('x-password-123')}`, JWT_PRIVATE_KEY: Buffer.from(privatePem).toString('base64') }),
      logStream: new LogCapture(),
      onRoute: (r) => {
        for (const m of [r.method].flat()) if (m !== 'HEAD') appRoutes.add(`${m} ${r.url.startsWith('/ui/') ? '/ui/{file}' : r.url}`);
      },
    });
    await app.close();

    expect([...appRoutes].sort()).toEqual([...gateway].sort());

    // The API reference in the docs covers every API route (pages like / and /docs excluded).
    const docsJs = readFileSync(path.resolve(import.meta.dirname, '../public/docs.js'), 'utf8');
    const documented = new Set([...docsJs.matchAll(/method: '(GET|POST)',\s*path: '([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`));
    const pages = new Set(['GET /', 'GET /docs', 'GET /ui/{file}']);
    expect([...documented].sort()).toEqual([...appRoutes].filter((r) => !pages.has(r)).sort());
  });
});
