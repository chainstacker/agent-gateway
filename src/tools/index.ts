import type { Config } from '../config.js';
import { createFetchUrlTool, type FetchImpl } from './fetchUrl.js';
import { createReadFileTool } from './readFile.js';
import type { Tool } from './types.js';

export function createTools(config: Config, overrides: { fetchImpl?: FetchImpl } = {}): Tool[] {
  return [
    createFetchUrlTool({ timeoutMs: config.FETCH_TIMEOUT_MS, maxBytes: config.FETCH_MAX_BYTES, fetchImpl: overrides.fetchImpl }),
    createReadFileTool({ sandboxDir: config.SANDBOX_DIR, maxBytes: config.READ_FILE_MAX_BYTES }),
  ] as Tool[];
}

export type { Tool } from './types.js';
