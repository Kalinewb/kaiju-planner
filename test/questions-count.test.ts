import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/pages-projects.tsx';
const { QuestionsCard } = await import(page);

/** An undecided decision with nothing flagged, a proposed decision and a feature with a flagged field. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const make = (kind: string, name: string, extra: Record<string, unknown> = {}) => store.create({ kind, project_id: pid, data: { name }, ...extra });
  const undecided = make('decision', 'Which database?');
  store.setStatus(undecided.id, 'Not decided');
  const proposed = make('decision', 'Which host?');
  store.setStatus(proposed.id, 'Proposed');
  const flagged = make('feature', 'Sign in', { flags: { name: 'clarify' } });
  return { store, pid, make, ids: [undecided.id, proposed.id, flagged.id] };
}

const render = (pid: string, items: unknown[]) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QuestionsCard, { pid, items, where: () => '' })));
const textOf = (html: string) => html.replace(/<[^>]*>/g, '');

test('questions: the summary lists the same records as Needs you', () => {
  const { store, pid, ids } = setup();
  const questions = store.summary(pid).questions;
  assert.deepEqual(questions.map((q) => q.id).sort(), [...ids].sort());
  assert.deepEqual(questions, store.attention(pid).decide);
});

test('questions: the project definition and briefs follow the Needs you rule too, and other projects are left out', () => {
  const { store, pid } = setup();
  const flaggedProject = store.create({ kind: 'project', data: { name: 'Flagged' }, flags: { name: 'clarify' } }).id;
  store.create({ kind: 'brief', project_id: flaggedProject, data: { name: 'B' }, flags: { name: 'clarify' } });
  const questions = store.summary(flaggedProject).questions;
  assert.deepEqual(questions.map((q) => q.id), [flaggedProject]);
  assert.deepEqual(questions, store.attention(flaggedProject).decide);
  assert.equal(store.summary(pid).questions.length, 3);
  assert.deepEqual(store.summary('no-such-project').questions, []);
});

test('questions: the Dashboard card shows every row with its count, links to each record and to Needs you', () => {
  const { store, pid, make, ids } = setup();
  for (let i = 1; i <= 8; i++) make('feature', `Extra ${i}`, { flags: { name: 'undecided' } });
  const html = render(pid, store.summary(pid).questions);
  const text = textOf(html);
  assert.match(text, /Decisions and questions \(11\)/);
  assert.match(text, /Which database\?/);
  assert.match(text, /Extra 8/);
  assert.ok(!text.includes('Nothing is'));
  assert.ok(html.includes(`href="/p/${pid}/decisions?item=${ids[0]}"`));
  assert.ok(html.includes(`href="/p/${pid}/features/${ids[2]}"`));
  assert.match(html, new RegExp(`href="/p/${pid}/needs"[^>]*>Open Needs you<`));
});

test('questions: with nothing waiting the card says so in the words Needs you uses', () => {
  const html = render('p1', []);
  assert.match(textOf(html), /Decisions and questions \(0\).*Nothing is waiting on a decision\./);
  assert.match(html, /href="\/p\/p1\/needs"/);
});

test('questions: the older openQuestions list still holds flagged fields only', () => {
  const { store, pid, ids } = setup();
  assert.deepEqual(store.summary(pid).openQuestions, [{ id: ids[2], kind: 'feature', title: 'Sign in', field: 'Feature name', flag: 'clarify' }]);
});

test('questions: the Dashboard draws the card from the new summary list', () => {
  assert.match(readFileSync(new URL('../web/src/pages-projects.tsx', import.meta.url), 'utf8'), /<QuestionsCard pid=\{project\.id\} items=\{s\.questions\}/);
});
