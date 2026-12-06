import type { z } from 'zod';

/**
 * Security labels drive the policy engine (see agent/policy.ts). They describe
 * what a tool CAN do, so the policy never has to trust what the model says.
 */
export interface ToolLabels {
  /** Requires an explicit scope in the caller's JWT. */
  requiredScope?: string;
  /** Can reach private/user data. Blocked once untrusted content is in context. */
  privileged: boolean;
  /** Can send data outside the service. Blocked once sensitive data is in context. */
  egress: boolean;
  /** How the tool's OUTPUT taints the conversation. */
  produces: 'untrusted' | 'sensitive';
}

export interface ToolRunContext {
  signal: AbortSignal;
}

export interface ToolResult {
  output: string;
  /** Safe-to-log metadata (never raw content). */
  logFields?: Record<string, string | number | boolean>;
}

export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  labels: ToolLabels;
  run(input: z.infer<S>, ctx: ToolRunContext): Promise<ToolResult>;
  /** What the call touches, for the audit log (a path or hostname, never content). */
  auditTarget?(input: unknown): string | undefined;
}

/** Error whose message is safe to show to the model and the user. */
export class ToolError extends Error {}
