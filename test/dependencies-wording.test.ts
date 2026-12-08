// The Dependencies page has one name, and never tells the owner they confirmed what a token confirmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const planningFile: string = '../web/src/planning.tsx';
const { Dependencies } = await import(planningFile);

const LABEL = 'Made by Claude. Check it.';

test('Dependencies: the heading, and an Impact check that marks what a token confirmed', async (t) => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(path, { method: 'POST', headers: { ...from, ...headers }, body: JSON.stringify(body) });
  const cookie = (await post('/api/auth/login', { password: 'correct horse battery' })).headers.get('set-cookie')!.split(';')[0];
  const { token } = await (await post('/api/tokens', { name: 'bot', scope: 'admin' }, { cookie })).json() as { token: string };
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const [login, search, checkout] = ['Login', 'Search', 'Checkout'].map((name) => store.create({ kind: 'feature', project_id: project.id, data: { name } }));
  const link = (to_id: string) => ({ project_id: project.id, from_id: login.id, to_id, type: 'depends_on', confirmed: true });
  assert.equal((await post('/api/links', link(search.id), { cookie })).status, 201);
  assert.equal((await post('/api/links', { ...link(checkout.id), source: 'user' }, { authorization: `Bearer ${token}` })).status, 201);

  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project } }) }, createElement(Route, { path: '*', element: createElement(Dependencies) })))),
  (url) => {
    const [path, query] = url.split('?');
    if (path.endsWith('/links')) return store.linksWithAuthor(project.id);
    if (path === '/api/entities') return store.list(Object.fromEntries(new URLSearchParams(query)));
    return { enabled: false };
  });
  const select: any = box.all().find((n) => n.attributes['aria-label'] === 'Feature to check');
  const props = select[Object.keys(select).find((k) => k.startsWith('__reactProps'))!];
  await act(async () => props.onChange({ target: { value: login.id } }));

  assert.equal(box.all().find((n) => n.nodeName === 'H1')?.textContent, 'Dependencies and impact');
  assert.doesNotMatch(box.textContent, /by you/i);
  const known = box.all().find((n) => n.textContent === 'Known (confirmed)')!.parentNode!;
  const [, ...listed] = known.childNodes.map((n) => n.textContent);
  assert.equal(listed.length, 2);
  assert.ok(!listed.find((l) => l.startsWith('"Login" needs "Search"'))!.includes(LABEL), listed.join(' | '));
  assert.ok(listed.find((l) => l.startsWith('"Login" needs "Checkout"'))!.includes(LABEL), listed.join(' | '));
});
