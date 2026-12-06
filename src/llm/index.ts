import type { Config } from '../config.js';
import { BedrockProvider } from './bedrock.js';
import { MockProvider } from './mock.js';
import type { LLMProvider } from './types.js';

export function createLLMProvider(config: Config): LLMProvider {
  switch (config.LLM_PROVIDER) {
    case 'bedrock':
      return new BedrockProvider(config.BEDROCK_MODEL_ID, config.AWS_REGION);
    case 'mock':
      return new MockProvider();
  }
}

export type { LLMProvider } from './types.js';
