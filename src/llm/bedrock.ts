import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock as BedrockBlock,
  type Message as BedrockMessage,
  type Tool,
} from '@aws-sdk/client-bedrock-runtime';
import type { CompletionRequest, CompletionResponse, ContentBlock, LLMProvider, Message, ModelInfo } from './types.js';

/**
 * "us.anthropic.claude-sonnet-4-5-20250929-v1:0" -> "Claude Sonnet 4.5".
 * Falls back to the raw ID for models it doesn't recognise.
 */
export function describeBedrockModel(modelId: string): string {
  const id = modelId.replace(/^(us|eu|apac|global|jp|au|ca|us-gov)\./, '').replace(/^[a-z0-9-]+\./, '');
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  // Newer naming: claude-<family>-<major>[-<minor>]-<yyyymmdd>
  let m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?/.exec(id);
  if (m) return `Claude ${cap(m[1]!)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  // Older naming: claude-<major>[-<minor>]-<family>-<yyyymmdd>
  m = /^claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)/.exec(id);
  if (m) return `Claude ${cap(m[3]!)} ${m[1]}${m[2] ? `.${m[2]}` : ''}`;
  return modelId;
}

/**
 * AWS Bedrock via the Converse API (works for any Bedrock model that supports tool use).
 *
 * Credentials are resolved by the AWS SDK's default chain, never by this code:
 *   - AWS_BEARER_TOKEN_BEDROCK (Bedrock API key), or
 *   - AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or an IAM role in production.
 */
export class BedrockProvider implements LLMProvider {
  readonly name = 'bedrock';
  readonly model: ModelInfo;
  private readonly client: Pick<BedrockRuntimeClient, 'send'>;

  constructor(
    private readonly modelId: string,
    region: string,
    client?: Pick<BedrockRuntimeClient, 'send'>,
  ) {
    this.client = client ?? new BedrockRuntimeClient({ region, maxAttempts: 2 });
    this.model = { provider: 'bedrock', id: modelId, displayName: describeBedrockModel(modelId) };
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const tools: Tool[] = req.tools.map((t) => ({
      toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema as never } },
    }));

    const out = await this.client.send(
      new ConverseCommand({
        modelId: this.modelId,
        system: [{ text: req.system }],
        messages: req.messages.map(toBedrockMessage),
        // Bedrock rejects an empty tools array.
        ...(tools.length > 0 ? { toolConfig: { tools } } : {}),
        inferenceConfig: { maxTokens: req.maxTokens, temperature: 0 },
      }),
      { abortSignal: req.signal },
    );

    const content: ContentBlock[] = [];
    for (const block of out.output?.message?.content ?? []) {
      if (block.text !== undefined) content.push({ type: 'text', text: block.text });
      else if (block.toolUse) {
        content.push({
          type: 'tool_use',
          id: block.toolUse.toolUseId ?? '',
          name: block.toolUse.name ?? '',
          input: block.toolUse.input ?? {},
        });
      }
    }

    const stop = out.stopReason;
    return {
      content,
      stopReason: stop === 'tool_use' ? 'tool_use' : stop === 'end_turn' ? 'end_turn' : stop === 'max_tokens' ? 'max_tokens' : 'other',
      usage: { inputTokens: out.usage?.inputTokens ?? 0, outputTokens: out.usage?.outputTokens ?? 0 },
    };
  }
}

function toBedrockMessage(m: Message): BedrockMessage {
  return {
    role: m.role,
    content: m.content.map((b): BedrockBlock => {
      switch (b.type) {
        case 'text':
          return { text: b.text };
        case 'tool_use':
          return { toolUse: { toolUseId: b.id, name: b.name, input: b.input as never } };
        case 'tool_result':
          return {
            toolResult: { toolUseId: b.toolUseId, content: [{ text: b.content }], status: b.isError ? 'error' : 'success' },
          };
      }
    }),
  };
}
