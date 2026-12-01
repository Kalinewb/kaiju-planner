import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageTitle } from '../web/src/page-title.ts';
import { checksFromDesign } from '../shared/qa.ts';

const read = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');

test('screenshots name: the tab title, for a project and for a component, at the same /looks address', () => {
  assert.equal(pageTitle('/p/a/looks', { project: 'My app' }), 'Screenshots · My app · Kaiju Planner');
  assert.equal(pageTitle('/p/a/n/b/looks', { project: 'My app', component: 'Sync' }), 'Screenshots · Sync · My app · Kaiju Planner');
});

test('screenshots name: the check made from a design names the page to compare on', () => {
  assert.deepEqual(checksFromDesign('Main', []), ['Page "Main" looks like the design (compare with its screenshot under Screenshots)']);
});

test('screenshots name: the sidebar and the page heading use it, and old links still open the page', () => {
  assert.match(read('App.tsx'), /<NavLink to=\{`\/p\/\$\{pid\}\/looks`\} className=\{linkCls\}>Screenshots<\/NavLink>/);
  assert.match(read('App.tsx'), /<Route path="looks" element=\{<LooksPage \/>\} \/>/);
  assert.match(read('looks.tsx'), /<PageHeader title="Screenshots"/);
});
