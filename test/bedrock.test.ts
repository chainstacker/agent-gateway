import type { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { describe, expect, it } from 'vitest';
import { BedrockProvider } from '../src/llm/bedrock.js';

describe('BedrockProvider (Converse API mapping, no network)', () => {
  it('maps messages/tools to Converse and parses tool_use responses', async () => {
    const sent: ConverseCommand[] = [];
    const client = {
      send: async (cmd: ConverseCommand) => {
        sent.push(cmd);
        return {
          output: { message: { role: 'assistant', content: [{ text: 'Let me check.' }, { toolUse: { toolUseId: 't1', name: 'fetch_url', input: { url: 'https://example.com' } } }] } },
          stopReason: 'tool_use',
          usage: { inputTokens: 12, outputTokens: 5 },
        };
      },
    } as never;

    const provider = new BedrockProvider('test-model', 'us-east-1', client);
    const res = await provider.complete({
      system: 'sys',
      maxTokens: 100,
      tools: [{ name: 'fetch_url', description: 'd', inputSchema: { type: 'object' } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'hi' }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 't0', name: 'fetch_url', input: { url: 'x' } }] },
        { role: 'user', content: [{ type: 'tool_result', toolUseId: 't0', content: 'denied', isError: true }] },
      ],
    });

    const input = sent[0]!.input;
    expect(input.modelId).toBe('test-model');
    expect(input.system).toEqual([{ text: 'sys' }]);
    expect(input.toolConfig?.tools?.[0]?.toolSpec?.name).toBe('fetch_url');
    expect(input.messages?.[2]?.content?.[0]).toEqual({ toolResult: { toolUseId: 't0', content: [{ text: 'denied' }], status: 'error' } });
    expect(input.inferenceConfig).toEqual({ maxTokens: 100, temperature: 0 });

    expect(res.stopReason).toBe('tool_use');
    expect(res.usage).toEqual({ inputTokens: 12, outputTokens: 5 });
    expect(res.content[1]).toEqual({ type: 'tool_use', id: 't1', name: 'fetch_url', input: { url: 'https://example.com' } });
  });

  it('omits toolConfig when no tools are offered (Bedrock rejects empty arrays)', async () => {
    let captured: ConverseCommand | undefined;
    const client = { send: async (c: ConverseCommand) => ((captured = c), { output: { message: { content: [{ text: 'ok' }] } }, stopReason: 'end_turn' }) } as never;
    await new BedrockProvider('m', 'us-east-1', client).complete({ system: 's', maxTokens: 10, tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    expect(captured!.input.toolConfig).toBeUndefined();
  });
});

describe('model display names', () => {
  it('turns Bedrock IDs into readable names', async () => {
    const { describeBedrockModel } = await import('../src/llm/bedrock.js');
    expect(describeBedrockModel('us.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe('Claude Sonnet 4.5');
    expect(describeBedrockModel('anthropic.claude-opus-4-1-20250805-v1:0')).toBe('Claude Opus 4.1');
    expect(describeBedrockModel('global.anthropic.claude-haiku-4-5-20251001-v1:0')).toBe('Claude Haiku 4.5');
    expect(describeBedrockModel('anthropic.claude-3-5-sonnet-20240620-v1:0')).toBe('Claude Sonnet 3.5');
    expect(describeBedrockModel('meta.llama3-70b-instruct-v1:0')).toBe('meta.llama3-70b-instruct-v1:0');
  });

  it('reports the model in /readyz and in chat responses', async () => {
    const { testApp, mintToken } = await import('./helpers.js');
    const { BedrockProvider } = await import('../src/llm/bedrock.js');
    const client = { send: async () => ({ output: { message: { content: [{ text: '**hi**' }] } }, stopReason: 'end_turn' }) } as never;
    const llm = new BedrockProvider('us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'us-east-1', client);
    const { app } = await testApp({ llm });
    const ready = (await app.inject({ method: 'GET', url: '/readyz' })).json();
    expect(ready.model).toEqual({ provider: 'bedrock', id: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5' });
    const chat = await app.inject({ method: 'POST', url: '/chat', headers: { authorization: `Bearer ${await mintToken()}` }, payload: { message: 'hi' } });
    expect(chat.json().model).toEqual({ id: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0', displayName: 'Claude Sonnet 4.5' });
    await app.close();
  });
});
