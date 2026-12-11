// The Claude Code command is shown once. Until it is marked saved, leaving Settings, closing the tab, logging out
// or making another token asks first. Settings is drawn with the app's own leave question, in a router.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Fragment, act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { unsaved } from '../web/src/unsaved.ts';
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
page.querySelectorAll = () => [];
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: unknown) { return n === this || this.all().includes(n as FakeNode); } });
const onTab = new Map<string, Set<(e: unknown) => void>>();
Object.assign(globalThis, {
  document: page,
  window: {
    document: page, HTMLIFrameElement: class {}, isSecureContext: true,
    addEventListener(type: string, f: (e: unknown) => void) { if (!onTab.has(type)) onTab.set(type, new Set()); onTab.get(type)!.add(f); },
    removeEventListener(type: string, f: (e: unknown) => void) { onTab.get(type)?.delete(f); },
  },
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

/** Closing or reloading the tab: whether the browser is told to ask. */
function tabWarns(): boolean {
  let warned = false;
  for (const f of onTab.get('beforeunload') ?? []) f({ preventDefault() { warned = true; } });
  return warned;
}

async function settings(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const { LeaveGuard } = await import('../web/src/leave-guard.tsx' as string);
  const planner = { tokens: [] as { id: string; last_used: string | null }[], made: 0, refuse: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://planner').pathname;
    const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === '/api/tokens' && init.method === 'POST') {
      if (planner.refuse) return answer({ error: 'Try again soon.' }, 500);
      const id = `t${++planner.made}`;
      planner.tokens.push({ id, last_used: null });
      return answer({ id, token: `kpt_secret${planner.made}` });
    }
    if (path.startsWith('/api/tokens/')) { planner.tokens = planner.tokens.filter((x) => !path.endsWith(`/${x.id}`)); return answer({ ok: true }); }
    if (path === '/api/tokens') return answer(planner.tokens.map((x) => ({ ...x, name: `Laptop ${x.id}`, scope: 'drafts', created_at: '2026-01-01T00:00:00.000Z' })));
    if (path === '/api/auth/status') return answer({ passwordSet: true, loggedIn: true, minPassword: 12 });
    if (path === '/api/ai/status') return answer({ enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] });
    if (path === '/api/experimental') return answer({ team_page: false });
    return answer([]);
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const router = createMemoryRouter([
    { path: '/settings', element: createElement(Fragment, null, createElement(SettingsPage), createElement(LeaveGuard)) },
    { path: '/', element: createElement(Fragment, null, 'Your projects', createElement(LeaveGuard)) },
  ], { initialEntries: ['/settings'] });
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; unsaved.pending()?.stay(); });
  const pass = (ms = 0) => act(async () => { t.mock.timers.tick(ms); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await pass();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const press = async (button: any) => { await act(async () => props(button).onClick({})); await pass(100); };
  const button = (within: any, label: string) => {
    const found = within.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === label);
    assert.ok(found, `no ${label} button: ${within.textContent}`);
    return found;
  };
  const dialog = () => all().find((n) => n.attributes.role === 'dialog');
  return {
    planner, pass, router,
    text: () => box.textContent as string,
    /** The question on screen, or '' for none. */
    question: () => (dialog()?.textContent ?? '') as string,
    answer: (label: string) => press(button(dialog(), label)),
    press: (label: string) => press(button(box, label)),
    /** The command on screen, or '' for none. */
    command: () => (all().find((n) => n.nodeName === 'PRE')?.textContent ?? '') as string,
    /** Presses Create token, `times` times before anything is answered. */
    async createToken(times = 1) {
      const level = all().find((n) => n.nodeName === 'SELECT' && n.options.some((o: any) => props(o).value === 'full'));
      let form = level; while (form.nodeName !== 'FORM') form = form.parentNode;
      await act(async () => { for (let i = 0; i < times; i++) props(form).onSubmit({ preventDefault() {} }); });
      await pass(100);
    },
    async goHome() { await act(async () => { void router.navigate('/'); }); await pass(); },
  };
}

