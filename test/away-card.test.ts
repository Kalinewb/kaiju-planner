// The "While you were away" card on the Overview: what it draws, what it keeps on this device, and when it stays away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { AwaySummary } from '../web/src/away.ts';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/away-card.tsx';
const { AwayView, AwayCard, seenTime, keepSeenTime, introShown, keepIntroShown } = await import(file);

const INTRO = 'From now on, this shows what Claude Code changed since you last looked.';
const CUT = /There were more changes than fit here\./;
const NOTHING: AwaySummary = { projects: [], trashedProjects: 0, outside: { named: [], others: 0 }, newestAt: '', anything: false };
const LONG = `Garden${'x'.repeat(200)}`;
const FULL: AwaySummary = {
  projects: [{ pid: 'p1', name: LONG, phrases: ['finished 3 tasks'], waiting: 2 }, { pid: 'p2', name: 'Shed', phrases: ['reported 1 issue'], waiting: 0 }],
  trashedProjects: 2, outside: { named: ['changed the password'], others: 0 }, newestAt: '2026-01-02T00:00:00.000Z', anything: true,
};

const view = (summary: AwaySummary, cut = false, intro = false): string =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AwayView, { summary, cut, intro, onGotIt() {} })));

test('away card: a heading, one list line each, and a link where there is somewhere to go', () => {
  const html = view(FULL);
  assert.match(html, /<h2[^>]*>While you were away<\/h2>/);
  assert.equal(html.match(/<ul\b/g)?.length, 1);
  assert.equal(html.match(/<li\b/g)?.length, 4);
  assert.match(html, new RegExp(`<a[^>]*href="/p/p1/history"[^>]*>${LONG}: Claude Code finished 3 tasks\\.</a>`));
  assert.match(html, /<a[^>]*href="\/p\/p2\/history"[^>]*>Shed: Claude Code reported 1 issue\.<\/a>/);
  assert.match(html, /<a[^>]*href="\/trash"[^>]*>Claude Code moved 2 projects to the trash\.<\/a>/);
  assert.match(html, /<li[^>]*>Claude Code also changed the password\.<\/li>/);
  assert.doesNotMatch(html, /Recent activity|truncate|line-clamp/);
  for (const a of html.match(/<a [^>]*>/g)!) assert.match(a, /min-h-11/);
});

test('away card: "See what waits for you" only on a project with something waiting', () => {
  const html = view(FULL);
  assert.equal(html.match(/>See what waits for you<\/a>/g)?.length, 1);
  assert.match(html, /<a[^>]*href="\/p\/p1\/needs"[^>]*>See what waits for you<\/a>/);
  assert.doesNotMatch(html, /\/p\/p2\/needs/);
});

test('away card: one "Got it" button, never inside a link', () => {
  const html = view(FULL);
  assert.equal(html.match(/<button\b/g)?.length, 1);
  assert.match(html, /<button[^>]*min-h-11[^>]*>Got it<\/button>/);
  assert.doesNotMatch(html, /<a\b(?:(?!<\/a>).)*<button/);
});

test('away card: says when there were more changes than fit, and only then', () => {
  assert.match(view(FULL, true), CUT);
  assert.doesNotMatch(view(FULL), CUT);
});

test('away card: draws nothing when nothing is new, and the first time says what it is for', () => {
  assert.equal(view(NOTHING), '');
  assert.equal(view(NOTHING, true), '');
  const first = view(NOTHING, false, true);
  assert.ok(first.includes(INTRO));
  assert.doesNotMatch(first, /<ul|<a /);
  assert.match(first, />Got it<\/button>/);
  assert.ok(!view(FULL).includes(INTRO));
});

/** Puts a storage in the browser's place for one test. */
function storage(t: TestContext, value: object) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete (globalThis as any).localStorage; });
}
function working(t: TestContext, kept: Record<string, string> = {}) {
  storage(t, { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; } });
  return kept;
}
const refusing = (t: TestContext) => storage(t, { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('full'); } });

test('away card: keeps what you have seen on this device', (t) => {
  const kept = working(t);
  assert.equal(seenTime(), null);
  assert.equal(introShown(), false);
  keepSeenTime('');
  assert.deepEqual(kept, {});
  keepSeenTime('2026-01-02T00:00:00.000Z');
  keepIntroShown();
  assert.deepEqual(kept, { 'kaiju-away-seen': '2026-01-02T00:00:00.000Z', 'kaiju-away-intro': '1' });
  assert.equal(seenTime(), '2026-01-02T00:00:00.000Z');
  assert.equal(introShown(), true);
});

test('away card: a browser that refuses to keep anything raises no error', (t) => {
  refusing(t);
  assert.equal(seenTime(), null);
  assert.equal(introShown(), false);
  keepSeenTime('2026-01-02T00:00:00.000Z');
  keepIntroShown();
});

