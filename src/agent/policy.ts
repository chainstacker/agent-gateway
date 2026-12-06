import type { AuthUser } from '../auth/jwt.js';
import type { Tool } from '../tools/types.js';

/**
 * Per-request taint state. It only ever moves one way (clean -> tainted), and
 * it is updated by the executor from tool LABELS, never from model output.
 */
export interface TaintState {
  /** Content from outside the trust boundary (web pages) is in the context. */
  untrusted: boolean;
  /** Private data (sandbox files) is in the context. */
  sensitive: boolean;
}

export type Decision = { allow: true } | { allow: false; code: DenyCode; reason: string };
export type DenyCode = 'unknown_tool' | 'missing_scope' | 'tainted_context' | 'exfiltration_risk';

/** Which tools this user may see at all. Tools without the scope are never offered to the model. */
export function toolsForUser(user: AuthUser, tools: readonly Tool[]): Tool[] {
  return tools.filter((t) => !t.labels.requiredScope || user.scopes.has(t.labels.requiredScope));
}

/**
 * Authorization is checked in code on EVERY call, regardless of what was
 * advertised to the model. Rules:
 *
 *  1. Scope: the JWT must carry the tool's required scope.
 *  2. No privileged action after untrusted input: once a web page is in the
 *     context, any instruction to read files could have come from that page.
 *  3. No egress after sensitive input: once file contents are in the context,
 *     an outbound fetch could carry them to an attacker (e.g. ?data=...).
 *
 * Rules 2 and 3 break the "lethal trifecta" (private data + untrusted content
 * + an exfiltration channel) inside a single request. The user can still do
 * either action in a fresh request, where they are back in control.
 */
export function authorize(user: AuthUser, tool: Tool | undefined, taint: TaintState): Decision {
  if (!tool) return { allow: false, code: 'unknown_tool', reason: 'Unknown tool' };
  const { requiredScope, privileged, egress } = tool.labels;
  if (requiredScope && !user.scopes.has(requiredScope)) {
    return { allow: false, code: 'missing_scope', reason: `This account is not permitted to use ${tool.name}` };
  }
  if (privileged && taint.untrusted) {
    return {
      allow: false,
      code: 'tainted_context',
      reason: `${tool.name} is disabled for the rest of this request because untrusted external content was loaded. Ask again in a new message.`,
    };
  }
  if (egress && taint.sensitive) {
    return {
      allow: false,
      code: 'exfiltration_risk',
      reason: `${tool.name} is disabled for the rest of this request because private file contents are in context.`,
    };
  }
  return { allow: true };
}

export function applyTaint(taint: TaintState, tool: Tool): void {
  if (tool.labels.produces === 'untrusted') taint.untrusted = true;
  if (tool.labels.produces === 'sensitive') taint.sensitive = true;
}
