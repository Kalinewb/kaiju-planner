// Deleting a whole project from Project definition keeps the Undo on screen: the app moves to the project list without
// reloading the page. The real screen is drawn inside the real project gate and talks to a real server in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter, useParams } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what these screens also ask of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
// Any way of loading the page afresh is written down: it would throw the Undo message away.
const reloads: string[] = [];
const location = {
  get href() { return 'http://localhost/'; }, set href(to: string) { reloads.push(`href ${to}`); },
  assign(to: string) { reloads.push(`assign ${to}`); }, replace(to: string) { reloads.push(`replace ${to}`); }, reload() { reloads.push('reload'); },
};
Object.assign(globalThis, { location, document: doc, window: { document: doc, location, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Definition } = await load('../web/src/pages-projects.tsx');
const { ProjectGate } = await load('../web/src/App.tsx');
const { ToastHost, dismiss } = await load('../web/src/toast.tsx');
const { LeaveGuard } = await load('../web/src/leave-guard.tsx');
const { useAsync } = await load('../web/src/ui.tsx');
const { api } = await load('../web/src/api.ts');

for (const typed of ['', 'Ask about the shed first.']) {
  test(`deleting a project keeps Undo on screen${typed ? ', with a comment typed but not added' : ''}`, async (t) => {
    const db = openDb(':memory:');
    const store = new Store(db);
    const auth = new Auth(db); auth.setPassword('correct horse battery');
    const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
    const from = { 'x-forwarded-for': '192.168.1.5' };
    const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const sent: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      sent.push(`${init?.method ?? 'GET'} ${url}`);
      return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
    };
    t.after(() => { globalThis.fetch = realFetch; });
    const project = store.create({ kind: 'project', data: { name: 'Garden' } });

    // Reads the project again after every change, as the app's frame does, and keeps the messages outside the pages.
    function Frame() {
      const { pid } = useParams();
      const read = useAsync(() => (pid ? api.get(pid) : Promise.resolve(null)), [pid]);
      return createElement('div', null, createElement(ToastHost),
        createElement(Outlet, { context: { project: read.data?.entity, reload: read.reload, error: read.error, errorStatus: read.errorStatus, expState: 'failed' } }),
        createElement(LeaveGuard));
    }
    const router = createMemoryRouter([{ element: createElement(Frame), children: [
      { path: '/p/:pid', element: createElement(ProjectGate), children: [{ path: 'definition', element: createElement(Definition) }] },
      { path: '/projects', element: createElement('h1', null, 'The project list') },
    ] }], { initialEntries: [`/p/${project.id}/definition`] });

    const { createRoot } = await import('react-dom/client');
    const box = doc.createElement('div');
    const root = createRoot(box);
    t.after(async () => { await act(async () => { for (let i = 1; i < 20; i++) dismiss(i); }); await act(async () => root.unmount()); router.dispose(); });
    await act(async () => root.render(createElement(RouterProvider, { router })));
    // A change makes every list read again a moment later, so wait that out before looking.
    const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 120)); });
    await settle();
    const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
    const text = () => box.textContent as string;
    const dialog = () => box.all().find((n: any) => n.attributes.role === 'dialog');
    const press = async (name: string, within = box) => {
      const button = within.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
      assert.ok(button, `no button "${name}" on screen: ${text()}`);
      await act(async () => { await props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
      await settle();
    };

    if (typed) {
      const comment = box.all().find((n: any) => n.nodeName === 'TEXTAREA' && /comment/i.test(`${props(n).placeholder} ${props(n)['aria-label']}`));
      assert.ok(comment, 'no comment box');
      await act(async () => { props(comment).onChange({ target: { value: typed } }); });
    }
    await press('Delete');
    assert.match(dialog().textContent, /Delete "Garden"\?/);
    await press('Delete', dialog());

    assert.equal(router.state.location.pathname, '/projects');
    assert.deepEqual(reloads, []);
    assert.equal(dialog(), undefined, text());
    assert.ok(text().includes('The project list'), text());
    assert.ok(!text().includes('not here any more'), text());
    assert.ok(text().includes('Deleted "Garden"'), text());
    assert.equal(store.list({ kind: 'project' }).length, 0);
    const [trashed] = store.trash(project.id);

    await press('Undo');
    assert.ok(sent.includes(`POST /api/trash/${trashed.id}/restore`), sent.join('\n'));
    assert.deepEqual(store.list({ kind: 'project' }).map((p) => p.id), [project.id]);
    assert.ok(text().includes('Restored "Garden".'), text());
  });
}
