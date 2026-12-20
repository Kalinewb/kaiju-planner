// Leaving the one-box Add forms (Quick add, its dialog, the Roadmap task boxes, a feature's New task box) with text typed asks a
// question that names the button really shown there, and says nothing about comments. The usual question is unchanged.
import { afterEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { QUESTION, addBoxQuestion, unsaved } from '../web/src/unsaved.ts';
import { FakeNode, draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(FakeNode.prototype, {
  querySelectorAll() { return []; },
  contains(n: unknown) { return n === this || (this as unknown as FakeNode).all().includes(n as FakeNode); },
  scrollIntoView() {},
});
afterEach(() => { unsaved.pending()?.stay(); });

const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const project = { id: 'p1', title: 'Garden' };
const phase = { id: 'ph1', project_id: 'p1', kind: 'phase', title: 'First version', status: '', data: { name: 'First version' }, flags: {}, prov: {}, approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' };
const feature = { ...phase, id: 'f1', kind: 'feature', title: 'Dark mode', status: 'Idea', data: { name: 'Dark mode' }, approved: { name: 'Dark mode' } };

/** Draws a screen on a project page and returns its nodes. */
async function show(t: TestContext, screen: ReactElement, answer: (url: string) => unknown = () => []) {
  const scope = (await load('scope.tsx')).ScopeContext;
  const base = '/p/p1';
  const tree = createElement(MemoryRouter, { initialEntries: [`${base}/x/f1`] },
    createElement(scope.Provider, { value: { nodeId: null, includeInside: false, ids: null, base, projectBase: base } },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { project } }) },
        createElement(Route, { path: '/p/:pid/x/:fid', element: screen })))));
  const box = await draw(t, tree, answer);
  await act(async () => new Promise<void>((done) => setTimeout(done, 20)));
  return box;
}

/** Tries to leave the page and returns the question that comes up. */
function leave() {
  let left = false;
  unsaved.leave({ by: 'opening a page', from: '/a', to: '/b' }, () => { left = true; });
  const q = unsaved.pending();
  assert.ok(q, 'no question was asked');
  assert.equal(left, false);
  const words = q.words;
  q.stay();
  return words;
}

const buttons = (box: FakeNode) => box.all().filter((n) => n.nodeName === 'BUTTON').map((n) => n.textContent);
/** What the leave question says to press must be a button on screen. */
function assertNames(box: FakeNode, words: ReturnType<typeof leave>, button: string) {
  assert.ok(buttons(box).some((b) => b === button || b === `+ ${button}`), `no “${button}” button on screen: ${buttons(box).join(' | ')}`);
  assert.ok(words.body.includes(`press “${button}”`), words.body);
  assert.doesNotMatch(words.body, /comment|“Save”|“Create”/i);
  assert.deepEqual([words.title, words.stay, words.leave], [QUESTION.title, QUESTION.stay, QUESTION.leave]);
}

test('addBoxQuestion names the button, says nothing about comments and keeps the usual words', () => {
  const q = addBoxQuestion('Add task');
  assert.equal(q.body, 'What you typed has not been saved. To keep it, choose “Keep editing”, then press “Add task”.');
  assert.doesNotMatch(q.body, /comment/i);
  assert.deepEqual([q.title, q.stay, q.leave], [QUESTION.title, QUESTION.stay, QUESTION.leave]);
  assert.match(QUESTION.body, /Add comment/);
});

/** Types into a box, as a person would. */
const type = (input: FakeNode, value: string) => act(async () => props(input).onChange({ target: { value } }));
const field = (box: FakeNode, label: string) => {
  const n = box.all().find((x) => x.attributes['aria-label'] === label);
  assert.ok(n, `no box “${label}”`);
  return n;
};

test('Quick add on a page: the question names the Add button of the chosen kind', async (t) => {
  const { QuickAdd } = await load('quickadd.tsx');
  const box = await show(t, createElement(QuickAdd));
  await type(field(box, 'New idea title'), 'Dark mode');
  assertNames(box, leave(), 'Add idea');
  await act(async () => props(box.all().find((n) => n.attributes.role === 'radio' && n.textContent === 'Task')).onClick());
  await type(field(box, 'New task title'), 'Dark mode');
  assertNames(box, leave(), 'Add task');
});

test('Quick add window: the question names the Add button of the chosen kind', async (t) => {
  const { QuickAddDialog } = await load('quickadd.tsx');
  const box = await show(t, createElement(QuickAddDialog, { open: true, onClose: () => {} }));
  await type(field(box, 'Title'), 'Leaky pump');
  assertNames(box, leave(), 'Add idea');
  await act(async () => props(box.all().find((n) => n.attributes.role === 'radio' && n.textContent === 'Issue')).onClick());
  assertNames(box, leave(), 'Add issue');
});

test('Roadmap: the question for a phase\'s task box names Add', async (t) => {
  const { Roadmap } = await load('planning.tsx');
  const box = await show(t, createElement(Roadmap), (url) => (url.includes('kind=phase') ? [phase] : []));
  await type(field(box, 'Add a task to First version'), 'Choose the soil');
  assertNames(box, leave(), 'Add');
});

test('Feature page: the question for the New task box names Add', async (t) => {
  const { FeatureDetail } = await load('features.tsx');
  const answer = (url: string) => url.startsWith('/api/experimental') ? { read_first: false } : url === '/api/entities/f1' ? { entity: feature, revisions: [], referencedBy: [] } : [];
  const box = await show(t, createElement(FeatureDetail), answer);
  await type(field(box, 'New task name'), 'Pick colours');
  assertNames(box, leave(), 'Add');
});
