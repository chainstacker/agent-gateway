/**
 * Prints one token per demo role, ready to paste into the web console at http://localhost:8080/
 *
 *   npm run tokens
 */
import { signToken } from './sign.js';

const ttl = '8h';
const user = await signToken({ sub: 'alice', scope: 'chat', ttl });
const admin = await signToken({ sub: 'admin', scope: 'chat tools:read_file audit:read', ttl });

console.log(`User token (alice, scope: chat, valid ${ttl}):\n${user}\n`);
console.log(`Admin token (admin, scopes: chat tools:read_file audit:read, valid ${ttl}):\n${admin}`);
