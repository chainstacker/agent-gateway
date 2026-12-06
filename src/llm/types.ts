/**
 * Provider-neutral message format. Modeled on the Bedrock Converse shape because
 * it maps cleanly onto Anthropic, OpenAI and most other tool-calling APIs.
 * Swapping providers means writing one new class that implements LLMProvider.
 */
export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError: boolean };

export interface Message {
  role: 'user' | 'assistant';
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface CompletionRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens: number;
  signal?: AbortSignal;
}

export interface CompletionResponse {
  content: ContentBlock[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'other';
  usage: { inputTokens: number; outputTokens: number };
}

export interface ModelInfo {
  /** Provider key: bedrock | mock | scripted */
  provider: string;
  /** Exact model or inference profile ID sent to the provider. */
  id: string;
  /** Human-readable name for UIs, e.g. "Claude Sonnet 4.5". */
  displayName: string;
}

export interface LLMProvider {
  readonly name: string;
  readonly model: ModelInfo;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}
