import { Writable } from 'node:stream';
import path from 'node:path';
import { SignJWT, exportPKCS8, exportSPKI, generateKeyPair, type CryptoKey } from 'jose';
import { loadConfig, type Config } from '../src/config.js';
import type { LLMProvider } from '../src/llm/types.js';
import { buildApp } from '../src/server.js';
import type { FetchImpl } from '../src/tools/fetchUrl.js';

export const ISSUER = 'test-issuer';
export const AUDIENCE = 'test-audience';

const keys = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
export const privateKey: CryptoKey = keys.privateKey;
export const publicPem = await exportSPKI(keys.publicKey);
export const privatePem = await exportPKCS8(keys.privateKey);

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    JWT_PUBLIC_KEY: Buffer.from(publicPem).toString('base64'),
    JWT_ISSUER: ISSUER,
    JWT_AUDIENCE: AUDIENCE,
    LLM_PROVIDER: 'mock',
    SANDBOX_DIR: path.resolve(import.meta.dirname, '../sandbox'),
    RATE_LIMIT_MAX: '100',
    ...overrides,
  });
}

export interface TokenOpts {
  sub?: string;
  scope?: string;
  ttl?: string | number;
  issuer?: string;
  audience?: string;
  key?: CryptoKey;
  iat?: number;
}

export async function mintToken(opts: TokenOpts = {}): Promise<string> {
  const jwt = new SignJWT({ scope: opts.scope ?? 'chat' })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setSubject(opts.sub ?? 'alice')
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? AUDIENCE)
    .setIssuedAt(opts.iat)
    .setExpirationTime(opts.ttl ?? '5m');
  return jwt.sign(opts.key ?? privateKey);
}

/** Captures every log line so tests can assert on what was (not) logged. */
export class LogCapture extends Writable {
  lines: string[] = [];
  override _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.lines.push(...chunk.toString().split('\n').filter(Boolean));
    cb();
  }
  get text() {
    return this.lines.join('\n');
  }
  events(name: string) {
    return this.lines.map((l) => JSON.parse(l)).filter((l) => l.event === name);
  }
}

export async function testApp(opts: { config?: Record<string, string>; llm?: LLMProvider; fetchImpl?: FetchImpl } = {}) {
  const logs = new LogCapture();
  const app = await buildApp({ config: testConfig(opts.config), llm: opts.llm, fetchImpl: opts.fetchImpl, logStream: logs });
  await app.ready();
  return { app, logs };
}

/** A fake upstream web server for fetch_url, so tests never touch the network. */
export function fakeFetch(pages: Record<string, { status?: number; type?: string; body?: string; location?: string }>): FetchImpl & { calls: string[] } {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    const page = pages[url] ?? { status: 404, body: 'not found' };
    const headers = new Map<string, string>([['content-type', page.type ?? 'text/html']]);
    if (page.location) headers.set('location', page.location);
    return {
      status: page.status ?? 200,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      body: (async function* () {
        yield Buffer.from(page.body ?? '');
      })(),
    };
  }) as unknown as FetchImpl & { calls: string[] };
  impl.calls = calls;
  return impl;
}
