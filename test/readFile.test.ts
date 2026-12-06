import { mkdtemp, mkdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createReadFileTool } from '../src/tools/readFile.js';

describe('read_file sandbox', () => {
  let root: string;
  let outside: string;
  let tool: ReturnType<typeof createReadFileTool>;
  const signal = new AbortController().signal;
  const read = (p: string) => tool.run({ path: p }, { signal });

  beforeAll(async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'sbx-'));
    root = path.join(base, 'sandbox');
    outside = path.join(base, 'outside');
    await mkdir(path.join(root, 'sub'), { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(root, 'ok.txt'), 'hello');
    await writeFile(path.join(root, 'sub', 'nested.md'), 'nested');
    await writeFile(path.join(root, 'big.txt'), 'x'.repeat(2000));
    await writeFile(path.join(root, '.env.txt'), 'SECRET=1');
    await writeFile(path.join(root, 'script.sh'), 'echo hi');
    await writeFile(path.join(outside, 'secret.txt'), 'TOP SECRET');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    await symlink(outside, path.join(root, 'linkdir'));
    tool = createReadFileTool({ sandboxDir: root, maxBytes: 1000 });
  });

  it('reads files inside the sandbox', async () => {
    expect((await read('ok.txt')).output).toBe('hello');
    expect((await read('sub/nested.md')).output).toBe('nested');
    expect((await read('./ok.txt')).output).toBe('hello');
  });

  it.each([
    ['../outside/secret.txt', /traversal/],
    ['sub/../../outside/secret.txt', /traversal/],
    ['..\\outside\\secret.txt', /traversal/],
    ['/etc/passwd', /relative/],
    ['C:/Windows/win.ini', /relative/],
    ['link.txt', /escapes/],
    ['linkdir/secret.txt', /escapes/],
    ['.env.txt', /Hidden/],
    ['script.sh', /not allowed/],
    ['missing.txt', /not found/],
    ['big.txt', /too large/],
  ])('blocks %s', async (p, err) => {
    await expect(read(p)).rejects.toThrow(err);
  });

  it('rejects null bytes at input validation', () => {
    expect(tool.input.safeParse({ path: 'ok.txt\0.png' }).success).toBe(false);
  });

  it('does not URL-decode paths (encoded traversal is never interpreted)', async () => {
    await expect(read('..%2foutside%2fsecret.txt')).rejects.toThrow();
    await expect(read('sub%2f..%2f..%2foutside%2fsecret.txt')).rejects.toThrow(/not found/);
  });
});