/** A real, logged-in planner with one project, and a token that has written to it since `seen`. */
async function planner(on: boolean) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string> = { cookie }) => {
    const res = await app.request(path, { method, headers: { ...from, ...headers }, body: JSON.stringify(body) });
    assert.ok(res.ok, `${method} ${path}: ${res.status}`);
    return res.json() as Promise<any>;
  };
  const project = await send('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } });
  if (on) await send('POST', '/api/experimental', { away_summary: true });
  const seen = '2020-01-01T00:00:00.000Z';
  db.prepare('UPDATE history SET at = ?').run(seen);
  const { token } = await send('POST', '/api/tokens', { name: 'loop', scope: 'drafts' });
  await send('POST', '/api/entities', { kind: 'feature', project_id: project.id, data: { name: 'Seed beds' } }, { authorization: `Bearer ${token}` });
  return { app, from, cookie, project, seen };
}

const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 50)));

/** Draws the card against that planner. `broken` names an address that answers with an error instead. */
async function card(t: TestContext, p: Awaited<ReturnType<typeof planner>>, broken?: string) {
  const asked: string[] = [];
  await draw(t, createElement('div'), () => []); // only for the page it sets up; the card gets its own box below
  const box: FakeNode = (globalThis.document as any).createElement('div');
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push(String(url));
    if (broken && String(url).startsWith(broken)) return new Response('<html>Sign in to the Wi-Fi</html>', { status: 500 });
    return p.app.request(String(url), { ...init, headers: { ...p.from, cookie: p.cookie } });
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(box as unknown as Element);
  const close = async () => act(async () => root.unmount());
  t.after(close);
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(AwayCard, { projects: [{ id: p.project.id, name: 'Garden', waiting: 0 }] }))));
  await settle();
  const gotIt = async () => {
    const button: any = box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Got it');
    assert.ok(button, box.textContent);
    const props = button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => props.onClick({ preventDefault() {}, stopPropagation() {} }));
  };
  return { asked, text: () => box.textContent, gotIt, close };
}

test('away card: with the setting off it draws nothing and never asks for the history', async (t) => {
  const p = await planner(false);
  const kept = working(t, { 'kaiju-away-seen': p.seen });
  const c = await card(t, p);
  assert.equal(c.text(), '');
  assert.deepEqual(c.asked, ['/api/experimental']);
  assert.deepEqual(kept, { 'kaiju-away-seen': p.seen });
});

test('away card: with the setting on it names what a token wrote, until "Got it"', async (t) => {
  const p = await planner(true);
  const kept = working(t, { 'kaiju-away-seen': p.seen });
  const c = await card(t, p);
  assert.match(c.text(), /While you were away/);
  assert.match(c.text(), /Garden: Claude Code added 1 feature\./);
  assert.ok(c.asked.includes('/api/history?offset=0&changes=0'), c.asked.join());
  assert.equal(kept['kaiju-away-seen'], p.seen, 'only "Got it" moves what you have seen');
  await c.gotIt();
  assert.equal(c.text(), '');
  assert.ok(kept['kaiju-away-seen'] > p.seen);
  await c.close();
  assert.equal((await card(t, p)).text(), '', 'nothing new on the next visit');
});

test('away card: the first time it says what it is for, once, and counts nothing', async (t) => {
  const p = await planner(true);
  const kept = working(t);
  const first = await card(t, p);
  assert.ok(first.text().includes(INTRO), first.text());
  assert.doesNotMatch(first.text(), /added 1 feature/);
  assert.ok(kept['kaiju-away-seen'] > p.seen);
  assert.equal(kept['kaiju-away-intro'], '1');
  await first.close();
  assert.equal((await card(t, p)).text(), '');
});

test('away card: "Got it" still hides the card when the browser refuses to keep anything', async (t) => {
  const p = await planner(true);
  refusing(t);
  const c = await card(t, p);
  assert.ok(c.text().includes(INTRO), c.text());
  await c.gotIt();
  assert.equal(c.text(), '');
});

for (const broken of ['/api/experimental', '/api/history']) {
  test(`away card: draws nothing, and keeps nothing, when ${broken} fails`, async (t) => {
    const p = await planner(true);
    const kept = working(t, { 'kaiju-away-seen': p.seen });
    const c = await card(t, p, broken);
    assert.ok(c.asked.some((u) => u.startsWith(broken)));
    assert.equal(c.text(), '');
    assert.deepEqual(kept, { 'kaiju-away-seen': p.seen });
  });
}

const source = (name: string) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

test('away card: the Overview loads it on its own, only with projects, above the numbers', () => {
  const overview = source('overview.tsx');
  assert.ok(overview.includes("lazyPage(() => import('./away-card.tsx'), 'AwayCard', null)"), 'lazy, with no "Loading…" line');
  assert.doesNotMatch(overview, /import \{[^}]*\} from '\.\/away(-card)?\.ts/);
  const at = overview.indexOf('<AwayCard ');
  assert.ok(overview.indexOf('ov.data.length === 0) return') < at, 'not on the empty Overview');
  assert.ok(overview.indexOf('<PageHeader title="Overview" help=') < at && at < overview.indexOf('<OverviewBody '), 'under the title, above the numbers');
});

test('away card: it reads the setting itself, and the frame of the app reads it as before', () => {
  const own = source('away-card.tsx');
  assert.match(own, /await api\.experimental\(\)/);
  assert.doesNotMatch(own, /expState|useOutletContext/);
  assert.ok(source('App.tsx').includes('const experimental = useAsync(() => api.experimental(), [pid, loc.pathname]);'));
});
