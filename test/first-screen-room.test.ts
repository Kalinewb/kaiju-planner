// The size budget (first-screen-size.test.ts) is the hard limit. This keeps room under it, so that ordinary
// web work still fits: a page that login and Overview do not need belongs in a lazyPage (web/src/lazy-page.tsx).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOM_LIMIT = 147_000;

const root = join(import.meta.dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'kaiju-room-')); // never dist/: this must not disturb a build someone is using
after(() => rmSync(out, { recursive: true, force: true }));

test('first screen: the entry script leaves room under the size budget', () => {
  const built = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir'], { cwd: root, encoding: 'utf8' });
  assert.equal(built.status, 0, `the build failed:\n${built.stdout}\n${built.stderr}`);
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  const tag = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).find((t) => /\stype="module"/.test(t));
  const src = tag && /\ssrc="\/?([^"]+)"/.exec(tag)?.[1];
  assert.ok(src, 'index.html names no module script');
  const size = gzipSync(readFileSync(join(out, src))).length;
  assert.ok(size <= ROOM_LIMIT, `The first script is ${size} bytes gzipped, over ${ROOM_LIMIT}. Load what grew with lazyPage (web/src/lazy-page.tsx) if login and Overview do not need it.`);
});
