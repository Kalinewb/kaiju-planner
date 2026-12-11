// The 'Build order' switch in Settings → Experimental, the Dashboard's link to the order, and what the README says.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { draw, FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ExperimentalSettings } = await load('../web/src/pages-misc.tsx');
const { ProjectDashboard } = await load('../web/src/pages-projects.tsx');

/** Draws Settings → Experimental with a fake api: reading gives the saved switch; saving keeps it, or fails. */
async function settings(t: TestContext, saved: boolean, fails = false) {
  let on = saved;
  const posts: unknown[] = [];
  const box = await draw(t, createElement('div'), () => ({}));
  // `draw` set up the page; its fetch answers reads only, so replace it to see what is sent.
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      assert.match(String(url), /\/api\/experimental$/);
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (fails) return new Response(JSON.stringify({ error: 'The planner is busy.' }), { status: 503 });
      on = body.build_order;
    }
    return new Response(JSON.stringify({ build_order: on }));
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const page: any = box.ownerDocument.createElement('div');
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  await act(async () => root.render(createElement(ExperimentalSettings as FunctionComponent)));
  await settle();
  const input = () => {
    const row = page.all().find((n: FakeNode) => n.nodeName === 'LABEL' && n.textContent.startsWith('Build order.'));
    assert.ok(row, `not on screen: ${page.textContent}`);
    const box: any = row.all().find((n: FakeNode) => n.nodeName === 'INPUT');
    return box[Object.keys(box).find((k) => k.startsWith('__reactProps'))!];
  };
  const press = async (next: boolean) => { await act(async () => input().onChange({ target: { checked: next } })); await settle(); };
  return { posts, press, input, text: () => page.textContent as string };
}

test('build order switch: switching it on saves it and says where to move features', async (t) => {
  const s = await settings(t, false);
  assert.equal(s.input().role, 'switch');
  assert.equal(s.input().checked, false);
  await s.press(true);
  assert.deepEqual(s.posts, [{ build_order: true }]);
  assert.equal(s.input().checked, true);
  assert.ok(s.text().includes('Build order switched on. Move features on the Progress page, in Next.'), s.text());
});

test('build order switch: switching it off saves it and does not tell anyone to move features', async (t) => {
  const s = await settings(t, true);
  assert.equal(s.input().checked, true);
  await s.press(false);
  assert.deepEqual(s.posts, [{ build_order: false }]);
  assert.equal(s.input().checked, false);
  assert.ok(s.text().includes('Build order switched off.'), s.text());
  assert.ok(!s.text().includes('Move features on the Progress page'), s.text());
});

test('build order switch: a failed save shows the usual plain error and leaves the switch as it was', async (t) => {
  const s = await settings(t, false, true);
  await s.press(true);
  assert.equal(s.input().checked, false);
  assert.ok(s.text().includes('Could not save the change. The planner is busy. Check the switch, then press it again if needed.'), s.text());
  assert.ok(!s.text().includes('switched on'), s.text());
});

/** Where the Dashboard's 'Choose what to build next' link goes with these switches, or null if it is not there. */
async function dashboardLink(t: TestContext, expState: unknown): Promise<{ href: string; className: string; project: string } | null> {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const router = createMemoryRouter([{ element: createElement(Outlet, { context: { project, reload() {}, expState } }), children: [{ path: '/', element: createElement(ProjectDashboard) }] }]);
  const page = await draw(t, createElement(RouterProvider, { router }), (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  assert.ok(page.textContent.includes('Work in progress'), page.textContent);
  const link = page.all().find((n) => n.nodeName === 'A' && n.textContent === 'Choose what to build next');
  return link ? { href: link.attributes.href, className: link.attributes.class, project: project.id } : null;
}

test('Dashboard: with Build order on and Four places off, a finger-sized link leads to Progress', async (t) => {
  const link = await dashboardLink(t, { four_places: false, build_order: true });
  assert.ok(link);
  assert.equal(link.href, `/p/${link.project}/progress`);
  assert.match(link.className, /\bmin-h-11\b/);
});

for (const [name, expState] of [
  ['Build order off', { four_places: false, build_order: false }],
  ['Four places on', { four_places: true, build_order: true }],
  ['the settings still loading', 'loading'],
  ['the settings not read', 'failed'],
] as const) {
  test(`Dashboard: no 'Choose what to build next' link with ${name}`, async (t) => {
    assert.equal(await dashboardLink(t, expState), null);
  });
}

test('README: says how the build order works', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split('## Experimental settings')[1].split('\n## ')[0].split('### Build order')[1]?.split('\n### ')[0] ?? '';
  for (const words of ['Priority is how important something is; build order is what comes first.', 'Move up', 'Undo', 'joins the end of the order', 'send back to **Approved**', 'kept in exports and when you turn the setting off', 'Roadmap phases group work by time'])
    assert.ok(section.includes(words), words);
});
