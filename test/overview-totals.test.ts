// The Overview adds up every project, and says why nothing is being built while something waits for your OK.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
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
const { Overview } = await import(projectsFile);

const HINT = 'Nothing can be marked as being built until you approve it';

function planner() {
  const store = new Store(openDb(':memory:'));
  const project = (name: string) => store.create({ kind: 'project', data: { name } });
  const record = (kind: 'feature' | 'issue', project_id: string, name: string) => store.create({ kind, project_id, data: { name } });
  /** An approved feature, moved on to `status`. */
  const feature = (project_id: string, status: string) => {
    const { id } = record('feature', project_id, `${status} feature`);
    store.approve(id);
    store.setStatus(id, status, true);
  };
  const issue = (project_id: string, status: string) => store.setStatus(record('issue', project_id, `${status} issue`).id, status);
  return { store, project, record, feature, issue };
}

/** Draws the Overview with the planner's real summaries. */
async function overview(t: TestContext, store: Store) {
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Overview)), (url) =>
    url.split('?')[0] === '/api/overview' ? store.list({ kind: 'project' }).map((p) => ({ project: p, summary: store.summary(p.id) })) : []);
  const cards = box.all().filter((n) => n.nodeName === 'A' && /^\/p\/[^/]+$/.test(n.attributes.href ?? ''));
  const inCards = new Set(cards.flatMap((c) => c.all()));
  /** The number drawn just above `label`, looking only at `nodes`. */
  const number = (nodes: typeof cards, label: string) => {
    const found = nodes.filter((n) => n.nodeName === 'DIV' && n.textContent === label);
    assert.equal(found.length, 1, `one "${label}"`);
    return found[0].parentNode!.firstChild!.textContent;
  };
  return {
    text: box.textContent,
    total: (label: string) => number(box.all().filter((n) => !inCards.has(n)), label),
    card: (id: string, label: string) => number(cards.find((c) => c.attributes.href === `/p/${id}`)!.all(), label),
  };
}

test('overview: each total adds up both projects, and each card shows its own numbers', async (t) => {
  const { store, project, feature, issue } = planner();
  const garden = project('Garden');
  const shed = project('Shed');
  for (const s of ['In development', 'In development', 'Testing', 'Completed']) feature(garden.id, s);
  for (const s of ['In development', 'Testing', 'Completed', 'Completed', 'Completed']) feature(shed.id, s);
  for (const s of ['Open', 'Confirmed', 'In progress', 'Fixed (needs retest)', 'Verified']) issue(garden.id, s);
  for (const s of ['Open', 'Open', 'Confirmed', 'In progress', "Won't fix", 'Duplicate']) issue(shed.id, s);

  const page = await overview(t, store);
  assert.equal(page.total('Features being built or tested'), '5');
  assert.equal(page.total('Features done'), '4');
  assert.equal(page.total('Open issues'), '7');
  assert.equal(page.card(garden.id, 'Done'), '1');
  assert.equal(page.card(garden.id, 'Open issues'), '3');
  assert.equal(page.card(shed.id, 'Done'), '3');
  assert.equal(page.card(shed.id, 'Open issues'), '4');
});

test('overview: says approval comes first while nothing is being built and something waits', async (t) => {
  const { store, project, record } = planner();
  record('feature', project('Garden').id, 'Dark mode');
  project('Shed');
  const page = await overview(t, store);
  assert.equal(page.total('Features being built or tested'), '0');
  assert.equal(page.total('Features waiting for your OK'), '1');
  assert.ok(page.text.includes(HINT));
});

for (const status of ['In development', 'Testing']) {
  test(`overview: no approval hint once a feature is ${status}, even with another still waiting`, async (t) => {
    const { store, project, record, feature } = planner();
    record('feature', project('Garden').id, 'Dark mode');
    feature(project('Shed').id, status);
    const page = await overview(t, store);
    assert.equal(page.total('Features being built or tested'), '1');
    assert.equal(page.total('Features waiting for your OK'), '1');
    assert.ok(!page.text.includes(HINT));
  });
}
