// A record open in a side panel, or a component whose page is open, can be deleted somewhere else. The panel and the
// page then stay, with what was typed, and say so in the same words as the feature page does. Each panel is drawn.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { screenSettler } from './settle.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// What the side panel (Drawer) asks of the page it sits in.
Object.assign(FakeNode.prototype, {
  querySelectorAll() { return []; },
  contains(n: unknown) { return n === this || (this as unknown as FakeNode).all().includes(n as FakeNode); },
});

const planning: string = '../web/src/planning.tsx';
const misc: string = '../web/src/pages-misc.tsx';
const issuesFile: string = '../web/src/issues.tsx';
const structureFile: string = '../web/src/structure.tsx';
const scopeFile: string = '../web/src/scope.tsx';
const uiFile: string = '../web/src/ui.tsx';
const apiFile: string = '../web/src/api.ts';
const { Kanban, Roadmap } = await import(planning);
const { Collection } = await import(misc);
const { IssuesPage } = await import(issuesFile);
const { NodeLayout } = await import(structureFile);
const { ScopeContext } = await import(scopeFile);
const { useUnsaved, wasDeleted } = await import(uiFile);
const { mutations } = await import(apiFile);

const NOTICE = /^This (\w[\w ]*) was deleted somewhere else, so it cannot be saved now\. Copy any text you want to keep, or restore the \1 from the Trash page and then save\.$/;
const project = { id: 'p1', title: 'Garden', kind: 'project' };

function ent(kind: string, id: string, title: string, data: Record<string, string> = {}) {
  return { id, kind, project_id: 'p1', title, status: kind === 'task' ? 'Backlog' : kind === 'issue' ? 'Open' : 'Planned', approved: null, approved_at: null, prov: {}, data: { name: title, ...data }, flags: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
}

/** What the planner holds. Deleting a record takes it out of its list, as it does for everyone's next read. */
function planner() {
  const db: Record<string, any[]> = {
    task: [ent('task', 't1', 'Water the plants')], phase: [ent('phase', 'ph1', 'First planting')], doc: [ent('doc', 'd1', 'How watering works')],
    debt: [ent('debt', 'b1', 'Hose leaks')], decision: [ent('decision', 'c1', 'Use drip lines')], issue: [ent('issue', 'i1', 'Tap drips', { part_id: 'shed', severity: 'Low' })],
    part: [ent('part', 'shed', 'Shed', { type: 'Plugin' }), ent('part', 'barn', 'Barn', { type: 'Plugin' })], feature: [], page: [], qa: [], shot: [],
  };
  const settings = { read_first: false };
  // Set by show() once a screen is drawn: waits for that screen to finish reading again.
  const screen = { settle: async () => {} };
  const answer = (url: string) => {
    const [path, query = ''] = url.split('?');
    const q = new URLSearchParams(query);
    if (path === '/api/entities') return db[q.get('kind')!] ?? [];
    if (path === '/api/projects/p1/issues') return db.issue.filter((i) => !q.get('part') || i.data.part_id === q.get('part')).map((issue) => ({ issue, where: '', comment_count: 0 }));
    if (path === '/api/experimental') return { team_page: false, chat: false, four_places: false, ...settings };
    if (path === '/api/ai/status') return { hasKey: false, keyHint: '', enabled: false, model: '', models: [] };
    return path.endsWith('/links') || path.endsWith('/comments') ? [] : null;
  };
  const remove = async (kind: string, id: string) => {
    db[kind] = db[kind].filter((e) => e.id !== id);
    // Every change made by anyone makes the open lists read again.
    await act(async () => { mutations.n++; mutations.subs.forEach((f: () => void) => f()); });
    await screen.settle();
  };
  const restore = async (kind: string, e: any) => { db[kind].push(e); await act(async () => { mutations.n++; mutations.subs.forEach((f: () => void) => f()); }); await screen.settle(); };
  return { db, settings, answer, remove, restore, screen };
}

const reactProps = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

async function show(t: TestContext, path: string, route: string, element: unknown, server: ReturnType<typeof planner>, nodeId: string | null = null, child: unknown = createElement(Typed)) {
  const scope = { nodeId, includeInside: false, ids: nodeId ? new Set([nodeId]) : null, base: '/p/p1', projectBase: '/p/p1' };
  const screen = createElement(MemoryRouter, { initialEntries: [path] },
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
        createElement(Route, { path: route, element: element as any }, route.endsWith('/*') || route.includes('/n/') ? createElement(Route, { index: true, element: child as any }) : null)))));
  const page = await draw(t, screen, server.answer);
  const settle = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  server.screen.settle = screenSettler(page);
  // A row in a list is a button holding its name next to its status.
  const find = (name: string, label: string) => (page.all().find((n) => n.nodeName === name && n.textContent === label) ?? page.all().find((n) => n.nodeName === name && n.textContent.includes(label))) as any;
  return {
    notices: () => page.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent).filter((s) => /deleted somewhere else/.test(s)),
    text: () => page.textContent,
    settle: () => server.screen.settle(),
    has: (role: string) => page.all().some((n) => n.attributes.role === role),
    press: async (label: string, name = 'BUTTON') => { const b = find(name, label); assert.ok(b, `there is a ${label} button; the page says: ${page.textContent.slice(0, 300)}`); await act(async () => reactProps(b).onClick({ preventDefault() {}, stopPropagation() {} })); await settle(); },
    // The first field holding `was`, changed to `text` as typing would.
    type: async (was: string, text: string) => {
      const field: any = page.all().find((n) => (n.nodeName === 'INPUT' || n.nodeName === 'TEXTAREA') && n.value === was);
      assert.ok(field, `a field holding "${was}"`);
      await act(async () => { field.value = text; reactProps(field).onChange({ target: field, currentTarget: field }); });
    },
    fieldValues: () => page.all().filter((n) => n.nodeName === 'INPUT' || n.nodeName === 'TEXTAREA').map((n: any) => n.value as string),
    links: () => page.all().filter((n) => n.nodeName === 'A').map((n) => `${n.textContent} -> ${n.attributes.href}`),
    drawer: () => page.all().some((n) => n.attributes.role === 'dialog'),
  };
}

