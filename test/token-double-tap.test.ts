// The token form in Settings while a token is being made: a second tap or Enter sends nothing more, the button
// is off and says so, and after a failure it can be pressed again.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { connectCommand } from '../shared/connect.ts';
import type { Shell } from '../shared/connect.ts';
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


/** Settings, with the token request held until `release` is called (it answers with `outcome`). */
async function settings(t: TestContext) {
  visit(t, 'https://planner.example');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  (FakeNode.prototype as any).scrollIntoView = () => {}; // the message is brought into view; the test page has no layout
  t.after(() => { delete (FakeNode.prototype as any).scrollIntoView; });
  let outcome: 'ok' | 'fail' = 'ok';
  let release: () => void = () => {};
  let held: Promise<void> = Promise.resolve();
  const hold = () => { held = new Promise<void>((done) => { release = done; }); };
  const screen = await draw(t, createElement(SettingsPage), async ({ method, path }) => {
    if (path === '/api/tokens') {
      if (method !== 'POST') return [];
      await held;
      return outcome === 'fail' ? new Response(JSON.stringify({ error: 'Try again soon.' }), { status: 500 }) : { id: 't1', token: 'kpt_secret', scope: 'drafts' };
    }
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const { props, find, pass } = screen;
  const form = () => { let n = find((x) => x.nodeName === 'SELECT' && x.options.some((o: any) => props(o).value === 'full'), 'the power level list'); while (n && n.nodeName !== 'FORM') n = n.parentNode; assert.ok(n, 'the level list is in a form'); return n; };
  const button = () => form().all().find((n: any) => n.nodeName === 'BUTTON' && /Creat/.test(n.textContent));
  return {
    posts: () => screen.sent.filter((r) => r.method === 'POST' && r.path === '/api/tokens').length,
    label: () => button().textContent as string,
    disabled: () => !!props(button()).disabled,
    text: () => screen.text((n) => n.nodeType === 1),
    alerts: () => screen.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string).join(' '),
    hold,
    /** Lets the held request answer. */
    async answer(how: 'ok' | 'fail') { outcome = how; release(); await pass(100); },
    /** Submits the form, as the button or Enter in the name box does; a disabled button sends nothing. */
    async submit(how: 'button' | 'enter') {
      if (how === 'button' && props(button()).disabled) return;
      await act(async () => props(form()).onSubmit({ preventDefault() {} }));
      await pass(10);
    },
  };
}

test('two submits while the token is being made send one request', async (t) => {
  const card = await settings(t);
  card.hold();
  await card.submit('button');
  await card.submit('button');
  await card.submit('enter');
  assert.equal(card.posts(), 1);
  await card.answer('ok');
  assert.equal(card.posts(), 1);
});

test('the button is off and says what is happening while the request runs', async (t) => {
  const card = await settings(t);
  assert.equal(card.label(), 'Create token');
  assert.equal(card.disabled(), false);
  card.hold();
  await card.submit('button');
  assert.equal(card.disabled(), true);
  assert.equal(card.label(), 'Creating token…');
  await card.answer('ok');
  assert.equal(card.label(), 'Create token');
  assert.equal(card.disabled(), false);
});

test('after a failure the message is shown and the button can be pressed again', async (t) => {
  const card = await settings(t);
  card.hold();
  await card.submit('button');
  await card.answer('fail');
  assert.match(card.alerts(), /Try again soon\./);
  assert.equal(card.disabled(), false);
  assert.equal(card.label(), 'Create token');
  card.hold();
  await card.submit('button');
  assert.equal(card.posts(), 2);
  assert.equal(card.disabled(), true);
  await card.answer('ok');
  assert.equal(card.posts(), 2);
});
