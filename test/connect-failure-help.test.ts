// When making a token or checking the connection fails, the message says what failed, what the planner
// keeps doing on its own, and what to try next: never the planner's raw words alone.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, isSecureContext: true, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

/** Puts the page at this address, as the browser's `location` would. */
function visit(t: TestContext, address: string) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const { origin, protocol, hostname } = new URL(address);
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin, protocol, hostname } });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'location', before); else delete (globalThis as { location?: unknown }).location; });
}

interface Sent { method: string; path: string; body: unknown }
type Answer = (request: Sent) => unknown;

/** Draws a screen with timers held still and a faked planner, and gives ways to use it. */
async function draw(t: TestContext, screen: ReactElement, answer: Answer) {
  const { createRoot } = await import('react-dom/client');
  const sent: Sent[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const request = { method: init.method!, path: new URL(url, 'http://planner').pathname, body: init.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(request);
    const value = await answer(request);
    return value instanceof Response ? value : new Response(JSON.stringify(value));
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the connection check and list reloads wait on timers
  const box = page.createElement('div');
  const root = createRoot(box);
  let on = true;
  const unmount = async () => { if (on) { on = false; await act(async () => root.unmount()); } };
  t.after(async () => { await unmount(); globalThis.fetch = realFetch; });
  /** Lets this much time pass, then lets the planner's answers arrive. */
  const pass = (ms = 0) => act(async () => { t.mock.timers.tick(ms); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(screen));
  await pass();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  const text = (what: (n: any) => boolean) => all().filter(what).map((n) => n.textContent as string).join(' ');
  return { sent, pass, unmount, all, props, find, text };
}


const TOKEN = 'kpt_' + 'Ab1-_'.repeat(9);
const mineInfo = (last_used: string | null) => ({ id: 'mine', name: 'mine', scope: 'drafts', created_at: '2026-01-01T00:00:00.000Z', last_used });

/** The card shown with a new token, whose check of the connection fails with `failure` until `planner.failure` is cleared. */
async function card(t: TestContext, failure: (() => Response | Promise<Response>) | null) {
  visit(t, 'https://planner.example');
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const planner = { failure };
  const screen = await draw(t, createElement(ConnectClaude, { tokenId: 'mine', token: TOKEN, name: 'mine', scope: 'drafts', onConnected() {}, onSaved() {}, onDone() {} }), async () => {
    if (planner.failure) return planner.failure();
    return [mineInfo(null)];
  });
  await screen.pass(3000);
  return { ...screen, planner, alerts: () => screen.text((n) => n.attributes.role === 'alert') };
}

test('a failed check says it keeps checking and what to do, after the planner\'s own words', async (t) => {
  const c = await card(t, () => new Response(JSON.stringify({ error: 'Try again soon.' }), { status: 500 }));
  const said = c.alerts();
  assert.match(said, /^Could not check the connection\. Try again soon\. /);
  assert.match(said, /keeps checking on its own/);
  assert.match(said, /this computer can reach https:\/\/planner\.example/);
  assert.match(said, /start Claude Code again/);
  assert.match(said, /make a new token/);
});

test('a check that cannot reach the planner at all gives the same next steps, with no raw exception', async (t) => {
  const c = await card(t, () => { throw new TypeError('fetch failed: ECONNREFUSED 10.0.0.5:3000'); });
  const said = c.alerts();
  assert.match(said, /^Could not check the connection\. /);
  assert.match(said, /keeps checking on its own/);
  assert.match(said, /start Claude Code again/);
  assert.doesNotMatch(said, /ECONNREFUSED|TypeError|fetch failed/);
});

test('the failed-check message goes away after a good check, and the check keeps going while it fails', async (t) => {
  const c = await card(t, () => new Response(JSON.stringify({ error: 'Try again soon.' }), { status: 500 }));
  const asked = c.sent.length;
  await c.pass(3000);
  assert.ok(c.sent.length > asked, 'it asks again by itself');
  assert.match(c.alerts(), /Could not check the connection/);
  c.planner.failure = null;
  await c.pass(3000);
  assert.equal(c.alerts(), '');
});

async function settings(t: TestContext, failure: () => Response) {
  visit(t, 'https://planner.example');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  (FakeNode.prototype as any).scrollIntoView = () => {};
  t.after(() => { delete (FakeNode.prototype as any).scrollIntoView; });
  const screen = await draw(t, createElement(SettingsPage), ({ method, path }) => {
    if (path === '/api/tokens') return method === 'POST' ? failure() : [];
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const { props, find, pass } = screen;
  let form = find((x) => x.nodeName === 'SELECT' && x.options.some((o: any) => props(o).value === 'full'), 'the power level list');
  while (form && form.nodeName !== 'FORM') form = form.parentNode;
  await act(async () => props(form).onSubmit({ preventDefault() {} }));
  await pass(100);
  return { alerts: () => screen.text((n) => n.attributes.role === 'alert'), sent: screen.sent };
}

test('a failed token creation says what failed and what to try, after the planner\'s own words', async (t) => {
  const s = await settings(t, () => new Response(JSON.stringify({ error: 'Try again soon.' }), { status: 500 }));
  const said = s.alerts();
  assert.match(said, /^Could not create the token, so nothing was made\. Try again soon\. /);
  assert.match(said, /Press “Create token” to try again/);
  assert.match(said, /this computer can reach your planner/);
  assert.notEqual(said.trim(), 'Try again soon.');
});

test('a token that cannot be created because the planner cannot be reached shows the planner\'s plain words and the next step', async (t) => {
  const s = await settings(t, () => { throw new TypeError('fetch failed: ECONNREFUSED'); });
  const said = s.alerts();
  assert.match(said, /^Could not create the token, so nothing was made\. /);
  assert.match(said, /Check your connection, then try again\./);
  assert.match(said, /Press “Create token” to try again/);
  assert.doesNotMatch(said, /ECONNREFUSED|TypeError|fetch failed/);
});

test('a planner answer with no words of its own still gives the next step, and never "undefined"', async (t) => {
  const s = await settings(t, () => new Response('<html>Bad gateway</html>', { status: 502 }));
  const said = s.alerts();
  assert.match(said, /^Could not create the token, so nothing was made\. /);
  assert.match(said, /Press “Create token” to try again/);
  assert.doesNotMatch(said, /undefined|<html>/);
});
