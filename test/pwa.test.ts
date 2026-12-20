import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { shellFiles, stampServiceWorker } from '../web/sw-build.ts';

const pub = join(import.meta.dirname, '..', 'web', 'public');
const manifest = JSON.parse(readFileSync(join(pub, 'manifest.webmanifest'), 'utf8'));
const swSource = readFileSync(join(pub, 'sw.js'), 'utf8');
const indexHtml = readFileSync(join(import.meta.dirname, '..', 'web', 'index.html'), 'utf8');

/** Width and height from a PNG's IHDR chunk; fails if the file is not a PNG. */
function pngSize(file: string): { width: number; height: number } {
  const b = readFileSync(file);
  assert.deepEqual([...b.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${file} is not a PNG`);
  assert.equal(b.toString('ascii', 12, 16), 'IHDR', `${file} has no IHDR first`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

test('pwa: the manifest makes Kaiju installable as a standalone app', () => {
  assert.equal(manifest.name, 'Kaiju Planner');
  assert.ok(typeof manifest.short_name === 'string' && manifest.short_name.length > 0 && manifest.short_name.length <= 12);
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/');
  assert.equal(manifest.display, 'standalone');
  // colours match the app: the light page background and the light header
  const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8');
  assert.equal(manifest.background_color, css.match(/--bg: (#[0-9a-f]{6})/)![1]);
  assert.equal(manifest.theme_color, css.match(/--panel: (#[0-9a-f]{6})/)![1]);
  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
  assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
  assert.ok(manifest.icons.some((i: { purpose?: string }) => i.purpose?.split(' ').includes('maskable')));
  assert.ok(manifest.icons.some((i: { purpose?: string }) => !i.purpose || i.purpose.split(' ').includes('any')));
});

test('pwa: every icon the manifest names is a PNG of its declared size', () => {
  for (const icon of manifest.icons as { src: string; sizes: string; type: string }[]) {
    assert.equal(icon.type, 'image/png');
    assert.match(icon.src, /^\/[\w/.-]+\.png$/);
    const file = join(pub, icon.src);
    assert.ok(existsSync(file), `${icon.src} is missing`);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(file), { width: w, height: h }, icon.src);
  }
});

test('pwa: index.html links the manifest, theme colours, Apple icon and app title', () => {
  assert.match(indexHtml, /<link rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(indexHtml, /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="#[0-9a-f]{6}"/);
  assert.match(indexHtml, /<meta name="theme-color" media="\(prefers-color-scheme: dark\)" content="#[0-9a-f]{6}"/);
  assert.match(indexHtml, /<meta name="apple-mobile-web-app-title" content="\w+"/);
  const apple = indexHtml.match(/<link rel="apple-touch-icon" href="([^"]+)"/);
  assert.ok(apple, 'no apple-touch-icon link');
  assert.deepEqual(pngSize(join(pub, apple[1])), { width: 180, height: 180 });
  // the inline SVG favicon stays
  assert.match(indexHtml, /<link rel="icon" href="data:image\/svg\+xml/);
});

test('pwa: the app registers the service worker only in production builds', () => {
  const main = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'main.tsx'), 'utf8');
  assert.match(main, /if \(import\.meta\.env\.PROD && 'serviceWorker' in navigator\)[\s\S]*register\('\/sw\.js'\)/);
});

// ---------- the service worker, run in a fake browser ----------

type Res = { status: number; body: string };
function runWorker(source: string, net: (url: string) => Promise<Res>) {
  const origin = 'https://kaiju.test';
  const listeners: Record<string, (e: unknown) => void> = {};
  const stores = new Map<string, Map<string, Res>>();
  const writes: string[] = [];
  const caches = {
    async open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name)!;
      const save = async (url: string) => { writes.push(url); s.set(url, await net(new URL(url, origin).href)); };
      return { addAll: async (urls: string[]) => { for (const u of urls) await save(u); }, add: save, put: async (u: string, r: Res) => { writes.push(String(u)); s.set(String(u), r); } };
    },
    async keys() { return [...stores.keys()]; },
    async delete(name: string) { return stores.delete(name); },
    async match(url: string, o?: { cacheName?: string }) {
      for (const [name, s] of stores) if (!o?.cacheName || o.cacheName === name) { const hit = s.get(url); if (hit) return hit; }
      return undefined;
    },
  };
  let skipped = false, claimed = false;
  const self = {
    location: { origin },
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
    skipWaiting: async () => { skipped = true; },
    clients: { claim: async () => { claimed = true; } },
  };
  vm.runInNewContext(source, { self, caches, fetch: (r: { url: string } | string) => net(typeof r === 'string' ? new URL(r, origin).href : r.url), URL, Promise, Set });
  const lifecycle = async (type: string) => { const waits: Promise<unknown>[] = []; listeners[type]({ waitUntil: (p: Promise<unknown>) => waits.push(p) }); await Promise.all(waits); };
  const request = (path: string, init: { method?: string; mode?: string } = {}): Promise<Res> | null => {
    let answer: Promise<Res> | null = null;
    listeners.fetch({ request: { url: new URL(path, origin).href, method: init.method ?? 'GET', mode: init.mode ?? 'cors' }, respondWith: (p: Promise<Res>) => { answer = p; } });
    return answer;
  };
  return { stores, writes, lifecycle, request, state: () => ({ skipped, claimed }) };
}

const stamp = (assets: string[], build = 'v2') => swSource.replace("const BUILD = 'dev';", `const BUILD = '${build}';`).replace('const BUILD_ASSETS = [];', `const BUILD_ASSETS = ${JSON.stringify(assets)};`);

test('pwa: the service worker has no code path that caches /api/', async () => {
  // In the source: no runtime cache writes at all; the only write is the install precache, which drops /api/.
  assert.ok(!/\.put\s*\(/.test(swSource), 'sw.js must not call cache.put');
  assert.ok(!/\.add\s*\(/.test(swSource), 'sw.js must not call cache.add');
  assert.equal(swSource.match(/\.addAll\s*\(/g)?.length, 1);
  assert.match(swSource, /addAll\(PRECACHE\)/);
  assert.match(swSource, /const PRECACHE = \[SHELL, \.\.\.BUILD_ASSETS\]\.filter\(\(p\) => !isApi\(p\)\)/);

  // In a fake browser: even if /api/ paths were stamped in, they are never saved or intercepted.
  const calls: string[] = [];
  const sw = runWorker(stamp(['/assets/app-1.js', '/api/projects', '/api/']), async (url) => { calls.push(url); return { status: 200, body: url }; });
  await sw.lifecycle('install');
  assert.deepEqual(sw.writes, ['/', '/assets/app-1.js']);
  for (const path of ['/api/projects', '/api/files/abc', '/api/', '/api']) {
    assert.equal(sw.request(path), null, `${path} (fetch) was intercepted`);
    assert.equal(sw.request(path, { mode: 'navigate' }), null, `${path} (page) was intercepted`);
    assert.equal(sw.request(path, { method: 'POST' }), null);
  }
  assert.equal(sw.request('https://elsewhere.test/x.js'), null, 'other sites are not intercepted');
  assert.equal(sw.request('/not-in-the-shell.png'), null, 'files outside the shell go straight to the network');
  // pages and shell files never write to the cache
  await sw.request('/projects/1', { mode: 'navigate' });
  await sw.request('/assets/app-1.js');
  assert.deepEqual(sw.writes, ['/', '/assets/app-1.js']);
});

test('pwa: pages come from the network first; the saved shell only when offline', async () => {
  let online = true, deploy = 'old';
  const sw = runWorker(stamp(['/assets/app-1.js']), async (url) => {
    if (!online) throw new TypeError('Failed to fetch');
    return { status: 200, body: `${deploy}:${new URL(url).pathname}` };
  });
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  assert.deepEqual(sw.state(), { skipped: true, claimed: true });
  deploy = 'new'; // a deploy happened: the next page load must get the new shell, not the saved one
  assert.equal((await sw.request('/', { mode: 'navigate' }))!.body, 'new:/');
  assert.equal((await sw.request('/projects/7', { mode: 'navigate' }))!.body, 'new:/projects/7');
  online = false; // offline: the saved shell and its files open the app
  assert.equal((await sw.request('/projects/7', { mode: 'navigate' }))!.body, 'old:/');
  assert.equal((await sw.request('/assets/app-1.js'))!.body, 'old:/assets/app-1.js');
});

test('pwa: a server error on a page falls back to the saved shell; nothing saved means the error stands', async () => {
  let status = 200;
  const sw = runWorker(stamp([]), async () => ({ status, body: `status ${status}` }));
  status = 502;
  assert.equal((await sw.request('/', { mode: 'navigate' }))!.body, 'status 502'); // not installed yet
  status = 200; await sw.lifecycle('install');
  status = 502;
  assert.equal((await sw.request('/', { mode: 'navigate' }))!.body, 'status 200');
  status = 404;
  assert.equal((await sw.request('/x', { mode: 'navigate' }))!.body, 'status 404');
});

test('pwa: a new build deletes the old shell when it takes over', async () => {
  const net = async (url: string) => ({ status: 200, body: url });
  const v1 = runWorker(stamp(['/assets/a.js'], 'v1'), net);
  await v1.lifecycle('install'); await v1.lifecycle('activate');
  const v2 = runWorker(stamp(['/assets/b.js'], 'v2'), net);
  // the new worker sees the same browser caches
  for (const [k, v] of v1.stores) v2.stores.set(k, v);
  await v2.lifecycle('install'); await v2.lifecycle('activate');
  assert.deepEqual([...v2.stores.keys()], ['kaiju-shell-v2']);
  assert.equal(v2.request('/assets/a.js'), null, 'the old build\'s files are no longer served');
});

test('pwa: the build stamps sw.js with a version that changes with the files, and never lists /api/', () => {
  const f = (path: string, s: string) => ({ path, bytes: new TextEncoder().encode(s) });
  const files = [f('index.html', '<html>'), f('assets/app-1.js', 'a'), f('sw.js', 'x'), f('assets/app-1.js.map', '{}'), f('fonts/LICENSE.txt', 'ofl'), f('theme.js', 't')];
  const out = stampServiceWorker(swSource, files);
  const version = out.match(/const BUILD = "([0-9a-f]{16})";/)?.[1];
  assert.ok(version);
  assert.match(out, /const BUILD_ASSETS = \["\/assets\/app-1\.js","\/theme\.js"\];/);
  assert.notEqual(stampServiceWorker(swSource, [...files.slice(0, 5), f('theme.js', 'changed')]).match(/const BUILD = "(\w+)"/)![1], version);
  assert.equal(stampServiceWorker(swSource, [...files].reverse()).match(/const BUILD = "(\w+)"/)![1], version, 'same files, same version');
  assert.deepEqual(shellFiles(['api/x.json', 'assets/a.js']), ['/assets/a.js']);
  assert.throws(() => stampServiceWorker('const BUILD = 1;', files), /must contain the lines/);
});

// ---------- served by the planner ----------

test('pwa: the planner serves the manifest and the worker, the worker with no-cache, under the same strict policy', async () => {
  const webDir = mkdtempSync(join(tmpdir(), 'kaiju-pwa-'));
  try {
    cpSync(pub, webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), indexHtml);
    const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword('correct horse battery');
    const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), webDir });
    const get = (p: string) => app.request(p, { headers: { 'x-forwarded-for': '192.168.1.5' } });

    const m = await get('/manifest.webmanifest');
    assert.equal(m.status, 200);
    assert.match(m.headers.get('content-type') ?? '', /application\/manifest\+json/);
    assert.equal((await m.json()).name, 'Kaiju Planner');

    const sw = await get('/sw.js');
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get('content-type') ?? '', /javascript/);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.match(await sw.text(), /kaiju-shell-/);

    const icon = await get('/icons/icon-192.png');
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');

    const page = await get('/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /rel="manifest"/);
    // default-src stays 'self', which already allows the manifest (manifest-src) and worker (worker-src)
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /^default-src 'self';/);
    assert.ok(!/(manifest|worker|script|connect)-src/.test(csp), 'no directive loosens default-src');
    assert.equal(sw.headers.get('content-security-policy'), csp);

    assert.equal((await get('/api/health')).headers.get('cache-control'), 'no-store');
  } finally { rmSync(webDir, { recursive: true, force: true }); }
});

test('pwa: the saved shell leaves out the manifest, so an installed app never reads an old copy', () => {
  assert.deepEqual(shellFiles(['assets/a.js', 'manifest.webmanifest', 'icons/icon-192.png']), ['/assets/a.js', '/icons/icon-192.png']);
  const out = stampServiceWorker(swSource, [{ path: 'manifest.webmanifest', bytes: new TextEncoder().encode('{}') }, { path: 'theme.js', bytes: new TextEncoder().encode('t') }]);
  assert.match(out, /const BUILD_ASSETS = \["\/theme\.js"\];/);
});
