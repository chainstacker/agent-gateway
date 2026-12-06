import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { Scopes } from '../auth/jwt.js';
import { ToolError, type Tool } from './types.js';

const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.json', '.csv']);

const Input = z.object({
  path: z
    .string()
    .min(1)
    .max(255)
    .refine((p) => !p.includes('\0'), 'invalid path'),
});

export interface ReadFileOptions {
  sandboxDir: string;
  maxBytes: number;
}

/**
 * Resolves a model-supplied relative path to a real file strictly inside the
 * sandbox. Defence in depth, each layer independently sufficient for its case:
 *  1. reject absolute paths and any `..` segment outright;
 *  2. reject dotfiles and non-allowlisted extensions;
 *  3. realpath() both root and target, then require containment, which
 *     defeats symlinks that point outside the sandbox;
 *  4. open with O_NOFOLLOW and fstat the handle (not the path) to narrow
 *     swap-after-check races, and require a regular file under the size cap.
 * In Docker the sandbox is also mounted read-only.
 */
export async function resolveSandboxPath(sandboxRoot: string, requested: string): Promise<string> {
  const normalized = requested.replace(/\\/g, '/');
  if (path.isAbsolute(normalized) || /^[a-zA-Z]:/.test(normalized)) throw new ToolError('Path must be relative to the sandbox');
  const segments = normalized.split('/');
  if (segments.includes('..')) throw new ToolError('Path traversal is not allowed');
  if (segments.some((s) => s.startsWith('.') && s !== '.')) throw new ToolError('Hidden files are not allowed');
  if (!ALLOWED_EXTENSIONS.has(path.extname(normalized).toLowerCase())) {
    throw new ToolError(`File type not allowed (allowed: ${[...ALLOWED_EXTENSIONS].join(', ')})`);
  }

  const root = await realpath(sandboxRoot);
  let real: string;
  try {
    real = await realpath(path.resolve(root, normalized));
  } catch {
    throw new ToolError('File not found');
  }
  const rel = path.relative(root, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new ToolError('Path escapes the sandbox');
  return real;
}

export function createReadFileTool(opts: ReadFileOptions): Tool<typeof Input> {
  return {
    name: 'read_file',
    description:
      'Read a UTF-8 text file (.txt, .md, .json, .csv) from the sandbox directory. ' +
      'Input is a path relative to the sandbox root, e.g. "notes.txt".',
    input: Input,
    labels: { requiredScope: Scopes.READ_FILE, privileged: true, egress: false, produces: 'sensitive' },
    auditTarget: (input) => {
      const p = (input as { path?: unknown })?.path;
      return typeof p === 'string' ? p.slice(0, 255) : undefined;
    },
    async run({ path: requested }) {
      const real = await resolveSandboxPath(opts.sandboxDir, requested);
      const handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
        throw new ToolError('File could not be opened');
      });
      try {
        const st = await handle.stat();
        if (!st.isFile()) throw new ToolError('Not a regular file');
        if (st.size > opts.maxBytes) throw new ToolError(`File too large (max ${opts.maxBytes} bytes)`);
        const buf = Buffer.alloc(st.size);
        await handle.read(buf, 0, st.size, 0);
        return { output: buf.toString('utf8'), logFields: { bytes: st.size } };
      } finally {
        await handle.close();
      }
    },
  };
}
