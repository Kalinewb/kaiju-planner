// "I have saved it" hides the command and its token, and the connection check stays until Claude Code connects.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';
import { unsaved } from '../web/src/unsaved.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, isSecureContext: true, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

const realTimeout = globalThis.setTimeout;

/** The Settings page on a real planner, logged in, with a new token's box open. */
async function newToken(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const headers = { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } });
  // The check runs every few seconds; the test moves that clock itself.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; db.close(); });
  await act(async () => root.render(createElement(SettingsPage)));

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const pass = (ms = 0) => act(async () => { t.mock.timers.tick(ms); await new Promise((r) => realTimeout(r, 10)); });
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await pass(3000); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const levels = await until('the token form', () => all().find((n) => n.nodeName === 'SELECT' && props(n)['aria-label'] === 'What this token may do'));
  let form = levels; while (form.nodeName !== 'FORM') form = form.parentNode;
  await act(async () => props(form).onSubmit({ preventDefault() {} }));
  const pre = await until('the command', () => all().find((n) => n.nodeName === 'PRE'));
  const token = /kpt_[A-Za-z0-9_-]+/.exec(pre.textContent)![0];

  const button = (label: string) => all().find((n) => n.nodeName === 'BUTTON' && n.textContent === label);
  const fresh = () => all().find((n) => n.attributes['aria-labelledby'] === 'connect-new-token');
  return {
    token, pass, until, button,
    text: () => box.textContent as string,
    /** What the new token's box says about the connection, or '' when there is no box. */
    status: () => (fresh()?.all().filter((n: any) => n.attributes.role === 'status').at(-1)?.textContent ?? '') as string, // the last one: the copy button has its own
    command: () => all().find((n) => n.nodeName === 'PRE'),
    /** Whether the token is anywhere in what is drawn: text, or a property or attribute of an element. */
    shows: () => box.textContent.includes(token) || all().some((n) => JSON.stringify([n.attributes, n.value]).includes(token)),
    press: async (label: string) => { assert.ok(button(label), `no ${label} button: ${box.textContent}`); await act(async () => props(button(label)).onClick({})); await pass(); },
    /** What Claude Code does when the saved command has run. */
    async connect() {
      const res = await app.request('/api/entities', { headers: { ...from, authorization: `Bearer ${token}` } });
      assert.equal(res.status, 200);
    },
    revoke: async () => {
      const [made] = await (await app.request('/api/tokens', { headers })).json() as { id: string }[];
      await app.request(`/api/tokens/${made.id}`, { method: 'DELETE', headers });
    },
  };
}

test('"I have saved it" before connecting hides the command and token and keeps the check until Done', async (t) => {
  const screen = await newToken(t);
  assert.equal(screen.shows(), true);
  await screen.press('I have saved it');

  assert.equal(screen.command(), undefined);
  assert.equal(screen.shows(), false, 'the token is nowhere on screen');
  assert.doesNotMatch(screen.text(), /kpt_|Copy command|Copy this now/);
  assert.match(screen.text(), /The command for your token “Claude Code” is now hidden\./);
  assert.match(screen.status(), /Waiting for Claude Code to connect…/);
  assert.match(screen.status(), /Still waiting after a minute\?/);
  assert.equal(screen.button('Done'), undefined);
  assert.equal(unsaved.mustAsk({ by: 'leaving the app' }), false, 'a saved command is not asked about');

  await screen.connect();
  await screen.until('Connected', () => /Connected\./.test(screen.status()));
  assert.equal(screen.shows(), false);
  await screen.press('Done');
  assert.equal(screen.status(), '');
  assert.doesNotMatch(screen.text(), /is now hidden/);
});

test('a token revoked while waiting is said so, without pointing at a hidden command', async (t) => {
  const screen = await newToken(t);
  await screen.press('I have saved it');
  await screen.revoke();
  await screen.until('the revoked message', () => /revoked/.test(screen.status()));
  assert.match(screen.status(), /so the command you saved no longer works/);
  await screen.press('Done');
  assert.equal(screen.status(), '');
});

test('Done after Connected closes the box at once', async (t) => {
  const screen = await newToken(t);
  await screen.connect();
  await screen.until('Connected', () => /Connected\./.test(screen.status()));
  await screen.press('Done');
  assert.equal(screen.command(), undefined);
  assert.equal(screen.status(), '');
});
