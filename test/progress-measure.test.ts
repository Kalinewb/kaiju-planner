// One progress rule (usability review 2026-11-30 #5): completed features out of all features that are not Rejected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { nodeStats } from '../shared/tree.ts';
import { progressText } from '../shared/progress.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const ui: string = '../web/src/ui.tsx';
const { FeatureBar } = await import(ui);

/** A project with one component; every feature and task lives in it. */
function project(featureStatuses: string[], doneTasks = 0) {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'A' } }).id;
  const features = featureStatuses.map((status, i) => {
    const f = store.create({ kind: 'feature', project_id: pid, data: { name: `F${i}`, part_id: part } });
    store.approve(f.id);
    store.setStatus(f.id, status, true);
    return f;
  });
  for (let i = 0; i < doneTasks; i++) {
    const t = store.create({ kind: 'task', project_id: pid, data: { name: `T${i}`, feature_id: features[0].id } });
    store.setStatus(t.id, 'Completed', true);
  }
  const all = (kind: string) => store.list({ project_id: pid, kind });
  return { summary: store.summary(pid), node: nodeStats(all('part'), all('feature'), all('task'), part, true) };
}

test('progress: finished tasks do not make a project with unfinished features complete', () => {
  const { summary, node } = project(['Completed', 'In development', 'Testing'], 4);
  assert.equal(summary.tasksOpen, 0);
  assert.ok(summary.progress < 100);
  assert.equal(summary.progress, 33);
  assert.equal(node.progress, summary.progress);
  assert.deepEqual([node.featuresCompleted, node.features], [summary.featuresCompleted, summary.features]);
});

test('progress: Rejected features are left out', () => {
  const { summary, node } = project(['Completed', 'In development', 'Rejected', 'Rejected']);
  for (const s of [summary, node]) assert.deepEqual([s.featuresCompleted, s.features, s.progress], [1, 2, 50]);
});

test('progress: with no features it is 0 and the screen says "No features yet"', () => {
  for (const statuses of [[], ['Rejected']]) {
    const { summary, node } = project(statuses);
    for (const s of [summary, node]) {
      assert.deepEqual([s.features, s.progress], [0, 0]);
      assert.equal(progressText(s.featuresCompleted, s.features), 'No features yet');
      const html = renderToStaticMarkup(createElement(FeatureBar, { stats: s }));
      assert.match(html, />No features yet</);
      assert.doesNotMatch(html, /progressbar|0%/);
    }
  }
});

test('progress: the words and the bar say the same', () => {
  assert.equal(progressText(3, 8), '3 of 8 features done');
  assert.equal(progressText(0, 1), '0 of 1 feature done');
  const html = renderToStaticMarkup(createElement(FeatureBar, { stats: { features: 8, featuresCompleted: 3, progress: 38 } }));
  assert.match(html, /aria-valuetext="3 of 8 features done"/);
  assert.match(html, /aria-valuenow="38"/);
});
