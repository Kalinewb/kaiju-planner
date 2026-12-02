import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { historyEntries } from '../web/src/history-view.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/needs.tsx';
const { needsPath } = await import(page);

/** A project with one flagged record of every kind that Needs you can list. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' }, flags: { name: 'clarify' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' }, flags: { name: 'clarify' } });
  const make = (kind: string) => store.create({ kind, project_id: pid, data: { name: kind, part_id: part.id }, flags: { name: 'clarify' } });
  const ids = Object.fromEntries(['feature', 'decision', 'doc', 'debt', 'issue', 'phase', 'qa', 'shot', 'page'].map((k) => [k, make(k).id]));
  // A task needs an approved feature.
  store.approve(ids.feature);
  ids.task = store.create({ kind: 'task', project_id: pid, data: { name: 'task', feature_id: ids.feature }, flags: { name: 'clarify' } }).id;
  Object.assign(ids, { project: pid, part: part.id });
  const listed = store.attention(pid).decide;
  const path = (kind: string) => {
    const row = listed.find((d) => d.id === ids[kind]);
    assert.ok(row, `Needs you lists the ${kind}`);
    return needsPath(pid, row);
  };
  return { store, pid, ids, path };
}

test('needs you: a decision, task, doc and debt item open on their own list page', () => {
  const { pid, ids, path } = setup();
  assert.equal(path('decision'), `/p/${pid}/decisions?item=${ids.decision}`);
  assert.equal(path('task'), `/p/${pid}/tasks?item=${ids.task}`);
  assert.equal(path('doc'), `/p/${pid}/docs?item=${ids.doc}`);
  assert.equal(path('debt'), `/p/${pid}/debt?item=${ids.debt}`);
});

test('needs you: issue, feature, component and project links are unchanged', () => {
  const { pid, ids, path } = setup();
  assert.equal(path('issue'), `/p/${pid}/issues?issue=${ids.issue}`);
  assert.equal(path('feature'), `/p/${pid}/features/${ids.feature}`);
  assert.equal(path('part'), `/p/${pid}/n/${ids.part}`);
  assert.equal(path('project'), `/p/${pid}/definition`);
});

test('needs you: other flagged records open the page they are on, never a broken address', () => {
  const { pid, ids, path } = setup();
  assert.equal(path('phase'), `/p/${pid}/roadmap?item=${ids.phase}`);
  assert.equal(path('qa'), `/p/${pid}/n/${ids.part}/qa?item=${ids.qa}`);
  assert.equal(path('shot'), `/p/${pid}/n/${ids.part}/looks?item=${ids.shot}`);
  assert.equal(path('page'), `/p/${pid}/n/${ids.part}/design?item=${ids.page}`);
  assert.equal(needsPath(pid, { id: 'g', kind: 'page', part_id: '' }), `/p/${pid}`);
});

test('needs you: the Change History builds the same address for every record', () => {
  const { store, pid, ids, path } = setup();
  const entities = [store.get(pid), ...store.list({ project_id: pid })];
  for (const [kind, id] of Object.entries(ids)) {
    const [entry] = historyEntries([{ id: 'h', project_id: pid, entity_id: id, kind, action: 'edited', summary: 's', actor: 'You', via: '', at: new Date().toISOString() }], entities);
    assert.equal(entry.path, path(kind), kind);
  }
});

test('needs you: every list on the page uses this address', () => {
  const source = readFileSync(new URL('../web/src/needs.tsx', import.meta.url), 'utf8');
  assert.match(source, /const pathOf = \(it: AttentionItem\) => needsPath\(project\.id, it\);/);
  assert.equal(source.match(/to=\{pathOf\(d\)\}/g)?.length, 2);
  assert.match(source, /<RetestList items=\{a\.retest\} to=\{pathOf\}/);
});