/** A form on a component's page that holds typed text, as many pages do. */
function Typed() {
  useUnsaved(true);
  return createElement('input', { 'aria-label': 'Note', defaultValue: 'half a sentence' });
}

const phaseText = 'First planting';

const panels = [
  { name: 'task', kind: 'task', path: '/p1/tasks', element: () => createElement(Kanban), open: 'Water the plants', word: 'task', title: 'Water the plants' },
  { name: 'phase', kind: 'phase', path: '/p1/roadmap', element: () => createElement(Roadmap), open: 'Edit', word: 'phase', title: phaseText },
  { name: 'doc', kind: 'doc', path: '/p1/docs', element: () => createElement(Collection, { kind: 'doc' }), open: 'How watering works', word: 'documentation page', title: 'How watering works' },
  { name: 'debt', kind: 'debt', path: '/p1/debt', element: () => createElement(Collection, { kind: 'debt' }), open: 'Hose leaks', word: 'technical debt item', title: 'Hose leaks' },
  { name: 'decision', kind: 'decision', path: '/p1/decisions', element: () => createElement(Collection, { kind: 'decision' }), open: 'Use drip lines', word: 'decision', title: 'Use drip lines' },
  { name: 'issue', kind: 'issue', path: '/p1/issues', element: () => createElement(IssuesPage), open: 'Tap drips', word: 'issue', title: 'Tap drips' },
] as const;

for (const p of panels) {
  test(`deleted elsewhere: the ${p.name} panel stays with what was typed and says it was deleted`, async (t) => {
    const server = planner();
    const view = await show(t, p.path, p.path, p.element(), server);
    await view.press(p.open);
    assert.ok(view.drawer(), 'the panel is open');
    assert.deepEqual(view.notices(), [], 'nothing is said while the record is there');
    await view.type(p.title, `${p.title}, and more I just typed`);

    await server.remove(p.kind, server.db[p.kind][0].id);
    assert.ok(view.drawer(), 'the panel is still open');
    const notices = view.notices();
    assert.equal(notices.length, 1, 'the notice is shown once');
    const [, what] = NOTICE.exec(notices[0]) ?? [];
    assert.equal(what, p.word, `the notice names it a ${p.word}`);
    assert.ok(view.fieldValues().includes(`${p.title}, and more I just typed`), 'the typed text is still there');
  });

  test(`deleted elsewhere: the ${p.name} notice goes when the record is restored`, async (t) => {
    const server = planner();
    const view = await show(t, p.path, p.path, p.element(), server);
    await view.press(p.open);
    const record = server.db[p.kind][0];
    await server.remove(p.kind, record.id);
    assert.equal(view.notices().length, 1);
    await server.restore(p.kind, record);
    assert.deepEqual(view.notices(), []);
  });
}

