// Settings → Experimental: each switch saves its own setting, and says so when it cannot.
// Switches are found by name, so adding another one does not disturb these tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { SettingsPage } = await import('../web/src/pages-misc.tsx');

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const SWITCHES = [['AI team page', 'team_page'], ['Chat', 'chat'], ['Read first', 'read_first'], ['Four places', 'four_places']] as const;

type T = { after(f: () => unknown): void };
/** What happens to a save: it works, it never reaches the server, or the server saves it and the answer is lost. */
type Saving = 'works' | 'request lost' | 'answer lost';

async function settings(t: T) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const call = (u: string, init?: RequestInit) => app.request(u, { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  const net: { saving: Saving } = { saving: 'works' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const save = u.endsWith('/api/experimental') && init?.method === 'POST';
    if (save && net.saving === 'request lost') throw new Error('Network down');
    const res = await call(u, init);
    if (save && net.saving === 'answer lost') throw new Error('Network down');
    return res;
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box: any = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const find = async (what: (n: any) => unknown): Promise<any> => {
    for (let i = 0; i < 500; i++) { const n = box.all().find(what); if (n) return n; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const named = (name: string) => (n: any) => n.nodeName === 'INPUT' && n.attributes.role === 'switch'
    && n.parentNode.all().some((c: any) => c.nodeName === 'STRONG' && c.textContent === `${name}.`);
  /** Waits until the named switch can be pressed and shows `on`. */
  const shows = (name: string, on: boolean) => find((n) => named(name)(n) && !props(n).disabled && props(n).checked === on);
  const press = async (name: string, on: boolean) => {
    const input = await shows(name, !on);
    await act(async () => { props(input).onChange({ target: { checked: on } }); });
  };
  const says = (words: string) => find((n) => n.attributes.role === 'status' && n.textContent === words);
  const alerts = () => find((n) => n.attributes.role === 'alert' && n.textContent.startsWith('Could not save the change.'));
  const saved = async () => (await call('/api/experimental')).json() as Promise<Record<string, boolean>>;
  return { net, shows, press, says, alerts, saved };
}

for (const [name, key] of SWITCHES) {
  test(`settings screen: the ${name} switch turns only its own setting on and off`, async (t) => {
    const p = await settings(t);
    await p.shows(name, false);
    const before = await p.saved();
    assert.equal(before[key], false);

    await p.press(name, true);
    await p.says(`${name} switched on.`);
    await p.shows(name, true);
    assert.deepEqual(await p.saved(), { ...before, [key]: true });

    await p.press(name, false);
    await p.says(`${name} switched off.`);
    await p.shows(name, false);
    assert.deepEqual(await p.saved(), before);
  });
}

test('settings screen: a switch that cannot be saved says so and stays as saved', async (t) => {
  const p = await settings(t);
  for (const [name, key] of SWITCHES) {
    // Nothing reaches the server: the switch stays off, then (once really on) stays on.
    for (const on of [true, false]) {
      p.net.saving = 'request lost';
      await p.press(name, on);
      await p.alerts();
      await p.shows(name, !on);
      assert.equal((await p.saved())[key], !on);
      p.net.saving = 'works';
      await p.press(name, on);
      await p.says(`${name} switched ${on ? 'on' : 'off'}.`);
      await p.shows(name, on);
    }
    // The server saves it but its answer is lost: the switch shows what was saved.
    p.net.saving = 'answer lost';
    await p.press(name, true);
    await p.alerts();
    await p.shows(name, true);
    assert.equal((await p.saved())[key], true);
    p.net.saving = 'works';
  }
});

test('settings screen: the Pages from code switch turns only its own setting on and off', async (t) => {
  const p = await settings(t);
  await p.shows('Pages from code', false);
  const before = await p.saved();
  for (const on of [true, false]) {
    await p.press('Pages from code', on);
    await p.says(`Pages from code switched ${on ? 'on' : 'off'}.`);
    await p.shows('Pages from code', on);
    assert.deepEqual(await p.saved(), { ...before, pages_from_code: on });
  }
});
