// The import adds "Status according to the import (not applied, unverified): …" to an item's text.
// Before a real status is set it reads as the current (unverified) state. After, it is dated history:
// folded away on screen, labelled in briefs. The stored text is never changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { bulkImport } from '../server/bulk.ts';
import { buildBrief } from '../shared/brief.ts';
import { foldImportNote, splitImportNote, isStartingStatus, IMPORT_NOTE_LEAD } from '../shared/import-note.ts';
import { readSections } from '../shared/readView.ts';
import type { Entity } from '../shared/schema.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} } });
const { EarlierImportNote } = await import('../web/src/import-note.tsx');

const HINT = 'In development, about half done';
const NOTE = `${IMPORT_NOTE_LEAD}${HINT}`;

function imported() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  const opts = { dry_run: false, setStatus: false };
  const first = bulkImport(store, { project_id: pid, parts: [{ name: 'Core', notes: 'Written by hand', status_hint: HINT }], features: [{ name: 'Login', part: 'Core', technical_notes: 'Use sessions', status_hint: HINT }] }, opts);
  assert.equal(first.created.length, 2, JSON.stringify(first));
  // Tasks go only under a feature the owner approved.
  store.approve(store.list({ project_id: pid }).find((e) => e.kind === 'feature')!.id);
  const second = bulkImport(store, { project_id: pid, tasks: [{ name: 'Form', feature: 'Login', status_hint: HINT }] }, opts);
  assert.equal(second.created.length, 1, JSON.stringify(second));
  const get = (kind: string) => store.list({ project_id: pid }).find((e) => e.kind === kind)!;
  return { store, pid, get };
}

test('the note is read as current until a status is set, then as history', () => {
  assert.equal(isStartingStatus('feature', 'Proposed'), true);
  assert.equal(isStartingStatus('part', 'Not started'), true);
  assert.equal(isStartingStatus('task', 'Backlog'), true);
  assert.equal(isStartingStatus('part', 'In development'), false);
  const text = `Use sessions\n\n${NOTE}`;
  assert.deepEqual(foldImportNote('feature', 'Proposed', text), { kept: text, notes: [] });
  assert.deepEqual(foldImportNote('feature', 'Approved', text), { kept: 'Use sessions', notes: [HINT] });
  assert.deepEqual(splitImportNote(NOTE), { kept: '', notes: [HINT] });
  assert.deepEqual(splitImportNote('Nothing imported here'), { kept: 'Nothing imported here', notes: [] });
});

test('the stored text is the same before and after a status is set', () => {
  const { store, get } = imported();
  const before = ['part', 'feature', 'task'].map((k) => get(k).data);
  assert.match(get('part').data.notes, /^Written by hand\n\nStatus according to the import \(not applied, unverified\): In development/);
  store.setStatus(get('part').id, 'In development', true);
  store.setStatus(get('task').id, 'In progress', true);
  const after = ['part', 'feature', 'task'].map((k) => get(k).data);
  assert.deepEqual(after, before);
  assert.equal(get('part').status, 'In development');
});

test('a feature page lists the note as current before a status, and as dated history after', () => {
  const { get } = imported();
  const feature = get('feature');
  const before = readSections('feature', { ...feature, status: 'Proposed' }).details.find((d) => d.key === 'technical_notes')!;
  assert.match(before.text, /Use sessions/); assert.match(before.text, /not applied, unverified/); assert.equal(before.earlier, undefined);
  const after = readSections('feature', { ...feature, status: 'In development' }).details.find((d) => d.key === 'technical_notes')!;
  assert.equal(after.text, 'Use sessions');
  assert.deepEqual(after.earlier, [HINT]); assert.equal(after.earlierOn, feature.created_at);
  // A note and nothing else still shows, as history only.
  const only = readSections('feature', { data: { technical_notes: NOTE }, status: 'Approved', created_at: feature.created_at }).details[0];
  assert.equal(only.text, ''); assert.deepEqual(only.earlier, [HINT]);
});

test('the folded note says it is history, with its date, and stays closed', () => {
  const html = renderToStaticMarkup(createElement(EarlierImportNote, { notes: [HINT], on: '2026-03-04 10:00:00' }));
  assert.match(html, /^<details/); assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(html, /Earlier note from the import/); assert.match(html, /It is history/); assert.match(html, /about half done/);
  assert.doesNotMatch(html, /not applied, unverified/);
  assert.equal(renderToStaticMarkup(createElement(EarlierImportNote, { notes: [] })), '');
});

function brief(store: Store, pid: string, status: string, target: 'feature' | 'task') {
  const all = store.list({ project_id: pid });
  const withStatus = (e: Entity) => ({ ...e, status });
  const features = all.filter((e) => e.kind === 'feature').map((e) => (target === 'feature' ? withStatus(e) : e));
  const tasks = all.filter((e) => e.kind === 'task').map((e) => (target === 'task' ? withStatus(e) : e));
  const t = target === 'feature' ? features[0] : tasks[0];
  return buildBrief({ project: store.get(pid), target: t, parts: all.filter((e) => e.kind === 'part'), features, tasks, decisions: [], links: [] }).markdown;
}

test('a brief gives the note as the current state before a status, and as labelled history after', () => {
  const { store, pid } = imported();
  const early = brief(store, pid, 'Proposed', 'feature');
  assert.match(early, /Technical notes \(not approved as requirements\): Use sessions\n\nStatus according to the import/);
  assert.doesNotMatch(early, /Older note from the import/);
  const late = brief(store, pid, 'In development', 'feature');
  assert.match(late, /Technical notes \(not approved as requirements\): Use sessions\n/);
  assert.doesNotMatch(late, /Use sessions\n\nStatus according to the import/);
  assert.match(late, /Older note from the import, dated \d{4}-\d\d-\d\d \(history, not the current state; the status is now "In development"\): In development, about half done/);
});

test('a task in a brief keeps a note that is only the import note, as history after a status', () => {
  const { store, pid } = imported();
  const early = brief(store, pid, 'Backlog', 'task');
  assert.match(early, /Technical notes \([^)]*\): Status according to the import \(not applied, unverified\)/);
  const late = brief(store, pid, 'In progress', 'task');
  assert.doesNotMatch(late, /Technical notes \(/);
  assert.match(late, /Older note from the import, dated \d{4}-\d\d-\d\d \(history, not the current state; the status is now "In progress"\)/);
});