/** Asked by everything that goes through the app's own question: logging out is one of them. */
const logOut = async (screen: Awaited<ReturnType<typeof settings>>) => {
  let left = false;
  await act(async () => unsaved.leave({ by: 'leaving the app' }, () => { left = true; }));
  await screen.pass();
  return () => left;
};

const CANNOT = /The Claude Code command for your new token cannot be shown again\./;

test('before a token is made, nothing is asked', async (t) => {
  const screen = await settings(t);
  assert.equal(tabWarns(), false);
  await screen.goHome();
  assert.equal(screen.question(), '');
  assert.equal(screen.router.state.location.pathname, '/');
});

test('leaving Settings asks first, and staying keeps the command', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  const command = screen.command();
  assert.match(command, /kpt_secret1/);
  await screen.goHome();
  assert.match(screen.question(), CANNOT);
  assert.equal(screen.router.state.location.pathname, '/settings');
  await screen.answer('Keep the command');
  assert.equal(screen.question(), '');
  assert.equal(screen.command(), command);
  await screen.goHome();
  await screen.answer('Continue and lose it');
  assert.equal(screen.router.state.location.pathname, '/');
});

test('closing the tab and logging out ask too', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  assert.equal(tabWarns(), true);
  assert.equal(unsaved.typed(), false, 'the login screen must not say that typed text is waiting');
  const left = await logOut(screen);
  assert.match(screen.question(), CANNOT);
  await screen.answer('Keep the command');
  assert.equal(left(), false);
  assert.match(screen.command(), /kpt_secret1/);
});

test('Create token again sends nothing until the question is confirmed', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  await screen.createToken();
  assert.match(screen.question(), CANNOT);
  assert.equal(screen.planner.made, 1);
  await screen.answer('Keep the command');
  assert.equal(screen.planner.made, 1);
  assert.match(screen.command(), /kpt_secret1/);
  await screen.createToken();
  await screen.answer('Continue and lose it');
  assert.equal(screen.planner.made, 2);
  assert.match(screen.command(), /kpt_secret2/);
  assert.equal(tabWarns(), true, 'the new command is guarded as well');
});

test('a refused second Create keeps the first command, still guarded', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  screen.planner.refuse = true;
  await screen.createToken();
  await screen.answer('Continue and lose it');
  assert.match(screen.text(), /Try again soon\./);
  assert.match(screen.command(), /kpt_secret1/);
  assert.equal(tabWarns(), true);
});

test('pressing Create token twice before the command appears makes one token', async (t) => {
  const screen = await settings(t);
  await screen.createToken(2);
  assert.equal(screen.planner.made, 1);
});

/** Nothing is asked by any way out, and another token is made at once. */
async function asksNothing(screen: Awaited<ReturnType<typeof settings>>) {
  assert.equal(tabWarns(), false);
  const left = await logOut(screen);
  assert.equal(left(), true);
  await screen.createToken();
  assert.equal(screen.question(), '');
  assert.equal(screen.planner.made, 2);
}

test('after "I have saved it" nothing is asked', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  await screen.press('I have saved it');
  assert.equal(screen.command(), '');
  await asksNothing(screen);
});

test('once the box says Connected nothing is asked', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  screen.planner.tokens[0].last_used = '2026-01-02T00:00:00.000Z';
  await screen.pass(3000);
  assert.match(screen.text(), /Connected\./);
  await asksNothing(screen);
});

test('once the token is revoked nothing is asked', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  await screen.press('Revoke');
  await screen.answer('Revoke');
  assert.equal(screen.command(), '');
  await asksNothing(screen);
});

test('a token revoked somewhere else is said so, and nothing is asked', async (t) => {
  const screen = await settings(t);
  await screen.createToken();
  screen.planner.tokens = [];
  await screen.pass(3000);
  assert.match(screen.text(), /This token has been revoked/);
  await screen.goHome();
  assert.equal(screen.question(), '');
  assert.equal(screen.router.state.location.pathname, '/');
});
