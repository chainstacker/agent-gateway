import { describe, expect, it } from 'vitest';
import { safeFetchText } from '../src/tools/fetchUrl.js';
import { assertUrlAllowed, isPublicAddress, safeLookup } from '../src/tools/ssrf.js';
import { fakeFetch } from './helpers.js';

describe('fetch_url SSRF protections', () => {
  it.each([
    'http://127.0.0.1/',
    'http://localhost:80/',
    'http://169.254.169.254/latest/meta-data/', // cloud metadata
    'http://10.0.0.5/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/', // IPv4-mapped IPv6
    'http://2130706433/', // decimal 127.0.0.1
    'http://0x7f.1/', // hex shorthand
    'http://0.0.0.0/',
    'http://redis.internal/',
    'file:///etc/passwd',
    'gopher://example.com/',
    'http://user:pass@example.com/',
    'http://example.com:6379/',
  ])('rejects %s', (url) => {
    expect(() => assertUrlAllowed(url)).toThrow();
  });

  it('allows ordinary public URLs', () => {
    expect(assertUrlAllowed('https://example.com/page?q=1').hostname).toBe('example.com');
  });

  it('classifies addresses', () => {
    expect(isPublicAddress('93.184.216.34')).toBe(true);
    expect(isPublicAddress('100.64.0.1')).toBe(false); // CGNAT
    expect(isPublicAddress('fd00::1')).toBe(false); // unique local
    expect(isPublicAddress('fe80::1')).toBe(false); // link local
  });

  it('blocks hostnames that RESOLVE to private addresses at connect time (DNS rebinding)', async () => {
    const result = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
      safeLookup('localhost', {}, (err) => resolve(err)),
    );
    expect(result?.code).toBe('ESSRFBLOCKED');
  });

  it('re-validates every redirect hop', async () => {
    const fetchImpl = fakeFetch({
      'https://public.example/': { status: 302, location: 'http://169.254.169.254/latest/meta-data/iam' },
    });
    await expect(safeFetchText('https://public.example/', { timeoutMs: 1000, maxBytes: 1000, fetchImpl }, new AbortController().signal)).rejects.toThrow(
      /not allowed/,
    );
    expect(fetchImpl.calls).toEqual(['https://public.example/']);
  });

  it('caps response size and rejects binary content types', async () => {
    const fetchImpl = fakeFetch({
      'https://big.example/': { type: 'text/plain', body: 'a'.repeat(5000) },
      'https://bin.example/': { type: 'application/octet-stream', body: 'x' },
    });
    const opts = { timeoutMs: 1000, maxBytes: 100, fetchImpl };
    const sig = new AbortController().signal;
    const big = await safeFetchText('https://big.example/', opts, sig);
    expect(big.text.length).toBe(100);
    expect(big.truncated).toBe(true);
    await expect(safeFetchText('https://bin.example/', opts, sig)).rejects.toThrow(/content type/);
  });
});
