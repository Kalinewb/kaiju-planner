import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageTitle } from '../web/src/page-title.ts';

const read = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('test checklists name: the tab title, for a project and for a component, at the same /qa address', () => {
  assert.equal(pageTitle('/p/a/qa', { project: 'My app' }), 'Test checklists · My app · Kaiju Planner');
  assert.equal(pageTitle('/p/a/n/b/qa', { project: 'My app', component: 'Sync' }), 'Test checklists · Sync · My app · Kaiju Planner');
  assert.equal(pageTitle('/p/a/qa'), 'Test checklists · Kaiju Planner');
});

test('test checklists name: the sidebar link and the page heading use it, and the /qa address still works', () => {
  assert.match(read('App.tsx'), /<NavLink to=\{`\/p\/\$\{pid\}\/qa`\} className=\{linkCls\}>Test checklists<\/NavLink>/);
  assert.match(read('App.tsx'), /<Route path="qa" element=\{<QaPage \/>\} \/>/);
  assert.match(read('qa.tsx'), /<PageHeader title="Test checklists"/);
});

test('test checklists name: the component tab uses it and still goes to /qa', () => {
  assert.match(read('structure.tsx'), /tab\('\/qa', 'Test checklists'/);
});

test('test checklists name: no screen text calls the page "QA" any more', () => {
  assert.doesNotMatch(read('App.tsx'), />QA</);
  assert.doesNotMatch(read('qa.tsx'), /title="QA"/);
  assert.doesNotMatch(read('structure.tsx'), /tab\('\/qa', 'QA'/);
  assert.doesNotMatch(read('page-title.ts'), /qa: 'QA'/);
  assert.doesNotMatch(read('page-saves.ts'), /on the QA page/);
});
