// The "Copy this now" box names the token its command belongs to and that token's level, so changing the level
// list afterwards cannot make it read as another level's command.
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

const LEVELS: Record<string, string> = {
  drafts: 'Read and add drafts only',
  manager: 'Also change statuses, comment and delete',
  admin: 'Admin: almost everything you can do',
  full: 'Full: everything, including password and tokens',
};

/** The Settings page on a real planner, logged in. */
async function settings(t: TestContext) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const headers = { ...from, cookie: login.headers.get('set-cookie')!.split(';')[0] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } });
  const { createRoot } = await import('react-dom/client');
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; db.close(); });
  await act(async () => root.render(createElement(SettingsPage)));

  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const all = (): any[] => box.all();
  const until = async (what: string, get: () => any): Promise<any> => {
    for (let i = 0; i < 200; i++) { const found = get(); if (found) return found; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`${what} not on screen: ${box.textContent}`);
  };
  const nameField = () => all().find((n) => n.nodeName === 'INPUT' && props(n)['aria-label'] === 'Token name');
  const levels = () => all().find((n) => n.nodeName === 'SELECT' && props(n)['aria-label'] === 'What this token may do');
  const byId = (id: string) => all().find((n) => n.nodeName === 'P' && props(n).id === id);
  await until('the token form', levels);

  const choose = (scope: string) => act(async () => props(levels()).onChange({ target: { value: scope } }));
  return {
    app, headers, props, choose, levels,
    /** The sentence that says whose command is shown. */
    says: () => byId('connect-token-for')?.textContent as string,
    /** The box that holds "Copy this now". */
    fresh: () => byId('connect-new-token').parentNode,
    async create(name: string, scope: string) {
      const before = byId('connect-token-for')?.parentNode;
      await act(async () => props(nameField()).onChange({ target: { value: name } }));
      await choose(scope);
      const trust = all().find((n) => n.nodeName === 'INPUT' && props(n).type === 'checkbox' && /trust/i.test(n.parentNode.textContent));
      if (trust) await act(async () => props(trust).onChange({ target: { checked: true } }));
      let form = levels(); while (form.nodeName !== 'FORM') form = form.parentNode;
      await act(async () => props(form).onSubmit({ preventDefault() {} }));
      // While an earlier command is not marked saved, the planner asks before making another token.
      await act(async () => unsaved.pending()?.leave());
      await until('the new box', () => { const now = byId('connect-token-for')?.parentNode; return now && now !== before; });
    },
  };
}

const sentence = (name: string, scope: string) => `This command is for your new token “${name}”, with the level “${LEVELS[scope]}”.`;

for (const scope of Object.keys(LEVELS)) {
  test(`a new ${scope} token's box names it and its level, whatever the list says afterwards`, async (t) => {
    const screen = await settings(t);
    await screen.create('Laptop', scope);
    assert.equal(screen.says(), sentence('Laptop', scope));
    assert.equal(screen.props(screen.fresh())['aria-describedby'], 'connect-token-for', 'a screen reader hears it with the box');
    for (const other of Object.keys(LEVELS)) {
      await screen.choose(other);
      assert.equal(screen.says(), sentence('Laptop', scope));
    }
  });
}

test('the level list uses the same words as the box', async (t) => {
  const screen = await settings(t);
  assert.deepEqual(Object.fromEntries(screen.levels().options.map((o: any) => [screen.props(o).value, o.textContent])), LEVELS);
});

test('the box shows the name as the planner kept it', async (t) => {
  const screen = await settings(t);
  await screen.create(`  ${'Workshop computer '.repeat(6)}  `, 'drafts');
  const [kept] = await (await screen.app.request('/api/tokens', { headers: screen.headers })).json() as { name: string }[];
  assert.equal(screen.says(), sentence(kept.name, 'drafts'));
});

test('a second token replaces the name and level with its own', async (t) => {
  const screen = await settings(t);
  await screen.create('Laptop', 'drafts');
  await screen.create('Desktop', 'full');
  assert.equal(screen.says(), sentence('Desktop', 'full'));
});
