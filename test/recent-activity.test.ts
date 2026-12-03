// Recent activity on the Overview and the Dashboard shows what changed for you, not every record Claude created.
// The Change history page and the summary the server sends stay complete and unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { HistoryItem } from '../web/src/api.ts';
import { NO_ACTIVITY, ownerActivity } from '../web/src/history-view.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const projectsFile: string = '../web/src/pages-projects.tsx';
const { Overview, ProjectDashboard } = await import(projectsFile);

const item = (action: string, actor: string, via: string | null = null): HistoryItem =>
  ({ id: `${action}-${actor}-${via}`, project_id: 'p', entity_id: 'e', kind: 'feature', action, summary: `${action} by ${actor}`, actor, via, at: '2026-01-01T00:00:00.000Z' });

test('recent activity: a record Claude or a token only created is left out, everything else stays', () => {
  const dropped = [item('created', 'Claude Code'), item('created', 'Claude Code (import)'), item('created', 'Claude (suggestion)'), item('created', 'Ann', 'loop (drafts token)')];
  const kept = [
    item('created', 'You'), item('created', 'Claude (suggestion you accepted)'),
    ...['completed', 'status', 'approved', 'deleted', 'edited', 'restored', 'commented', 'link', 'token'].map((a) => item(a, 'Claude Code', 'loop (manager token)')),
    ...['completed', 'status', 'approved', 'deleted', 'edited'].map((a) => item(a, 'You')),
  ];
  assert.deepEqual(ownerActivity([...dropped, ...kept]), kept);
  assert.deepEqual(ownerActivity([]), []);
});

/** A planner with one change of yours, older than `claude` records Claude created after it. */
function planner(claude: number, mine = true) {
  const db = openDb(':memory:');
  const store = new Store(db);
  const project = store.create({ kind: 'project', data: { name: 'Garden' }, actor: 'Claude Code' });
  if (mine) store.create({ kind: 'feature', project_id: project.id, data: { name: 'Seed beds' } });
  // Yours is older than every one of Claude's, even when the clock does not move between them.
  db.prepare("UPDATE history SET at = '2020-01-01T00:00:00.000Z' WHERE actor = 'You'").run();
  for (let i = 0; i < claude; i++) store.create({ kind: 'feature', project_id: project.id, data: { name: `Idea ${i}` }, actor: 'Claude Code' });
  return { db, store, project };
}

/** Answers the screen's requests from the store, and notes which history pages it asked for. */
function answerer(store: Store, asked: string[]) {
  return (url: string) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    const offset = searchParams.has('offset') ? Number(searchParams.get('offset')) : undefined;
    if (pathname.endsWith('/history')) { asked.push(`${pathname}?${searchParams}`); return store.history(pathname.split('/')[3] ?? null, 200, offset); }
    if (pathname.endsWith('/summary')) return store.summary(pathname.split('/')[3]);
    if (pathname === '/api/overview') return store.list({ kind: 'project' }).map((p) => ({ project: p, summary: store.summary(p.id) }));
    if (pathname === '/api/entities') return store.list({ project_id: searchParams.get('project')!, kind: searchParams.get('kind')! });
    return [];
  };
}

/** Waits until the Recent activity list has finished loading. */
async function settle(text: () => string) {
  for (let i = 0; i < 400 && (!text() || text().includes('Loading')); i++) await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
}

async function dashboard(t: TestContext, store: Store, project: ReturnType<Store['create']>, asked: string[]) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project, reload() {} } }) }, createElement(Route, { path: '*', element: createElement(ProjectDashboard) })))),
  answerer(store, asked));
  const card = () => box.all().find((n: any) => n.nodeName === 'H2' && n.textContent === 'Recent activity')?.parentNode?.textContent ?? '';
  await settle(card);
  return card();
}

async function overview(t: TestContext, store: Store, asked: string[]) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Overview)), answerer(store, asked));
  // On the Overview the list is the card right after the heading.
  const card = () => {
    const h = box.all().find((n: any) => n.nodeName === 'H2' && n.textContent === 'Recent activity');
    return h ? h.parentNode!.childNodes[h.parentNode!.childNodes.indexOf(h) + 1]?.textContent ?? '' : '';
  };
  await settle(card);
  return card();
}

test('recent activity: the Dashboard pages back past 250 records Claude created to show your older change', async (t) => {
  const { store, project } = planner(250);
  const asked: string[] = [];
  const shown = await dashboard(t, store, project, asked);
  assert.match(shown, /Created feature "Seed beds"/);
  assert.doesNotMatch(shown, /Idea \d+/);
  // It read the history a page at a time, past the newest 200.
  assert.deepEqual(asked, [`/api/projects/${project.id}/history?offset=0&changes=0`, `/api/projects/${project.id}/history?offset=200&changes=0`]);
});

test('recent activity: the Overview pages back past 250 records Claude created to show your older change', async (t) => {
  const { store } = planner(250);
  const asked: string[] = [];
  const shown = await overview(t, store, asked);
  assert.match(shown, /Created feature "Seed beds"/);
  assert.doesNotMatch(shown, /Idea \d+/);
  assert.deepEqual(asked, ['/api/history?offset=0&changes=0', '/api/history?offset=200&changes=0']);
});

test('recent activity: a history of only records Claude created says so in plain words, on both lists', async (t) => {
  const { store, project } = planner(30, false);
  assert.equal(await dashboard(t, store, project, []), `Recent activity${NO_ACTIVITY}`);
  assert.equal(await overview(t, store, []), NO_ACTIVITY);
  assert.match(NO_ACTIVITY, /Change history/);
});

test('recent activity: when the newest entries are all yours the Dashboard asks for nothing more', async (t) => {
  const { store, project } = planner(0);
  for (let i = 0; i < 10; i++) store.create({ kind: 'feature', project_id: project.id, data: { name: `Mine ${i}` } });
  const asked: string[] = [];
  const shown = await dashboard(t, store, project, asked);
  assert.match(shown, /Created feature "Mine 9"/);
  assert.deepEqual(asked, []);
});

test('recent activity: the summary still sends the newest 8 entries, Claude’s included', () => {
  const { store, project } = planner(250);
  const recent = store.summary(project.id).recent as unknown as HistoryItem[];
  assert.equal(recent.length, 8);
  assert.ok(recent.every((x) => x.actor === 'Claude Code' && x.action === 'created'));
});

test('recent activity: the history routes page with ?offset=, and without it answer as before', async () => {
  const { db, store, project } = planner(250);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  const get = async (path: string) => { const res = await app.request(path, { headers: { ...headers, cookie: login.headers.get('set-cookie')!.split(';')[0] } }); return { status: res.status, json: await res.json() }; };
  for (const base of [`/api/projects/${project.id}/history`, '/api/history']) {
    const pid = base === '/api/history' ? null : project.id;
    assert.deepEqual((await get(base)).json, store.history(pid));
    assert.equal((await get(base)).json.length, 200);
    const pages = [...(await get(`${base}?offset=0`)).json, ...(await get(`${base}?offset=200`)).json] as HistoryItem[];
    // Every entry once, none lost between the pages: 250 of Claude's, yours and the project.
    assert.equal(pages.length, 252);
    assert.equal(new Set(pages.map((x) => x.id)).size, 252);
    assert.deepEqual((await get(`${base}?offset=252`)).json, []);
    for (const bad of ['-1', 'two', '1.5', '']) {
      const res = await get(`${base}?offset=${bad}`);
      assert.equal(res.status, 400);
      assert.match(res.json.error, /whole number/);
    }
  }
});
