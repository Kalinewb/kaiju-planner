// After Create token, the "Copy this now" box is brought into view and given the keyboard: on a phone it
// would otherwise start below the screen, under the long admin or full warning.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';
import { unsaved } from '../web/src/unsaved.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// What the screen was asked to do, in order.
let moves: { what: 'scroll' | 'focus'; node: any; options: unknown }[] = [];
Object.assign(FakeNode.prototype, {
  scrollIntoView(this: FakeNode, options: unknown) { moves.push({ what: 'scroll', node: this, options }); },
  focus(this: FakeNode, options: unknown) { moves.push({ what: 'focus', node: this, options }); },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, isSecureContext: true, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

/** The Settings page with timers held still and a faked planner. */
async function settings(t: TestContext) {
  moves = [];
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const planner = { made: 0, refuse: false, used: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://planner').pathname;
    const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === '/api/tokens' && init.method === 'POST') {
      if (planner.refuse) return answer({ error: 'Try again soon.' }, 500);
      planner.made++;
      return answer({ id: `t${planner.made}`, token: `kpt_secret${planner.made}` });
    }
    if (path === '/api/tokens') return answer(Array.from({ length: planner.made }, (_, i) => ({ id: `t${i + 1}`, name: `Laptop ${i + 1}`, scope: 'drafts', created_at: '2026-01-01T00:00:00.000Z', last_used: planner.used ? '2026-01-02T00:00:00.000Z' : null })));
    if (path === '/api/auth/status') return answer({ passwordSet: true, loggedIn: true, minPassword: 12 });
    if (path === '/api/ai/status') return answer({ enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] });
    if (path === '/api/experimental') return answer({ team_page: false });
    return answer([]);
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const pass = (ms = 0) => act(async () => { t.mock.timers.tick(ms); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(createElement(SettingsPage)));
  await pass();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  const levels = () => find((n) => n.nodeName === 'SELECT' && n.options.some((o: any) => props(o).value === 'full'), 'the power level list');
  const form = () => { let n = levels(); while (n.nodeName !== 'FORM') n = n.parentNode; return n; };
  return {
    planner, pass, props, all,
    /** The box that holds "Copy this now". */
    fresh: () => find((n) => n.nodeName === 'P' && /Copy this now/.test(n.textContent), 'the Copy this now box').parentNode,
    async create(scope = 'drafts') {
      await act(async () => props(levels()).onChange({ target: { value: scope } }));
      const trust = all().find((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox' && /trust/i.test(n.parentNode.textContent));
      if (trust) await act(async () => props(trust).onChange({ target: { checked: true } }));
      await act(async () => props(form()).onSubmit({ preventDefault() {} }));
      // While an earlier command is not marked saved, the planner asks before making another token.
      await act(async () => unsaved.pending()?.leave());
      await pass(100);
    },
  };
}

/** One scroll to the top of this box, then the keyboard to it without a second jump. */
function broughtIntoView(box: unknown) {
  assert.deepEqual(moves.map((m) => m.what), ['scroll', 'focus']);
  assert.ok(moves.every((m) => m.node === box), 'both are the new box');
  assert.deepEqual(moves[0].options, { block: 'start' });
  assert.deepEqual(moves[1].options, { preventScroll: true });
}

for (const scope of ['drafts', 'manager', 'admin', 'full']) {
  test(`a new ${scope} token's box is scrolled into view and given the keyboard`, async (t) => {
    const screen = await settings(t);
    assert.deepEqual(moves, [], 'opening Settings moves nothing');
    await screen.create(scope);
    broughtIntoView(screen.fresh());
  });
}

test('the box can take the keyboard and is named by its warning', async (t) => {
  const screen = await settings(t);
  await screen.create();
  const box = screen.fresh();
  assert.equal(screen.props(box).tabIndex, -1);
  assert.equal(screen.props(box).role, 'group');
  const name = screen.all().find((n) => n.nodeName === 'P' && screen.props(n).id === screen.props(box)['aria-labelledby']);
  assert.match(name.textContent, /Copy this now\. It is shown only once/);
});

test('a second token moves to its own box', async (t) => {
  const screen = await settings(t);
  await screen.create();
  const first = screen.fresh();
  moves = [];
  await screen.create();
  assert.notEqual(screen.fresh(), first);
  broughtIntoView(screen.fresh());
});

test('the connection check does not pull the page or the keyboard back', async (t) => {
  const screen = await settings(t);
  await screen.create();
  moves = [];
  await screen.pass(3000);
  screen.planner.used = true;
  await screen.pass(3000);
  await screen.pass(3000);
  assert.ok(screen.all().some((n) => /Connected\./.test(n.textContent)), 'the check ran');
  assert.deepEqual(moves, []);
});

test('a refused Create shows no box and moves only to the message', async (t) => {
  const screen = await settings(t);
  screen.planner.refuse = true;
  await screen.create();
  assert.equal(screen.all().some((n) => /Copy this now/.test(n.textContent)), false);
  assert.deepEqual(moves.map((m) => [m.what, screen.props(m.node).role]), [['scroll', 'alert']]);
});