test('deleted elsewhere: the Read-first decision view says it too, before Edit is pressed', async (t) => {
  const server = planner();
  server.settings.read_first = true;
  const view = await show(t, '/p1/decisions', '/p1/decisions', createElement(Collection, { kind: 'decision' }), server);
  await view.press('Use drip lines');
  assert.ok(view.drawer());
  assert.deepEqual(view.notices(), []);
  await server.remove('decision', 'c1');
  assert.equal(view.notices().length, 1);
  assert.match(view.notices()[0], /^This decision was deleted somewhere else/);
  await view.press('Edit');
  assert.equal(view.notices().length, 1, 'still once in the form');
});

test('deleted elsewhere: an issue moved to another component is not called deleted', async (t) => {
  const server = planner();
  // Issues of the Shed only, as on a component page: the list is narrowed.
  const view = await show(t, '/p1/issues', '/p1/issues', createElement(IssuesPage), server, 'shed');
  await view.press('Tap drips');
  server.db.issue[0] = { ...server.db.issue[0], data: { ...server.db.issue[0].data, part_id: 'barn' }, updated_at: '2026-01-02T00:00:00Z' };
  await act(async () => { mutations.n++; mutations.subs.forEach((f: () => void) => f()); });
  await view.settle();
  assert.ok(view.drawer());
  assert.deepEqual(view.notices(), [], 'it is still there, just not in this component any more');
  await server.remove('issue', 'i1');
  assert.equal(view.notices().length, 1, 'but once it is deleted, it says so');
});

test('deleted elsewhere: nothing is claimed before the list has been read', () => {
  const rec: any = ent('task', 't1', 'Water the plants');
  assert.equal(wasDeleted(rec, null), false);
  assert.equal(wasDeleted(undefined, []), false, 'a new record is not a deleted one');
  assert.equal(wasDeleted(rec, [rec]), false);
  assert.equal(wasDeleted(rec, [ent('task', 't2', 'Other') as any]), true);
});

const node = '/p/p1/n/shed';
const layout = () => createElement(NodeLayout);

test('deleted elsewhere: a component with its edit panel open stays, with the text, and says it was deleted', async (t) => {
  const server = planner();
  const view = await show(t, node, '/p/p1/n/:nid', layout(), server);
  await view.press('✎ Edit');
  assert.ok(view.drawer());
  assert.deepEqual(view.notices(), []);
  await view.type('Shed', 'Shed by the river');

  await server.remove('part', 'shed');
  assert.ok(view.drawer(), 'the edit panel was not dropped');
  const notices = view.notices();
  assert.equal(notices.length, 1, 'once, in the panel');
  assert.match(notices[0], NOTICE);
  assert.match(notices[0], /^This component was deleted/);
  assert.ok(view.fieldValues().includes('Shed by the river'), 'the typed name is still there');
  assert.doesNotMatch(view.text(), /not here any more/);
});

test('deleted elsewhere: a component page with text typed on it stays, says so, and offers the way out and the Trash', async (t) => {
  const server = planner();
  const view = await show(t, node, '/p/p1/n/:nid', layout(), server);
  assert.ok(view.fieldValues().includes('half a sentence'));
  await server.remove('part', 'shed');
  assert.equal(view.notices().length, 1);
  assert.match(view.notices()[0], /^This component was deleted somewhere else/);
  assert.ok(view.fieldValues().includes('half a sentence'), 'the typed text is still there');
  assert.deepEqual(view.links().filter((l) => /Structure|Trash/.test(l)), ['Back to Structure -> /p/p1/structure', 'Trash -> /trash']);
  assert.doesNotMatch(view.text(), /Edit/, 'nothing that would fail to save is offered');
});

test('deleted elsewhere: a component page with nothing typed says it is gone, with the way back and the Trash', async (t) => {
  const server = planner();
  const view = await show(t, node, '/p/p1/n/:nid', layout(), server, 'shed', createElement('p', null, 'Nothing to type here'));
  assert.match(view.text(), /Nothing to type here/);
  await server.remove('part', 'shed');
  assert.match(view.text(), /^This component is not here any more\. It may be in the Trash\./);
  assert.deepEqual(view.notices(), []);
  assert.deepEqual(view.links(), ['Back to Structure -> /p/p1/structure', 'Trash -> /trash']);
});
