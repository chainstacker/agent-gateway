import dns from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { ToolError } from './types.js';

/**
 * Only globally routable unicast addresses are allowed. This blocks loopback,
 * RFC1918, link-local (incl. cloud metadata at 169.254.169.254), CGNAT,
 * unique-local IPv6, multicast, reserved ranges, and IPv4-mapped IPv6 tricks.
 */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const parsed = ipaddr.process(address); // unwraps ::ffff:127.0.0.1 to 127.0.0.1
  return parsed.range() === 'unicast';
}

const ALLOWED_PORTS = new Set(['', '80', '443']);

/** Static checks on a URL before any network activity. */
export function assertUrlAllowed(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ToolError('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new ToolError('Only http and https URLs are allowed');
  if (url.username || url.password) throw new ToolError('Credentials in URLs are not allowed');
  if (!ALLOWED_PORTS.has(url.port)) throw new ToolError('Only ports 80 and 443 are allowed');

  // WHATWG URL already normalises decimal/hex/octal IPv4 (e.g. http://2130706433/ -> 127.0.0.1).
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) throw new ToolError('Destination address is not allowed');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new ToolError('Destination host is not allowed');
  }
  return url;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/**
 * DNS lookup used by the HTTP client at CONNECT time. Validating here (rather
 * than resolving once up front) closes the DNS-rebinding gap: the address we
 * check is exactly the address the socket connects to, for every redirect hop.
 */
export function safeLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as dns.LookupAddress[];
    const blocked = list.find((a) => !isPublicAddress(a.address));
    if (blocked || list.length === 0) {
      const e: NodeJS.ErrnoException = new Error(`Blocked destination for ${hostname}`);
      e.code = 'ESSRFBLOCKED';
      return callback(e, []);
    }
    if (options.all) return callback(null, list);
    const first = list[0]!;
    return callback(null, first.address, first.family);
  });
}
