import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { historyEntries } from '../web/src/history-view.ts';
import { openLinked } from '../web/src/linked-item.ts';
import { createUnsaved } from '../web/src/unsaved.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/palette.tsx';
const { searchPath } = await import(page);
const read = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

/** A project with one record of every kind Search can list, all with the same word in their name. */
function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'Needle project' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Needle part' } });
  const make = (kind: string, part_id = part.id) => store.create({ kind, project_id: pid, data: { name: `Needle ${kind}`, part_id } });
  const ids: Record<string, string> = Object.fromEntries(['feature', 'decision', 'doc', 'debt', 'issue', 'phase', 'qa', 'shot', 'page'].map((k) => [k, make(k).id]));
  // A task needs an approved feature.
  store.approve(ids.feature);
  ids.task = store.create({ kind: 'task', project_id: pid, data: { name: 'Needle task', feature_id: ids.feature } }).id;
  Object.assign(ids, { project: pid, part: part.id });
  const path = (kind: string) => {
    const row = store.list({ q: 'Needle' }).find((e) => e.id === ids[kind]);
    assert.ok(row, `Search finds the ${kind}`);
    return searchPath(row);
  };
  return { store, pid, ids, make, path };
}

test('search: an issue, task, decision, document and debt item open themselves, not only their list', () => {
  const { pid, ids, path } = setup();
  assert.equal(path('issue'), `/p/${pid}/issues?issue=${ids.issue}`);
  assert.equal(path('task'), `/p/${pid}/tasks?item=${ids.task}`);
  assert.equal(path('decision'), `/p/${pid}/decisions?item=${ids.decision}`);
  assert.equal(path('doc'), `/p/${pid}/docs?item=${ids.doc}`);
  assert.equal(path('debt'), `/p/${pid}/debt?item=${ids.debt}`);
});

test('search: other results open the same page as before, and never a broken address', () => {
  const { pid, ids, path, make } = setup();
  assert.equal(path('project'), `/p/${pid}`);
  assert.equal(path('part'), `/p/${pid}/n/${ids.part}`);
  assert.equal(path('feature'), `/p/${pid}/features/${ids.feature}`);
  assert.equal(path('phase'), `/p/${pid}/roadmap?item=${ids.phase}`);
  assert.equal(path('qa'), `/p/${pid}/n/${ids.part}/qa?item=${ids.qa}`);
  assert.equal(path('shot'), `/p/${pid}/n/${ids.part}/looks?item=${ids.shot}`);
  assert.equal(path('page'), `/p/${pid}/n/${ids.part}/design?item=${ids.page}`);
  assert.equal(searchPath(make('page', '')), `/p/${pid}`);
});

test('search: the address is the one the Change History builds', () => {
  const { store, pid, ids, path } = setup();
  const entities = [store.get(pid), ...store.list({ project_id: pid })];
  for (const kind of ['issue', 'task', 'decision', 'doc', 'debt', 'feature', 'part']) {
    const [entry] = historyEntries([{ id: 'h', project_id: pid, entity_id: ids[kind], kind, action: 'edited', summary: 's', actor: 'You', via: '', at: new Date().toISOString() }], entities);
    assert.equal(path(kind), entry.path, kind);
  }
});

test('search: tapping a result and pressing Enter both go to that address', () => {
  const source = read('palette.tsx');
  assert.match(source, /const go = \(e: Entity\) => \{ onClose\(\); nav\(searchPath\(e\)\); \};/);
  assert.match(source, /onClick=\{\(\) => go\(e\)\}/);
  assert.match(source, /e\.key === 'Return'\) && rows\[sel\]\) go\(rows\[sel\]\)/);
});

/** A form in a side panel, and what opening record "b" over it does. */
function pick(openId: string | null, dirty: boolean) {
  const changes = createUnsaved();
  changes.add({ panel: { close() {} }, dirty });
  let shown = false;
  openLinked(openId, 'b', () => { shown = true; }, changes);
  return { changes, shown: () => shown };
}

test('search: the chosen record opens when no panel is open, or replaces one with nothing to lose', () => {
  for (const openId of [null, 'a', 'new']) {
    const r = pick(openId, false);
    assert.equal(r.shown(), true, String(openId));
    assert.equal(r.changes.pending(), null);
  }
});

test('search: replacing a panel with unsaved changes asks first, and keeping them opens nothing', () => {
  for (const openId of ['a', 'new']) {
    const stay = pick(openId, true);
    assert.equal(stay.shown(), false);
    stay.changes.pending()!.stay();
    assert.equal(stay.shown(), false);
    const leave = pick(openId, true);
    leave.changes.pending()!.leave();
    assert.equal(leave.shown(), true);
  }
});

test('search: picking the record already open keeps it, with what was typed', () => {
  const r = pick('b', true);
  assert.equal(r.shown(), false);
  assert.equal(r.changes.pending(), null);
});

test('search: unsaved changes outside a side panel do not hold up opening a record', () => {
  const changes = createUnsaved();
  changes.add({ panel: null, dirty: true });
  assert.equal(changes.mustAsk({ by: 'opening another record' }), false);
});

test('search: each list page opens the linked record, in a fresh panel for that record', () => {
  assert.match(read('planning.tsx'), /useLinkedItem\(tasks\.data, open, setOpen, tasks\.reload\)/);
  assert.match(read('pages-misc.tsx'), /useLinkedItem\(items\.data, open, setOpen, items\.reload\)/);
  assert.match(read('issues.tsx'), /openLinked\(drawer === 'new' \? 'new' : drawer\?\.issue\.id \?\? null, found\.issue\.id,/);
  assert.match(read('issues.tsx'), /useReloadForLink\(linked, !!rows\.data && !found, rows\.reload\)/);
  // Without a key per record, a panel switched to another record would keep the first one's fields.
  assert.match(read('planning.tsx'), /<Drawer key=\{open === 'new' \? 'new' : open\.id\}/);
  assert.match(read('pages-misc.tsx'), /<Drawer key=\{open === 'new' \? 'new' : open\.id\}/);
  assert.match(read('issues.tsx'), /<Drawer key=\{drawer === 'new' \? 'new' : drawer\.issue\.id\}/);
});

test('search: Decisions, Documentation and Technical debt each start fresh, never showing the other list\'s panel', () => {
  for (const kind of ['decision', 'doc', 'debt']) assert.equal(read('App.tsx').match(new RegExp(`<Collection key="${kind}" kind="${kind}" />`, 'g'))?.length, 2, kind);
});
