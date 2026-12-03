import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { CONNECTOR_PATH } from '../shared/connect.ts';

const webDir = mkdtempSync(join(tmpdir(), 'kaiju-static-'));
after(() => rmSync(webDir, { recursive: true, force: true }));

const INDEX = `<!doctype html><title>app</title>${'<!-- padding -->'.repeat(100)}`;
const SCRIPT = 'export const word = "kaiju";\n'.repeat(200);
const FONT = Buffer.alloc(4096, 7);
mkdirSync(join(webDir, 'assets'));
mkdirSync(join(webDir, 'fonts'));
writeFileSync(join(webDir, 'index.html'), INDEX);
writeFileSync(join(webDir, 'assets', 'index-Ab12Cd34.js'), SCRIPT);
writeFileSync(join(webDir, 'sw.js'), '// worker\n'.repeat(200));
writeFileSync(join(webDir, 'theme.js'), '// theme\n'.repeat(200));
writeFileSync(join(webDir, 'manifest.webmanifest'), JSON.stringify({ name: 'x'.repeat(2000) }));
writeFileSync(join(webDir, 'fonts', 'glyphs.woff2'), FONT);

const db = openDb(':memory:');
const auth = new Auth(db);
auth.setPassword('correct horse battery');
const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), webDir });

const get = (path: string, encoding?: string) =>
  app.request(path, { headers: { 'x-forwarded-for': '192.168.1.5', ...(encoding ? { 'accept-encoding': encoding } : {}) } });
const bytes = async (r: Response) => Buffer.from(await r.arrayBuffer());
const IMMUTABLE = 'public, max-age=31536000, immutable';
const ASSET = '/assets/index-Ab12Cd34.js';

function assertSecurityHeaders(r: Response) {
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  assert.match(r.headers.get('content-security-policy') ?? '', /^default-src 'self';/);
}

test('static: a built file is sent compressed and may be kept for good', async () => {
  const r = await get(ASSET, 'gzip, deflate, br');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.equal(r.headers.get('vary'), 'Accept-Encoding');
  assert.equal(r.headers.get('cache-control'), IMMUTABLE);
  assert.equal(r.headers.get('content-length'), null, 'the uncompressed length must not be announced');
  assert.match(r.headers.get('content-type') ?? '', /javascript/);
  assertSecurityHeaders(r);
  const sent = await bytes(r);
  assert.ok(sent.length < SCRIPT.length);
  assert.equal(gunzipSync(sent).toString('utf8'), SCRIPT);
});

test('static: a browser that does not ask for compression gets the plain bytes', async () => {
  const r = await get(ASSET);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-encoding'), null);
  assert.equal(r.headers.get('vary'), 'Accept-Encoding');
  assert.equal(r.headers.get('cache-control'), IMMUTABLE);
  assert.equal((await bytes(r)).toString('utf8'), SCRIPT);
});

test('static: the page is checked again on every visit, at / and at every in-app address', async () => {
  for (const path of ['/', '/index.html', '/projects/7', '/settings']) {
    const r = await get(path, 'gzip');
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('cache-control'), 'no-cache', path);
    assert.equal(r.headers.get('content-encoding'), 'gzip', path);
    assert.equal(r.headers.get('vary'), 'Accept-Encoding', path);
    assertSecurityHeaders(r);
    assert.equal(gunzipSync(await bytes(r)).toString('utf8'), INDEX, path);
  }
});

test('static: the worker and manifest stay no-cache, and are compressed', async () => {
  for (const path of ['/sw.js', '/manifest.webmanifest']) {
    const r = await get(path, 'gzip');
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('cache-control'), 'no-cache', path);
    assert.equal(r.headers.get('content-encoding'), 'gzip', path);
    assert.deepEqual(gunzipSync(await bytes(r)), readFileSync(join(webDir, path)), path);
  }
});

test('static: files whose names do not change are never marked immutable', async () => {
  for (const path of ['/fonts/glyphs.woff2', '/theme.js']) {
    const r = await get(path, 'gzip');
    assert.equal(r.status, 200, path);
    assert.doesNotMatch(r.headers.get('cache-control') ?? '', /immutable/, path);
  }
  const font = await get('/fonts/glyphs.woff2', 'gzip');
  assert.equal(font.headers.get('content-encoding'), null, 'a font is already compressed');
  assert.deepEqual(await bytes(font), FONT);
});

test('static: a built file that is gone answers 404, not the page', async () => {
  for (const path of ['/assets/index-Old00000.js', '/assets/old.css', '/assets/', '/assets/a%2fb.js']) {
    const r = await get(path, 'gzip');
    assert.equal(r.status, 404, path);
    assert.doesNotMatch(r.headers.get('cache-control') ?? '', /immutable/, path);
    assert.doesNotMatch(r.headers.get('content-type') ?? '', /html/, path);
    assertSecurityHeaders(r);
  }
  assert.match(await (await get('/assets/index-Old00000.js')).text(), /Reload the page/);
});

test('static: /api/ answers and the connector are left as they were', async () => {
  for (const path of ['/api/health', '/api/projects', '/api/nothing-here']) {
    const r = await get(path, 'gzip');
    assert.equal(r.headers.get('content-encoding'), null, path);
    assert.equal(r.headers.get('vary'), null, path);
    assert.equal(r.headers.get('cache-control'), 'no-store', path);
    assertSecurityHeaders(r);
  }
  const connector = await get(CONNECTOR_PATH, 'gzip');
  assert.equal(connector.status, 200);
  assert.equal(connector.headers.get('content-encoding'), null);
  assert.equal(connector.headers.get('cache-control'), 'no-cache');
  assert.deepEqual(await bytes(connector), readFileSync(new URL('../mcp/server.ts', import.meta.url)));
});
