import { loadConfig } from './config.js';
import { buildApp } from './server.js';

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    // Config errors never contain secret values, only variable names and reasons.
    console.error((err as Error).message);
    process.exit(1);
  }

  const app = await buildApp({ config });
  app.log.info({
    event: 'startup',
    llm: config.LLM_PROVIDER,
    model: config.LLM_PROVIDER === 'bedrock' ? config.BEDROCK_MODEL_ID : 'mock',
    redis: Boolean(config.REDIS_URL),
    env: config.NODE_ENV,
  });
  // The usual cause: .env wasn't loaded (e.g. plain `node dist/index.js`), so the mock default applied.
  if (config.LLM_PROVIDER === 'mock' && (process.env.AWS_BEARER_TOKEN_BEDROCK || process.env.AWS_ACCESS_KEY_ID)) {
    app.log.warn({ event: 'mock_model_with_aws_credentials', hint: 'AWS credentials are set but LLM_PROVIDER is mock. Set LLM_PROVIDER=bedrock.' });
  }

  const shutdown = async (signal: string) => {
    app.log.info({ event: 'shutdown', signal });
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.PORT, host: config.HOST });
}

void main();
