// The service worker's hand-over for "Send to Kaiju from other apps": a share is answered with a redirect, held in
// memory only, handed to the page once, and forgotten. Runs web/public/sw.js in a small fake browser; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const swSource = readFileSync(join(import.meta.dirname, '..', 'web', 'public', 'sw.js'), 'utf8');
const origin = 'https://kaiju.test';

type Listener = (e: any) => unknown;
type Sent = { type: string; title?: string; text?: string; url?: string; none?: boolean };

function runWorker() {
  const listeners: Record<string, Listener> = {};
  const fetched: string[] = [];
  const timers = new Map<number, { at: number; fn: () => void }>();
  let now = 0, nextTimer = 1;
  const self = { location: { origin }, addEventListener: (type: string, fn: Listener) => { listeners[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  type Redirect = { status: number; location: string };
  const FakeResponse = { redirect: (to: string, status: number): Redirect => ({ status, location: new URL(to, origin).href }) };
  vm.runInNewContext(swSource, {
    self, URL, Promise, Set, Response: FakeResponse,
    caches: { open: async () => ({ addAll: async () => {} }), keys: async () => [], delete: async () => true, match: async () => undefined },
    fetch: async (r: { url: string } | string) => { fetched.push(typeof r === 'string' ? r : r.url); return { status: 200 }; },
    setTimeout: (fn: () => void, ms: number) => { const id = nextTimer++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
  });
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
    await tick();
  };
  /** A phone's share arriving as a POST navigation. `form` is what the page would have sent. */
  const share = (form: Record<string, string>, o: { path?: string; method?: string; mode?: string; host?: string; fail?: boolean } = {}) => {
    let answer: Promise<Redirect> | null = null;
    const waits: Promise<unknown>[] = [];
    const entries = new Map(Object.entries(form));
    let formRead: () => void = () => {};
    const gate = new Promise<void>((r) => { formRead = r; });
    const request = {
      url: `${o.host ?? origin}${o.path ?? '/idea'}`, method: o.method ?? 'POST', mode: o.mode ?? 'navigate',
      formData: async () => { await gate; if (o.fail) throw new TypeError('body already used'); return { get: (k: string) => entries.get(k) ?? null }; },
    };
    listeners.fetch({ request, respondWith: (p: Promise<Redirect>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
    let settled = false;
    Promise.all(waits).then(() => { settled = true; });
    return { answer: answer as Promise<Redirect> | null, waits, readForm: formRead, settled: () => settled };
  };
  /** The page asking for what was shared. */
  const ask = async (o: { source?: string; origin?: string; type?: string } = {}) => {
    const sent: Sent[] = [];
    const source = { url: o.source ?? `${origin}/idea?from=share`, postMessage: (m: Sent) => { sent.push(JSON.parse(JSON.stringify(m))); } }; // a message is copied across, as in a browser
    listeners.message({ data: { type: o.type ?? 'share-ready' }, source, origin: o.origin ?? origin, waitUntil: () => {} });
    await tick();
    return sent;
  };
  return { share, ask, advance, fetched, hasMessageListener: () => typeof listeners.message === 'function' };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

test('share worker: a POST to /idea is answered with a redirect that carries no words, and nothing is fetched', async () => {
  const sw = runWorker();
  const s = sw.share({ title: 'A title', text: 'secret words', url: 'https://example.com/secret' });
  const res = await s.answer!;
  assert.equal(res.status, 303);
  assert.equal(res.location, `${origin}/idea?from=share`);
  assert.ok(!res.location.includes('secret'));
  s.readForm();
  await tick();
  assert.deepEqual(sw.fetched, []);
  assert.ok(![...sw.fetched, res.location].some((u) => u.includes('secret')));
});

test('share worker: the page gets the words once; a second ask gets none', async () => {
  const sw = runWorker();
  const s = sw.share({ title: 'T', text: 'Some words', url: 'https://example.com/' });
  s.readForm();
  assert.deepEqual(await sw.ask(), [{ type: 'share', title: 'T', text: 'Some words', url: 'https://example.com/' }]);
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
  assert.equal(s.settled(), true, 'the worker is let go as soon as the words are handed over');
});

test('share worker: a page that asks before the words are read waits for them', async () => {
  const sw = runWorker();
  const s = sw.share({ text: 'late' });
  const asking = sw.ask();
  const sent = await asking;
  assert.deepEqual(sent, [], 'nothing is answered until the words are read');
  s.readForm();
  await tick();
  assert.deepEqual(sent, [{ type: 'share', title: '', text: 'late', url: '' }]);
});

test('share worker: with nothing shared the answer is none', async () => {
  const sw = runWorker();
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
  const blank = sw.share({ title: '', text: '', url: '' });
  blank.readForm();
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
});

test('share worker: only title, text and link are kept, and at most 20,000 characters together', async () => {
  const sw = runWorker();
  const s = sw.share({ title: 'T', url: 'https://example.com/', text: 'x'.repeat(30000), password: 'hunter2' });
  s.readForm();
  const [msg] = await sw.ask();
  assert.deepEqual(Object.keys(msg).sort(), ['text', 'title', 'type', 'url']);
  assert.equal(msg.title, 'T');
  assert.equal(msg.url, 'https://example.com/');
  assert.equal(msg.title!.length + msg.url!.length + msg.text!.length, 20000);
});

test('share worker: a newer share replaces an older one nobody picked up', async () => {
  const sw = runWorker();
  const a = sw.share({ text: 'first' }); a.readForm(); await tick();
  const b = sw.share({ text: 'second' }); b.readForm(); await tick();
  assert.deepEqual(await sw.ask(), [{ type: 'share', title: '', text: 'second', url: '' }]);
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
  assert.equal(a.settled() && b.settled(), true);
});

test('share worker: after 60 seconds the worker is let go and the words are forgotten', async () => {
  const sw = runWorker();
  const s = sw.share({ text: 'forgotten' });
  s.readForm();
  await tick();
  assert.equal(s.settled(), false);
  await sw.advance(59_000);
  assert.equal(s.settled(), false, 'still waiting just before the limit');
  await sw.advance(1_000);
  assert.equal(s.settled(), true);
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
});

test('share worker: a request that cannot be read leaves nothing behind and does not hold the worker', async () => {
  const sw = runWorker();
  const s = sw.share({ text: 'x' }, { fail: true });
  assert.equal((await s.answer!).status, 303);
  s.readForm();
  await tick();
  assert.equal(s.settled(), true);
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }]);
});

test('share worker: other POSTs, other places and every /api/ request are not intercepted', async () => {
  const sw = runWorker();
  const cases: [string, { path?: string; method?: string; mode?: string; host?: string }][] = [
    ['a POST that is not a page load', { mode: 'cors' }],
    ['a POST to another page', { path: '/ideas' }],
    ['a POST to /api/', { path: '/api/idea' }],
    ['a POST to /api/ page load', { path: '/api/projects', mode: 'navigate' }],
    ['another site', { host: 'https://elsewhere.test' }],
    ['a PUT', { method: 'PUT' }],
  ];
  for (const [what, o] of cases) {
    const s = sw.share({ text: 'secret' }, o);
    assert.equal(s.answer, null, `${what} was intercepted`);
    assert.equal(s.waits.length, 0, `${what} kept the worker alive`);
    s.readForm();
  }
  assert.deepEqual(await sw.ask(), [{ type: 'share', none: true }], 'nothing was kept');
});

test('share worker: only a same-origin page that sends share-ready is answered', async () => {
  const sw = runWorker();
  const s = sw.share({ text: 'mine' }); s.readForm(); await tick();
  assert.deepEqual(await sw.ask({ type: 'hello' }), []);
  assert.deepEqual(await sw.ask({ source: 'https://elsewhere.test/idea' }), []);
  assert.deepEqual(await sw.ask({ origin: 'https://elsewhere.test' }), []);
  assert.deepEqual(await sw.ask(), [{ type: 'share', title: '', text: 'mine', url: '' }]);
});

test('share worker: the worker still stores nothing, has one addAll, and leaves install, activate and /api/ alone', () => {
  assert.ok(!/\.put\s*\(/.test(swSource), 'sw.js must not call .put(');
  assert.ok(!/\.add\s*\(/.test(swSource), 'sw.js must not call .add(');
  assert.equal(swSource.match(/\.addAll\s*\(/g)?.length, 1);
  assert.ok(!/indexedDB|localStorage|sessionStorage/.test(swSource), 'the worker keeps the words in memory only');
  assert.match(swSource, /event\.waitUntil\(caches\.open\(CACHE\)\.then\(\(cache\) => cache\.addAll\(PRECACHE\)\)\.then\(\(\) => self\.skipWaiting\(\)\)\);/);
  assert.match(swSource, /self\.addEventListener\('activate', \(event\) => \{\n {2}event\.waitUntil\(\n {4}caches\.keys\(\)\n {6}\.then\(\(keys\) => Promise\.all\(keys\.filter\(\(k\) => k !== CACHE\)\.map\(\(k\) => caches\.delete\(k\)\)\)\)\n {6}\.then\(\(\) => self\.clients\.claim\(\)\),\n {2}\);\n\}\);/);
  assert.match(swSource, /const isApi = \(pathname\) => pathname === '\/api' \|\| pathname\.startsWith\('\/api\/'\);/);
  assert.match(swSource, /if \(url\.origin !== self\.location\.origin \|\| isApi\(url\.pathname\)\) return;/);
});
