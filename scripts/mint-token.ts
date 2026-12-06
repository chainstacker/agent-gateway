/**
 * Mint a short-lived test JWT signed with the local private key.
 *
 *   npm run token -- --sub alice                         # chat only
 *   npm run token -- --sub admin --scope "chat tools:read_file" --ttl 30m
 */
import { parseArgs } from 'node:util';
import { signToken } from './sign.js';

const { values } = parseArgs({
  options: {
    sub: { type: 'string', default: 'alice' },
    scope: { type: 'string', default: 'chat' },
    ttl: { type: 'string', default: '1h' },
    key: { type: 'string', default: '.keys/jwt-private.pem' },
  },
});

process.stdout.write(`${await signToken({ sub: values.sub, scope: values.scope, ttl: values.ttl, keyPath: values.key })}\n`);
