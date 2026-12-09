// Settings says Loading or what went wrong in its assistant and token sections, and an import runs once.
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
import { importDone } from '../web/src/import-message.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { SettingsPage } = await import('../web/src/pages-misc.tsx');

class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  contains(n: Node_) { return n === this || this.all().includes(n); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };

async function settings(t: T, fail: string[] = []) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  const sent: string[] = []; const imports: Array<() => void> = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (fail.some((w) => u.includes(w))) throw new Error('Network down');
    if (u.includes('/api/import')) { sent.push(u); return new Promise<Response>((res) => imports.push(() => res(new Response(JSON.stringify({ imported: 1, projects: ['P'], safetyCopy: null }), { status: 200, headers: { 'content-type': 'application/json' } })))); }
    return app.request(u, { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const { createRoot } = await import('react-dom/client');
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const box = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) { const n = box.all().find(what); if (n) return n; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  return { box, find, props, sent, imports };
}

const alertWith = (re: RegExp) => (n: any) => n.attributes.role === 'alert' && re.test(n.textContent);

test('assistant settings that failed to load say so and offer Try again', async (t) => {
  const p = await settings(t, ['/ai/status']);
  const a = await p.find(alertWith(/Could not load the assistant settings/));
  assert.ok(a.all().some((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Try again'));
});

test('a failed token list shows an alert with Try again, not "No tokens yet."', async (t) => {
  const p = await settings(t, ['/api/tokens']);
  const a = await p.find(alertWith(/Could not load your access tokens/));
  assert.ok(a.all().some((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Try again'));
  assert.doesNotMatch(p.box.textContent, /No tokens yet/);
  // The form to make a token is still there.
  await p.find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Create token');
});

test('a second Import press while the first import is pending sends one request', async (t) => {
  const p = await settings(t);
  const input = await p.find((n: any) => n.nodeName === 'INPUT' && n.attributes.accept?.includes('json'));
  const file = { text: async () => JSON.stringify({ projects: [] }) };
  const pick = () => act(async () => { p.props(input).onChange({ target: { files: [file], value: 'x' } }); });
  await pick(); await pick();
  assert.equal(p.sent.length, 1);
  const btn = await p.find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Importing…');
  assert.equal(p.props(btn).disabled, true);
  await act(async () => { p.imports[0](); });
  await p.find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Import a file…');
  await pick();
  assert.equal(p.sent.length, 2);
});

test('Settings shows what the import did, and why it failed', async (t) => {
  const p = await settings(t);
  const input = await p.find((n: any) => n.nodeName === 'INPUT' && n.attributes.accept?.includes('json'));
  const pick = (text: string) => act(async () => { p.props(input).onChange({ target: { files: [{ text: async () => text }], value: 'x' } }); });
  const status = (words: string) => (n: any) => n.attributes.role === 'status' && n.textContent === words;
  await pick(JSON.stringify({ projects: [] }));
  await act(async () => { p.imports[0](); });
  await p.find(status(importDone({ imported: 1, projects: ['P'] })));
  await p.find((n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Import a file…');
  await pick('hello');
  await p.find(status("Could not import the file. It is not a Kaiju export. Choose a file made with 'Export everything', then try again."));
  assert.equal(p.sent.length, 1);
});
