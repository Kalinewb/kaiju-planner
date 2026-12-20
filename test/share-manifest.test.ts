// "Send to Kaiju from other apps", the planner's side: the manifest gains Share and a "New idea" shortcut only while the
// switch is on, and a share that no worker caught is sent on to a page that says what to do, with nothing read or kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { EXPERIMENTAL_KEYS } from '../server/experimental.ts';

const pub = join(import.meta.dirname, '..', 'web', 'public');
const built = readFileSync(join(pub, 'manifest.webmanifest'));
const builtJson = JSON.parse(built.toString('utf8'));
const indexHtml = readFileSync(join(import.meta.dirname, '..', 'web', 'index.html'), 'utf8');
const ip = { 'x-forwarded-for': '192.168.1.5' };

function setup(o: { manifest?: boolean } = {}) {
  const webDir = mkdtempSync(join(tmpdir(), 'kaiju-share-'));
  cpSync(pub, webDir, { recursive: true });
  if (o.manifest === false) rmSync(join(webDir, 'manifest.webmanifest'));
  writeFileSync(join(webDir, 'index.html'), indexHtml);
  const db = openDb(':memory:'); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter(), webDir });
  const get = (p: string) => app.request(p, { headers: ip });
  const login = async () => (await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...ip }, body: JSON.stringify({ password: 'correct horse battery' }) })).headers.get('set-cookie')!.split(';')[0];
  const turn = async (on: boolean) => {
    const r = await app.request('/api/experimental', { method: 'POST', headers: { 'content-type': 'application/json', cookie: await login(), ...ip }, body: JSON.stringify({ share_to: on }) });
    assert.equal(r.status, 200);
  };
  return { app, db, get, turn, done: () => rmSync(webDir, { recursive: true, force: true }) };
}

const manifestOf = async (res: Response) => JSON.parse(await res.text());

test('share to: the setting is stored as exp_share_to and is off until someone turns it on', async () => {
  assert.equal(EXPERIMENTAL_KEYS.share_to, 'exp_share_to');
  const t = setup();
  try {
    const cookie = await (async () => (await t.app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...ip }, body: JSON.stringify({ password: 'correct horse battery' }) })).headers.get('set-cookie')!.split(';')[0])();
    const read = async () => (await (await t.app.request('/api/experimental', { headers: { cookie, ...ip } })).json()).share_to;
    assert.equal(await read(), false);
    await t.turn(true);
    assert.equal(await read(), true);
    assert.equal((t.db.prepare("SELECT value FROM settings WHERE key='exp_share_to'").get() as { value: string }).value, '1');
  } finally { t.done(); }
});

test('share to: with the switch off the manifest is the built file, byte for byte', async () => {
  const t = setup();
  try {
    const res = await t.get('/manifest.webmanifest');
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), built);
  } finally { t.done(); }
});

test('share to: with the switch on the manifest adds Share and the New idea shortcut and changes nothing else', async () => {
  const t = setup();
  try {
    await t.turn(true);
    const res = await t.get('/manifest.webmanifest');
    assert.equal(res.status, 200);
    const m = await manifestOf(res);
    assert.deepEqual(m.share_target, { action: '/idea', method: 'POST', enctype: 'application/x-www-form-urlencoded', params: { title: 'title', text: 'text', url: 'url' } });
    assert.deepEqual(m.shortcuts, [{ name: 'New idea', url: '/idea', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] }]);
    const { share_target, shortcuts, ...rest } = m;
    assert.deepEqual(rest, builtJson, 'every other field is as built');
  } finally { t.done(); }
});

test('share to: a change of the switch shows on the next request, both ways', async () => {
  const t = setup();
  try {
    assert.equal((await manifestOf(await t.get('/manifest.webmanifest'))).share_target, undefined);
    await t.turn(true);
    assert.ok((await manifestOf(await t.get('/manifest.webmanifest'))).share_target);
    await t.turn(false);
    const off = await t.get('/manifest.webmanifest');
    assert.deepEqual(Buffer.from(await off.arrayBuffer()), built);
  } finally { t.done(); }
});

test('share to: the manifest keeps its content type, no-cache and the same strict policy, on or off', async () => {
  const t = setup();
  try {
    const page = await t.get('/');
    const csp = page.headers.get('content-security-policy') ?? '';
    assert.match(csp, /^default-src 'self';/);
    for (const on of [false, true]) {
      if (on) await t.turn(true);
      const res = await t.get('/manifest.webmanifest');
      assert.match(res.headers.get('content-type') ?? '', /application\/manifest\+json/);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
      assert.equal(res.headers.get('content-security-policy'), csp);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('referrer-policy'), 'same-origin');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    }
  } finally { t.done(); }
});

test('share to: when the built manifest is missing the route steps aside, as it did before', async () => {
  const t = setup({ manifest: false });
  try {
    await t.turn(true);
    const res = await t.get('/manifest.webmanifest');
    assert.equal(await res.text(), indexHtml, 'the app page answers, as for any unknown address');
  } finally { t.done(); }
});

test('share to: a share no worker caught is sent to the lost-share address, reading nothing and writing nothing', async () => {
  const t = setup();
  const logged: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const spy = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
  const rows = () => Object.fromEntries((t.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
    .map(({ name }) => [name, JSON.stringify(t.db.prepare(`SELECT * FROM "${name}"`).all())]));
  try {
    for (const on of [false, true]) {
      if (on) await t.turn(true);
      const before = rows();
      Object.assign(console, { log: spy, error: spy, warn: spy, info: spy });
      let res: Response;
      try {
        res = await t.app.request('/idea', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...ip }, body: 'title=T&text=secret+words&url=https%3A%2F%2Fexample.com%2Fsecret' });
      } finally { Object.assign(console, saved); }
      assert.equal(res.status, 303);
      assert.equal(res.headers.get('location'), '/idea?from=share-lost');
      assert.equal(res.headers.get('set-cookie'), null);
      assert.deepEqual(rows(), before, 'nothing was written');
      assert.deepEqual(logged, [], 'nothing was logged');
    }
  } finally { Object.assign(console, saved); t.done(); }
});

test('share to: only POST /idea is added; the page itself is still the app page', async () => {
  const t = setup();
  try {
    const page = await t.get('/idea?from=share-lost');
    assert.equal(page.status, 200);
    assert.equal(await page.text(), indexHtml);
    assert.equal((await t.app.request('/idea', { method: 'PUT', headers: ip })).status, 404);
  } finally { t.done(); }
});
