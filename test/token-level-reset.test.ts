// Once an Admin or Full token is made, the level goes back to drafts and the red warning goes, so only the
// new command is left. A token that could not be made keeps the level and the tick.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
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
Object.assign(FakeNode.prototype, { scrollIntoView() {}, focus() {} });
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

/** The Settings page with timers held still and a faked planner that can refuse to make a token. */
async function settings(t: TestContext) {
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const planner = { refuse: false };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://planner').pathname;
    const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (path === '/api/tokens' && init.method === 'POST') {
      if (planner.refuse) return answer({ error: 'Try again soon.' }, 500);
      return answer({ id: 't1', token: 'kpt_secret', scope: JSON.parse(String(init.body)).scope });
    }
    if (path === '/api/auth/status') return answer({ passwordSet: true, loggedIn: true, minPassword: 12 });
    if (path === '/api/ai/status') return answer({ enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] });
    if (path === '/api/experimental') return answer({ team_page: false });
    return answer([]);
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const pass = () => act(async () => { t.mock.timers.tick(100); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(createElement(SettingsPage)));
  await pass();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const find = (what: (n: any) => boolean, name: string): any => { const n = all().find(what); assert.ok(n, `not on screen: ${name}`); return n; };
  const levels = () => find((n) => n.nodeName === 'SELECT' && n.options.some((o: any) => props(o).value === 'full'), 'the power level list');
  const form = () => { let n = levels(); while (n && n.nodeName !== 'FORM') n = n.parentNode; return n; };
  const ticks = () => all().filter((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox' && /I understand and I trust/.test(n.parentNode.textContent));
  return {
    planner, ticks,
    ticked: () => !!props(ticks()[0]).checked,
    level: () => props(levels()).value as string,
    warnings: () => all().filter((n) => n.attributes.role === 'note' && /token (is|can)/.test(n.textContent)).length,
    command: () => all().filter((n) => n.nodeName === 'PRE').length,
    commandBox: () => find((n) => n.attributes.id === 'connect-token-for', 'the new command box').textContent as string,
    choose: (scope: string) => act(async () => props(levels()).onChange({ target: { value: scope } })),
    tick: () => act(async () => props(ticks()[0]).onChange({ target: { checked: true } })),
    async press() { await act(async () => props(form()).onSubmit({ preventDefault() {} })); await pass(); },
  };
}

for (const [scope, label] of [['admin', 'Admin: almost everything you can do'], ['full', 'Full: everything, including password and tokens']]) {
  test(`after the ${scope} token is made, only the new command shows`, async (t) => {
    const card = await settings(t);
    await card.choose(scope);
    await card.tick();
    await card.press();
    assert.equal(card.command(), 1);
    assert.equal(card.level(), 'drafts');
    assert.equal(card.warnings(), 0);
    assert.equal(card.ticks().length, 0);
    assert.ok(card.commandBox().includes(label), 'the box still names the level of the token just made');
  });

  test(`when the ${scope} token cannot be made, the form keeps the level and the tick`, async (t) => {
    const card = await settings(t);
    card.planner.refuse = true;
    await card.choose(scope);
    await card.tick();
    await card.press();
    assert.equal(card.command(), 0);
    assert.equal(card.level(), scope);
    assert.equal(card.warnings(), 1);
    assert.equal(card.ticks().length, 1);
    assert.equal(card.ticked(), true);
  });
}

test('a manager token keeps its level after it is made', async (t) => {
  const card = await settings(t);
  await card.choose('manager');
  await card.press();
  assert.equal(card.command(), 1);
  assert.equal(card.level(), 'manager');
});
