import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { assertUrlAllowed, safeLookup } from './ssrf.js';
import { ToolError, type Tool } from './types.js';

const Input = z.object({ url: z.string().min(1).max(2048) });

export interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
}
export type FetchImpl = (url: string, init: { signal: AbortSignal }) => Promise<FetchResponseLike>;

export interface FetchUrlOptions {
  timeoutMs: number;
  maxBytes: number;
  /** Injectable for tests; defaults to an SSRF-hardened undici client. */
  fetchImpl?: FetchImpl;
}

const MAX_REDIRECTS = 3;
const TEXT_TYPES = /^(text\/|application\/(json|xml|xhtml\+xml))/i;

function defaultFetch(): FetchImpl {
  // A dedicated agent whose every TCP connection goes through safeLookup.
  const dispatcher = new Agent({ connect: { lookup: safeLookup as never }, connectTimeout: 5_000 });
  return async (url, { signal }) => {
    const res = await undiciFetch(url, {
      dispatcher,
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'agent-gateway/0.1 (+fetch_url tool)', accept: 'text/html,text/plain,application/json;q=0.9' },
    });
    return res as unknown as FetchResponseLike;
  };
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function readCapped(body: AsyncIterable<Uint8Array> | null, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!body) return { text: '', truncated: false };
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    const remaining = maxBytes - total;
    if (chunk.byteLength >= remaining) {
      chunks.push(Buffer.from(chunk.subarray(0, remaining)));
      return { text: Buffer.concat(chunks).toString('utf8'), truncated: true };
    }
    chunks.push(Buffer.from(chunk));
    total += chunk.byteLength;
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated: false };
}

export async function safeFetchText(rawUrl: string, opts: FetchUrlOptions, signal: AbortSignal) {
  const fetchImpl = opts.fetchImpl ?? defaultFetch();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs)]);
  let url = assertUrlAllowed(rawUrl);

  for (let hop = 0; ; hop++) {
    let res: FetchResponseLike;
    try {
      res = await fetchImpl(url.toString(), { signal: timeout });
    } catch (err) {
      const msg = String((err as { cause?: { code?: string } })?.cause?.code ?? (err as Error).name);
      if (msg.includes('ESSRFBLOCKED')) throw new ToolError('Destination address is not allowed');
      if (msg === 'TimeoutError' || msg === 'AbortError') throw new ToolError('Request timed out');
      throw new ToolError('Request failed');
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new ToolError(`Redirect without location (status ${res.status})`);
      if (hop >= MAX_REDIRECTS) throw new ToolError('Too many redirects');
      // Every hop is re-validated: a public URL may redirect to an internal one.
      url = assertUrlAllowed(new URL(location, url).toString());
      continue;
    }
    if (res.status >= 400) throw new ToolError(`Upstream returned HTTP ${res.status}`);

    const type = res.headers.get('content-type') ?? '';
    if (!TEXT_TYPES.test(type)) throw new ToolError(`Unsupported content type: ${type.split(';')[0] || 'unknown'}`);
    const { text, truncated } = await readCapped(res.body, opts.maxBytes);
    const body = /html/i.test(type) ? htmlToText(text) : text;
    return { url, text: body, truncated };
  }
}

export function createFetchUrlTool(options: FetchUrlOptions): Tool<typeof Input> {
  const opts = { ...options, fetchImpl: options.fetchImpl ?? defaultFetch() };
  return {
    name: 'fetch_url',
    description: 'Fetch a public web page over http(s) and return its text content.',
    input: Input,
    labels: { privileged: false, egress: true, produces: 'untrusted' },
    // Hostname only: full URLs can carry tokens or exfiltrated data in the query string.
    auditTarget: (input) => {
      try {
        return new URL(String((input as { url?: unknown })?.url)).hostname;
      } catch {
        return undefined;
      }
    },
    async run({ url }, ctx) {
      const result = await safeFetchText(url, opts, ctx.signal);
      return {
        output: result.truncated ? `${result.text}\n[truncated]` : result.text,
        logFields: { host: result.url.hostname, chars: result.text.length },
      };
    },
  };
}
