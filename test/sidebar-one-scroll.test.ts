import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Entity } from '../shared/schema.ts';
import { branchesOpenFor, isBranchOpen, openComponentId } from '../web/src/sidebar-tree.ts';

const read = (f: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', f), 'utf8');
const app = read('App.tsx');
const structure = read('structure.tsx');
const part = (id: string, parent?: string) => ({ id, kind: 'part', title: id, data: parent ? { parent_id: parent } : {} }) as unknown as Entity;
// a > b > c, a > d, e > f
const parts = [part('a'), part('b', 'a'), part('c', 'b'), part('d', 'a'), part('e'), part('f', 'e')];

test('the sidebar is the only scroll area: the tree has no box with its own scrollbar', () => {
  const aside = app.slice(app.indexOf('<aside'), app.indexOf('</aside>'));
  assert.match(aside.split('\n')[0], /overflow-y-auto/, 'the sidebar itself scrolls');
  assert.doesNotMatch(aside, /max-h-\[/, 'no height limit inside the sidebar');
  assert.equal((aside.match(/overflow-y-auto/g) ?? []).length, 1, 'only the sidebar has overflow-y-auto');
  assert.doesNotMatch(aside, /overscroll-contain/);
  const tree = structure.slice(structure.indexOf('export function SidebarTree'));
  assert.doesNotMatch(tree, /overflow-(y-)?(auto|scroll)|max-h-/, 'the tree draws no scroll area');
});

test('every link below the tree is still in the sidebar, which scrolls on phones and desktops', () => {
  const aside = app.slice(app.indexOf('<aside'), app.indexOf('</aside>'));
  const after = aside.slice(aside.indexOf('<SidebarTree'));
  for (const w of ['Project Definition', 'Whole project', 'Features', 'Roadmap', 'Technical Debt', 'Change History', 'Planning Assistant', 'Log out']) assert.ok(after.includes(w), `${w} comes after the tree`);
  const open = aside.split('\n')[0];
  for (const c of ['fixed', 'inset-y-0', 'overflow-y-auto', 'md:h-screen']) assert.ok(open.split(/[\s"']+/).includes(c), `sidebar has ${c}`);
});

test('the component address is found, and only that one', () => {
  assert.equal(openComponentId('/p/p1/n/c1'), 'c1');
  assert.equal(openComponentId('/p/p1/n/c1/features/f9'), 'c1');
  assert.equal(openComponentId('/p/p1/structure'), undefined);
  assert.equal(openComponentId('/p/p1'), undefined);
  assert.equal(openComponentId('/'), undefined);
});

test('branches without the open component start folded; its path and its own parts start open', () => {
  assert.deepEqual([...branchesOpenFor(parts, 'c')].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...branchesOpenFor(parts, 'd')].sort(), ['a', 'd']);
  assert.deepEqual([...branchesOpenFor(parts, 'f')].sort(), ['e', 'f']);
  assert.deepEqual([...branchesOpenFor(parts, undefined)], [], 'nothing open: every branch folded');
  assert.deepEqual([...branchesOpenFor(parts, 'gone')], [], 'an unknown component opens nothing');
});

test('what the person folds or unfolds wins over the starting state', () => {
  const start = branchesOpenFor(parts, 'c');
  assert.equal(isBranchOpen('a', new Map(), start), true);
  assert.equal(isBranchOpen('e', new Map(), start), false);
  assert.equal(isBranchOpen('a', new Map([['a', false]]), start), false);
  assert.equal(isBranchOpen('e', new Map([['e', true]]), start), true);
});

test('the open component is kept in view by the sidebar, and again when the phone menu opens', () => {
  const tree = structure.slice(structure.indexOf('export function SidebarTree'));
  assert.match(tree, /aria-current="page"[^;]*scrollIntoView\(\{ block: 'nearest' \}\)/);
  assert.match(tree, /\[loc\.pathname, parts\.data, menuOpen\]/);
  assert.match(app, /<SidebarTree pid=\{pid\} menuOpen=\{open\} \/>/);
});

test('fold buttons stay 44 px high on touch screens and say what they do', () => {
  const tree = structure.slice(structure.indexOf('export function SidebarTree'));
  assert.match(tree, /pointer-coarse:min-h-11 pointer-coarse:min-w-11/);
  assert.match(tree, /`Expand \$\{n\.part\.title\}` : `Collapse \$\{n\.part\.title\}`/);
});
