import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('safety copies never overwrite an existing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-'));
  try {
    // Importing the server starts it, so it runs in a child process that can be ended.
    const server = new URL('../server/index.ts', import.meta.url).href;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', `const { safetyCopy } = await import(${JSON.stringify(server)}); process.stdout.write('\\n' + JSON.stringify([safetyCopy(), safetyCopy(), safetyCopy()])); process.exit(0);`],
      { env: { ...process.env, KAIJU_DATA: dir, PORT: '0', HOST: '127.0.0.1', KAIJU_COMMIT: 'test' }, encoding: 'utf8', timeout: 20000 });
    const paths: string[] = JSON.parse(out.trim().split('\n').at(-1)!);
    assert.equal(new Set(paths).size, 3);
    assert.equal(readdirSync(join(dir, 'pre-import-copies')).filter((f) => f.endsWith('.db')).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
