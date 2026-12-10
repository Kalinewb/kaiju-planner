// Recent activity on the Overview and the Dashboard, and the Tasks, Relationships and Roadmap cards of a feature,
// say "Loading…" while they wait, a plain error with Try again when the request fails, and their empty text only
// after the planner has answered that there is nothing.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import type { RouteObject } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { NO_ACTIVITY } from '../web/src/history-view.ts';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { Overview, ProjectDashboard } = await load('../web/src/pages-projects.tsx');
const { FeatureDetail } = await load('../web/src/features.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";
const tick = () => act(async () => new Promise<void>((done) => setTimeout(done, 5)));

/** What a request gets: an answer, no answer yet, or a lost connection. */
type Mode = 'answers' | 'waits' | 'fails';

/** Draws a screen. Requests that `held` picks out wait or fail, as `link.mode` says at that moment. */
async function open(t: TestContext, routes: RouteObject[], at: string, answer: (url: string) => unknown, held: (url: string) => boolean, mode: Mode) {
  const link = { mode };
  let wrapped = false;
  const router = createMemoryRouter(routes, { initialEntries: [at] });
  const page = await draw(t, createElement(RouterProvider, { router }), (url) => {
    // The first request is never a held one: from here on, the held ones can also be left unanswered.
    if (!wrapped) {
      wrapped = true;
      const inner = globalThis.fetch;
      globalThis.fetch = (async (u: string, init?: RequestInit) => {
        if (held(u) && link.mode === 'waits') return new Promise<Response>(() => {});
        if (held(u) && link.mode === 'fails') throw new TypeError('fetch failed');
        return inner(u, init);
      }) as typeof fetch;
    }
    return answer(url);
  });
  /** The card under a heading, once the screen has stopped changing. */
  const card = async (title: string, want: RegExp): Promise<string> => {
    let text = '';
    for (let i = 0; i < 400; i++) {
      const h = page.all().find((n) => n.nodeName === 'H2' && n.textContent === title);
      const box = h?.parentNode;
      // The Overview's heading stands above its card; every other heading is inside it.
      text = !box ? '' : (title === 'Recent activity' && at === '/' ? box.childNodes[box.childNodes.indexOf(h!) + 1]?.textContent ?? '' : box.textContent);
      if (want.test(text)) return text;
      await tick();
    }
    assert.fail(`the ${title} card never showed ${want}: ${text || page.textContent}`);
  };
  const retry = async () => {
    const button: any = page.all().find((n: FakeNode) => n.nodeName === 'BUTTON' && n.textContent === 'Try again');
    assert.ok(button, 'there is a Try again button');
    await act(async () => button[Object.keys(button).find((k) => k.startsWith('__reactProps'))!].onClick({}));
  };
  return { link, card, retry };
}

/** A project whose newest records Claude created, so the Dashboard's summary is not enough and the history is asked for. */
function planner(mine: boolean) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' }, actor: 'Claude Code' });
  if (mine) store.create({ kind: 'feature', project_id: project.id, data: { name: 'Seed beds' } });
  // Eight, as many lines as the Dashboard shows.
  for (let i = 0; i < 8; i++) store.create({ kind: 'feature', project_id: project.id, data: { name: `Idea ${i}` }, actor: 'Claude Code' });
  const answer = (url: string) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/history')) return store.history(pathname.split('/')[3] ?? null, 200, Number(searchParams.get('offset') ?? 0));
    if (pathname.endsWith('/summary')) return store.summary(pathname.split('/')[3]);
    if (pathname === '/api/overview') return store.list({ kind: 'project' }).map((p) => ({ project: p, summary: store.summary(p.id) }));
    if (pathname === '/api/entities') return store.list({ project_id: searchParams.get('project')!, kind: searchParams.get('kind')! });
    return [];
  };
  return { project, answer };
}

const history = (url: string) => url.includes('/history');

for (const where of ['Overview', 'Dashboard']) {
  const recent = (t: TestContext, mode: Mode, mine = false) => {
    const { project, answer } = planner(mine);
    const routes: RouteObject[] = where === 'Overview' ? [{ path: '/', element: createElement(Overview) }]
      : [{ element: createElement(Outlet, { context: { project, reload() {} } }), children: [{ path: '/d', element: createElement(ProjectDashboard) }] }];
    return open(t, routes, where === 'Overview' ? '/' : '/d', answer, history, mode);
  };

  test(`${where}: Recent activity says Loading while it waits, never that there is nothing`, async (t) => {
    const view = await recent(t, 'waits');
    const text = await view.card('Recent activity', /Loading…/);
    assert.ok(!text.includes(NO_ACTIVITY));
  });

  test(`${where}: a failed Recent activity says what happened, and Try again shows the empty text once answered`, async (t) => {
    const view = await recent(t, 'fails');
    const text = await view.card('Recent activity', /Try again/);
    assert.ok(text.includes(OFFLINE));
    assert.ok(!text.includes(NO_ACTIVITY));
    view.link.mode = 'answers';
    await view.retry();
    const after = await view.card('Recent activity', /Nothing/);
    assert.ok(after.includes(NO_ACTIVITY));
    assert.doesNotMatch(after, /Try again|Loading/);
  });

  test(`${where}: Try again shows the changes when there are some`, async (t) => {
    const view = await recent(t, 'fails', true);
    await view.card('Recent activity', /Try again/);
    view.link.mode = 'answers';
    await view.retry();
    await view.card('Recent activity', /Created feature "Seed beds"/);
  });
}

const feature = { id: 'f1', project_id: 'p1', kind: 'feature', title: 'Alerts', status: 'Idea', approved: { name: 'Alerts' }, data: { name: 'Alerts' }, prov: {}, flags: {}, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };

const CARDS = [
  { card: 'Tasks', name: 'tasks', held: (u: string) => u.includes('kind=task'), empty: /No tasks yet\./ },
  { card: 'Relationships', name: 'relationships', held: (u: string) => u.includes('/links'), empty: /None confirmed\./ },
  { card: 'Roadmap', name: 'roadmap', held: (u: string) => u.includes('kind=phase'), empty: /Not on the roadmap\./ },
];

for (const { card, name, held, empty } of CARDS) {
  const detail = (t: TestContext, mode: Mode) => {
    const scope = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
    const frame = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project: { id: 'p1' } } }));
    return open(t, [{ element: frame, children: [{ path: '/features/:fid', element: createElement(FeatureDetail) }] }], '/features/f1', (url) => {
      if (url === '/api/entities/f1') return { entity: feature, revisions: [], referencedBy: [] };
      if (url.includes('experimental')) return { read_first: false };
      return [];
    }, held, mode);
  };

  test(`feature page: the ${card} card says Loading while it waits, never that there is nothing`, async (t) => {
    const view = await detail(t, 'waits');
    assert.doesNotMatch(await view.card(card, /Loading…/), empty);
  });

  test(`feature page: a failed ${card} card says what happened, and Try again shows the empty text once answered`, async (t) => {
    const view = await detail(t, 'fails');
    const text = await view.card(card, /Try again/);
    assert.match(text, new RegExp(`Could not load the ${name}\\. Check your connection, then press Try again\\.`));
    assert.doesNotMatch(text, empty);
    view.link.mode = 'answers';
    await view.retry();
    assert.doesNotMatch(await view.card(card, empty), /Try again|Loading/);
  });
}
