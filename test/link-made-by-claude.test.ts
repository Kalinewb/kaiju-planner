// The Dependencies page marks the confirmed relationships a token made, and only those. (The page stub is the one in roadmap-buttons.test.ts.)
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store, attribution } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// Just enough of a page for React to draw a screen into and for its buttons to be pressed.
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
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} focus() {}
  scrollIntoView() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const planningFile: string = '../web/src/planning.tsx';
const { Dependencies } = await import(planningFile);


const PW = 'correct horse battery';
const LABEL = 'Made by Claude. Check it.';

/** The planner with a password, plus calls as the owner and as a token of any power level. */
async function server() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); return { status: r.status, json: text ? JSON.parse(text) : null, text };
  };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: PW }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const as = async (scope: string) => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` });
  };
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const feature = (name: string) => store.create({ kind: 'feature', project_id: project.id, data: { name } });
  const [a, b, c, d, e] = ['Login', 'Search', 'Checkout', 'Profile', 'Reports'].map(feature);
  const body = (from: typeof a, to: typeof a, extra: object = {}) => ({ project_id: project.id, from_id: from.id, to_id: to.id, type: 'depends_on', ...extra });
  const made = (id: string) => store.linksWithAuthor(project.id).find((l) => l.id === id)!.made_by_claude === true;
  return { store, owner, as, project, a, b, c, d, e, body, made };
}

test('a confirmed relationship a token saved is marked, for every token that can confirm one', async () => {
  const s = await server();
  for (const [i, scope] of (['admin', 'full'] as const).entries()) {
    const claude = await s.as(scope);
    const r = await claude('POST', '/api/links', s.body(s.a, [s.b, s.c][i], { source: 'user', confirmed: true }));
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.confirmed, true, scope);
    assert.equal(s.made(r.json.id), true, scope);
  }
});

test('a relationship the owner confirmed is not marked, whatever route the owner used', async () => {
  const s = await server();
  const direct = (await s.owner('POST', '/api/links', s.body(s.a, s.b))).json;            // saved confirmed by the owner
  const possible = (await s.owner('POST', '/api/links', s.body(s.a, s.c, { confirmed: false }))).json;
  assert.equal((await s.owner('POST', `/api/links/${possible.id}/confirm`)).status, 200);
  const asked = (await s.owner('POST', '/api/links', s.body(s.a, s.d, { source: 'ai' }))).json; // Claude's suggestion, saved by the owner's click
  assert.equal((await s.owner('POST', `/api/links/${asked.id}/confirm`)).status, 200);
  const links = (await s.owner('GET', `/api/projects/${s.project.id}/links`)).json;
  assert.equal(links.length, 3);
  for (const l of links) { assert.equal(l.confirmed, true); assert.ok(!l.made_by_claude, l.id); }
  assert.ok(links.some((l: any) => l.id === direct.id));
});

test('a possible relationship a token saved stays unmarked after the owner confirms it', async () => {
  const s = await server();
  const claude = await s.as('admin');
  // An older connector (or a token that leaves out the source) saves it as 'user' but not confirmed.
  const older = (await claude('POST', '/api/links', s.body(s.a, s.b, { source: 'user', confirmed: false }))).json;
  const suggested = (await claude('POST', '/api/links', s.body(s.a, s.c, { source: 'ai' }))).json;
  for (const l of [older, suggested]) { assert.equal(l.confirmed, false); assert.equal(s.made(l.id), false, 'while it is possible'); }
  for (const l of [older, suggested]) assert.equal((await s.owner('POST', `/api/links/${l.id}/confirm`)).status, 200);
  for (const l of [older, suggested]) assert.equal(s.made(l.id), false, 'after the owner confirmed it');
  // The same goes when the token itself confirms its own suggestion later.
  const own = (await claude('POST', '/api/links', s.body(s.a, s.d, { source: 'ai' }))).json;
  assert.equal((await claude('POST', `/api/links/${own.id}/confirm`)).status, 200);
  assert.equal(s.made(own.id), false);
});

test('an old relationship with no author is not marked, and neither is one with no history at all', async () => {
  const s = await server();
  // Written before every change was recorded with its token: the history line has no token.
  const old = s.store.addLink({ project_id: s.project.id, from_id: s.a.id, to_id: s.b.id, type: 'depends_on', confirmed: true });
  s.store.db.prepare("UPDATE history SET via = NULL WHERE entity_id = ?").run(old.id);
  // Written before relationships had a history line at all.
  const bare = s.store.addLink({ project_id: s.project.id, from_id: s.a.id, to_id: s.c.id, type: 'related', confirmed: true });
  s.store.db.prepare("DELETE FROM history WHERE entity_id = ?").run(bare.id);
  // A first line in some other wording is not guessed at either.
  const odd = s.store.addLink({ project_id: s.project.id, from_id: s.a.id, to_id: s.d.id, type: 'related', confirmed: true });
  s.store.db.prepare("UPDATE history SET summary = 'Made a link', via = 'bot (admin token)' WHERE entity_id = ?").run(odd.id);
  for (const l of [old, bare, odd]) assert.equal(s.made(l.id), false, l.id);
  assert.equal(s.store.linksWithAuthor(s.project.id).length, 3);
});

test('only the first history line decides: a later line cannot mark or unmark a relationship', async () => {
  const s = await server();
  const claude = await s.as('admin');
  const theirs = (await claude('POST', '/api/links', s.body(s.a, s.b, { source: 'user', confirmed: true }))).json;
  const mine = (await s.owner('POST', '/api/links', s.body(s.a, s.c))).json;
  // Removing and restoring each adds history lines; the author stays what the first line says.
  for (const l of [theirs, mine]) {
    const trash = (await s.owner('DELETE', `/api/links/${l.id}`, { reason: 'checking' })).json;
    assert.equal((await s.owner('POST', `/api/trash/${trash.trash_id}/restore`)).status, 200);
  }
  assert.equal(s.made(theirs.id), true);
  assert.equal(s.made(mine.id), false);
});

test('the answers stay compatible: the same fields as before, one more, and an export that is unchanged', async () => {
  const s = await server();
  const claude = await s.as('admin');
  await claude('POST', '/api/links', s.body(s.a, s.b, { source: 'user', confirmed: true }));
  const [link] = (await s.owner('GET', `/api/projects/${s.project.id}/links`)).json;
  for (const key of ['id', 'project_id', 'from_id', 'to_id', 'type', 'confirmed', 'source', 'note', 'created_at']) assert.ok(key in link, key);
  assert.equal(link.made_by_claude, true);
  const exported = (await s.owner('GET', `/api/export?project=${s.project.id}`)).json ?? s.store.export(s.project.id);
  assert.ok(exported.links.length >= 1);
  for (const l of exported.links) assert.ok(!('made_by_claude' in l), 'the export file does not carry the mark');
});

/** Draws the Dependencies page over a project's relationships. `reshape` can change what the page is told about them. */
async function draw(t: TestContext, s: Awaited<ReturnType<typeof server>>, reshape: (links: any[]) => any[] = (l) => l) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const [path, query] = url.split('?');
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (path.endsWith('/links')) return reply(reshape(s.store.linksWithAuthor(s.project.id)));
    if (path === '/api/entities') return reply(s.store.list(Object.fromEntries(new URLSearchParams(query))));
    return reply({ enabled: false });
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  t.mock.timers.reset(); t.mock.timers.enable({ apis: ['setTimeout'] });
  await act(async () => root.render(createElement(MemoryRouter, null,
    createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project: s.project } }) }, createElement(Route, { path: '*', element: createElement(Dependencies) }))))));
  await act(async () => { for (let i = 0; i < 5; i++) { t.mock.timers.tick(100); await new Promise((done) => setImmediate(done)); } });
  const rows = () => (box.all() as any[]).filter((n) => n.nodeName === 'LI').map((n) => n.textContent as string);
  return { rows, text: () => box.textContent as string };
}

const token = <T>(work: () => T) => attribution.run({ actor: 'Claude Code', via: 'bot (admin token)', logged: 0 }, work);

test('Dependencies: "Made by Claude. Check it." is on the confirmed relationship a token saved, and only there', async (t) => {
  const s = await server();
  token(() => s.store.addLink({ project_id: s.project.id, from_id: s.a.id, to_id: s.b.id, type: 'depends_on', confirmed: true }));      // Login needs Search
  s.store.addLink({ project_id: s.project.id, from_id: s.c.id, to_id: s.d.id, type: 'depends_on', confirmed: true });                      // yours: Checkout needs Profile
  token(() => s.store.addLink({ project_id: s.project.id, from_id: s.d.id, to_id: s.e.id, type: 'related', confirmed: false }));           // Claude's possible link
  const view = await draw(t, s);
  const rows = view.rows();
  assert.equal(rows.length, 3);
  const row = (name: string) => rows.find((r) => r.startsWith(`"${name}"`))!;
  assert.ok(row('Login').includes(LABEL), row('Login'));
  assert.ok(row('Login').includes('Confirmed'));
  assert.ok(!row('Checkout').includes(LABEL), row('Checkout'));
  assert.ok(row('Checkout').includes('Confirmed'));
  assert.ok(!row('Profile').includes(LABEL), row('Profile'));
  assert.equal(view.text().split(LABEL).length - 1, 1);
});

test('Dependencies: the label needs both "confirmed" and "made by Claude"', async (t) => {
  const s = await server();
  token(() => s.store.addLink({ project_id: s.project.id, from_id: s.a.id, to_id: s.b.id, type: 'depends_on', confirmed: true }));
  s.store.addLink({ project_id: s.project.id, from_id: s.c.id, to_id: s.d.id, type: 'depends_on', confirmed: true });
  // Told that a possible relationship was also made by Claude, the page still labels only confirmed ones.
  const view = await draw(t, s, (links) => [...links, { ...links[0], id: 'x', from_id: s.d.id, to_id: s.e.id, confirmed: false, made_by_claude: true }]);
  const rows = view.rows();
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((r) => r.includes(LABEL)).length, 1);
  assert.ok(rows.find((r) => r.includes(LABEL))!.startsWith('"Login"'));
  // And an answer from an older server, with no mark at all, shows no label.
  const old = await draw(t, s, (links) => links.map(({ made_by_claude, ...l }) => l));
  assert.ok(!old.text().includes(LABEL));
  assert.match(old.text(), /Confirmed/);
});
