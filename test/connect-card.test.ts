// The Claude Code access card in Settings: a strong token needs the trust tick first, and "Connected" is only
// said once Claude Code has really used this token.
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

// (1) The token form, as it appears on the Settings page.

async function settings(t: TestContext) {
  visit(t, 'https://planner.example');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const screen = await draw(t, createElement(SettingsPage), ({ method, path }) => {
    if (path === '/api/tokens') return method === 'POST' ? { id: 't1', token: 'kpt_secret', scope: 'drafts' } : [];
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const { all, props, find, pass } = screen;
  const levels = () => find((n) => n.nodeName === 'SELECT' && n.options.some((o: any) => props(o).value === 'full'), 'the power level list');
  const form = () => { let n = levels(); while (n && n.nodeName !== 'FORM') n = n.parentNode; assert.ok(n, 'the power level list is not in a form'); return n; };
  const inForm = (what: (n: any) => boolean, name: string): any => { const n = form().all().find(what); assert.ok(n, `not in the token form: ${name}`); return n; };
  const nameBox = () => inForm((n) => n.nodeName === 'INPUT' && (props(n).type ?? 'text') === 'text', 'the name box');
  const button = () => inForm((n) => n.nodeName === 'BUTTON' && /Create/.test(n.textContent), 'the Create button');
  const ticks = () => all().filter((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox' && /trust/i.test(n.parentNode.textContent));
  const trust = () => { assert.equal(ticks().length, 1, 'one trust tick box'); return ticks()[0]; };
  return {
    ticks,
    disabled: () => !!props(button()).disabled,
    ticked: () => !!props(trust()).checked,
    created: () => screen.sent.filter((r) => r.method === 'POST' && r.path === '/api/tokens').map((r) => r.body),
    choose: (scope: string) => act(async () => props(levels()).onChange({ target: { value: scope } })),
    name: (value: string) => act(async () => props(nameBox()).onChange({ target: { value } })),
    tick: (checked = true) => act(async () => props(trust()).onChange({ target: { checked } })),
    /** Presses Create token (or Enter in the form) as a browser does: a disabled button sends nothing. */
    async press() {
      assert.ok(!['button', 'reset'].includes(props(button()).type), 'Create is the button that sends the form');
      if (!props(button()).disabled) await act(async () => props(form()).onSubmit({ preventDefault() {} }));
      await pass(100);
    },
  };
}

for (const scope of ['admin', 'full']) {
  test(`${scope} token: cannot be created before the trust box is ticked`, async (t) => {
    const card = await settings(t);
    await card.name('Laptop');
    await card.choose(scope);
    assert.equal(card.ticked(), false);
    assert.equal(card.disabled(), true);
    await card.press();
    assert.deepEqual(card.created(), []);
    await card.tick();
    assert.equal(card.disabled(), false);
    await card.tick(false);
    assert.equal(card.disabled(), true);
    await card.press();
    assert.deepEqual(card.created(), []);
    await card.tick();
    await card.press();
    assert.deepEqual(card.created(), [{ name: 'Laptop', scope }]);
    // The level goes back to drafts, so the next strong token needs choosing again, and its own tick.
    assert.equal(card.ticks().length, 0);
    await card.choose(scope);
    assert.equal(card.ticked(), false);
    assert.equal(card.disabled(), true);
  });
}

test('changing the power level clears the trust tick', async (t) => {
  const card = await settings(t);
  for (const [from, to, back] of [['admin', 'full', 'admin'], ['full', 'admin', 'full'], ['admin', 'drafts', 'admin'], ['full', 'manager', 'full']]) {
    await card.choose(from);
    await card.tick();
    assert.equal(card.disabled(), false);
    await card.choose(to);
    await card.choose(back);
    assert.equal(card.ticked(), false, `${from}, then ${to}, then ${back}`);
    assert.equal(card.disabled(), true, `${from}, then ${to}, then ${back}`);
  }
  await card.press();
  assert.deepEqual(card.created(), []);
});

for (const scope of ['drafts', 'manager']) {
  test(`a ${scope} token needs no tick, and is sent with the chosen name and power`, async (t) => {
    const card = await settings(t);
    await card.choose('full');
    await card.choose(scope);
    await card.name('Work computer');
    assert.equal(card.ticks().length, 0);
    assert.equal(card.disabled(), false);
    await card.press();
    assert.deepEqual(card.created(), [{ name: 'Work computer', scope }]);
  });
}

test('a token without a name cannot be created, whatever its power', async (t) => {
  const card = await settings(t);
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    await card.choose(scope);
    if (scope === 'admin' || scope === 'full') await card.tick();
    for (const empty of ['', '   ']) {
      await card.name(empty);
      assert.equal(card.disabled(), true, `${scope}, name "${empty}"`);
      await card.press();
    }
    await card.name('Laptop');
    assert.equal(card.disabled(), false, scope);
  }
  assert.deepEqual(card.created(), []);
});

// (2) The card shown with a new token: the command to paste, and whether Claude Code has connected.

const TOKEN = 'kpt_' + 'Ab1-_'.repeat(9);
const info = (id: string, last_used: string | null) => ({ id, name: id, scope: 'drafts', created_at: '2026-01-01T00:00:00.000Z', last_used });
const USED = '2026-01-02T00:00:00.000Z';

async function connect(t: TestContext, address = 'https://planner.example') {
  visit(t, address);
  const { ConnectClaude } = await import('../web/src/connect-claude.tsx' as string);
  const planner = {
    mine: null as string | null,
    broken: false,
    hold: null as Promise<void> | null,
    connected: 0,
  };
  const screen = await draw(t, createElement(ConnectClaude, { tokenId: 'mine', token: TOKEN, onConnected: () => { planner.connected++; }, onDone() {} }), async ({ method, path }) => {
    assert.equal(`${method} ${path}`, 'GET /api/tokens');
    await planner.hold;
    if (planner.broken) return new Response(JSON.stringify({ error: 'Try again soon.' }), { status: 500 });
    // Another token has been used all along: that says nothing about this one.
    return [info('other', USED), info('mine', planner.mine)];
  });
  const { pass, props, find, text, sent } = screen;
  return {
    ...screen, planner,
    checks: () => sent.length,
    /** What the card says about the connection. The command itself also holds the word "Connected". */
    state: () => text((n) => n.attributes.role === 'status'),
    alerts: () => text((n) => n.attributes.role === 'alert'),
    command: () => find((n) => n.nodeName === 'PRE', 'the command').textContent as string,
    pick: (label: string) => act(async () => props(find((n) => n.nodeName === 'INPUT' && props(n).type === 'radio' && n.parentNode.textContent.includes(label), label)).onChange({ target: { checked: true } })),
    /** Time for several more checks. */
    async later(times = 1) { for (let i = 0; i < times; i++) await pass(3000); },
  };
}

test('it waits until this token has been used, even when another token has', async (t) => {
  const card = await connect(t);
  assert.match(card.state(), /Waiting/);
  assert.doesNotMatch(card.state(), /Connected/);
  await card.later(5);
  assert.ok(card.checks() >= 2, 'it keeps asking');
  assert.match(card.state(), /Waiting/);
  assert.doesNotMatch(card.state(), /Connected/);
  assert.equal(card.planner.connected, 0);
});

test('once this token has been used it shows Connected, says so once and stops asking', async (t) => {
  const card = await connect(t);
  await card.later(2);
  card.planner.mine = USED;
  await card.later();
  assert.match(card.state(), /Connected/);
  assert.doesNotMatch(card.state(), /Waiting/);
  assert.equal(card.planner.connected, 1);
  const asked = card.checks();
  await card.later(5);
  assert.equal(card.checks(), asked);
  assert.equal(card.planner.connected, 1);
});

test('a failed check says so, and the message goes away after a good check', async (t) => {
  const card = await connect(t);
  card.planner.broken = true;
  await card.later();
  assert.match(card.alerts(), /Could not check the connection\./);
  assert.match(card.state(), /Waiting/);
  assert.equal(card.planner.connected, 0);
  card.planner.broken = false;
  const asked = card.checks();
  await card.later();
  assert.ok(card.checks() > asked, 'it asks again after a failure');
  assert.equal(card.alerts(), '');
  assert.match(card.state(), /Waiting/);
});

test('closing the card stops the checks', async (t) => {
  const card = await connect(t);
  await card.later();
  const asked = card.checks();
  assert.ok(asked > 0);
  await card.unmount();
  await card.later(5);
  assert.equal(card.checks(), asked);
});

test('a check still unanswered when the card closes changes nothing and is the last one', async (t) => {
  const card = await connect(t);
  let release!: () => void;
  card.planner.hold = new Promise<void>((done) => { release = done; });
  card.planner.mine = USED;
  await card.later();
  assert.equal(card.checks(), 1);
  await card.unmount();
  release();
  await card.later(5);
  assert.equal(card.checks(), 1);
  assert.equal(card.planner.connected, 0);
});

test('the command holds the token and follows the chosen kind of computer', async (t) => {
  const card = await connect(t);
  const shown = async (label: string, shell: Shell) => {
    await card.pick(label);
    assert.equal(card.command(), connectCommand(shell, 'https://planner.example', TOKEN));
    assert.ok(card.command().includes(TOKEN));
    return card.command();
  };
  const windows = await shown('Windows', 'powershell');
  const posix = await shown('macOS or Linux', 'posix');
  assert.notEqual(windows, posix);
  assert.equal(await shown('Windows', 'powershell'), windows);
});

for (const [address, warns] of [['http://planner.example', true], ['http://192.168.1.20:3000', true], ['https://planner.example', false], ['http://localhost:3000', false]] as const) {
  test(`${address} ${warns ? 'warns' : 'does not warn'} that the token travels unencrypted`, async (t) => {
    const card = await connect(t, address);
    assert.equal(card.all().some((n) => n.nodeName === 'P' && /plain http/.test(n.textContent)), warns);
  });
}
