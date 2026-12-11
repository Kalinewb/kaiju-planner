import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { headerTitle, searchShortcut } from '../web/src/phone-header.ts';

const app = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
const between = (from: string, to: string) => {
  const a = app.indexOf(from); const b = app.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `App.tsx has no ${from} … ${to}`);
  return app.slice(a, b);
};
const header = between('<header', '</header>');
const menu = between('<aside', '</aside>');
/** The one line of `text` that contains `needle`. */
function line(text: string, needle: string): string {
  const found = text.split('\n').filter((l) => l.includes(needle));
  assert.equal(found.length, 1, `expected one line with ${needle}`);
  return found[0];
}
const has = (l: string, ...classes: string[]) => {
  const used = [...l.matchAll(/className="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));
  for (const c of classes) assert.ok(used.includes(c), `missing ${c} in: ${l.trim().slice(0, 140)}`);
};

test('search shortcut: Apple devices get the Command key', () => {
  assert.equal(searchShortcut('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), '⌘ K');
  assert.equal(searchShortcut('iPad', ''), '⌘ K');
  assert.equal(searchShortcut('', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'), '⌘ K');
});

test('search shortcut: Windows, Linux, Android and unknown systems get Ctrl', () => {
  assert.equal(searchShortcut('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Ctrl K');
  assert.equal(searchShortcut('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)'), 'Ctrl K');
  assert.equal(searchShortcut('Linux armv8l', 'Mozilla/5.0 (Linux; Android 15; Pixel 9)'), 'Ctrl K');
  assert.equal(searchShortcut('', ''), 'Ctrl K');
});

test('phone title: pages outside a project show the page name', () => {
  assert.equal(headerTitle('/'), 'Overview');
  assert.equal(headerTitle('/projects'), 'My projects');
  assert.equal(headerTitle('/projects/new'), 'New project');
  assert.equal(headerTitle('/settings/'), 'Settings');
  assert.equal(headerTitle('/trash'), 'Trash');
  assert.equal(headerTitle('/nowhere'), 'Kaiju Planner');
});

test('phone title: inside a project it shows the project name, never an id', () => {
  assert.equal(headerTitle('/p/abc-123', 'Garden app'), 'Garden app');
  assert.equal(headerTitle('/p/abc-123/n/def/tasks', 'Garden app'), 'Garden app');
  assert.equal(headerTitle('/p/abc-123/tasks'), 'Project');
  assert.equal(headerTitle('/p/abc-123', '  '), 'Untitled');
});

test('phone header: one row that never wraps a label', () => {
  const open = line(header, '<header');
  has(open, 'flex', 'whitespace-nowrap');
  assert.doesNotMatch(open, /flex-wrap|flex-col/);
  has(line(header, '<Link to='), 'md:hidden', 'min-w-0', 'flex-1', 'min-h-11');
});

test('phone header: the title shows below 768px, where the side menu is hidden, and never from md', () => {
  const titles = header.split('\n').filter((l) => l.includes('title={title}'));
  assert.equal(titles.length, 2, 'expected the title inside and outside a project');
  for (const l of titles) {
    has(l, 'md:hidden', 'min-w-0', 'flex-1');
    // Nothing else may hide it on a narrower screen.
    assert.doesNotMatch(l, /[" ](sm:|max-sm:|max-md:)?hidden[" ]/, l.trim());
  }
});

test('phone header: menu and search are named 44px icon buttons whose words only show on wider screens', () => {
  for (const label of ['aria-label="Open menu"', 'aria-label="Search everything"']) has(line(header, label), 'max-sm:h-11', 'max-sm:w-11');
  has(line(header, 'aria-label="Open menu"'), 'md:hidden', 'max-sm:hidden');
  has(line(header, '>Search</span>'), 'max-sm:hidden');
});

test('phone header: the keyboard hint is hidden on touch devices and follows the platform', () => {
  const hint = line(header, '<kbd');
  has(hint, 'pointer-coarse:hidden', 'max-sm:hidden');
  assert.match(hint, /searchShortcut\(navigator\.platform, navigator\.userAgent\)/);
  assert.doesNotMatch(app, /Ctrl K/);
});

test('phone header: Quick add, Dark mode and Log out move into the menu, and desktop keeps them', () => {
  has(line(header, '＋ Quick add'), 'max-sm:hidden');
  has(line(header, '<div className="flex items-center gap-1'), 'max-sm:hidden');
  assert.match(header, /theme\.flip/);
  assert.match(header, /onClick=\{logOut\}/);
  has(line(menu, '＋ Quick add'), 'sm:hidden', 'min-h-11');
  has(line(menu, '<div className="mt-auto'), 'sm:hidden');
  has(line(menu, 'onClick={theme.flip}'), 'min-h-11');
  has(line(menu, '>Log out<'), 'min-h-11');
});

test('phone menu: has a 44px close button and closes with Escape', () => {
  const close = line(menu, 'aria-label="Close menu"');
  has(close, 'h-11', 'w-11', 'md:hidden');
  assert.match(close, /onClick=\{closeMenu\}/);
  assert.match(app, /e\.key === 'Escape'\) closeMenu\(\)/);
});

test('phone header: Quick add is a 44px button in the top bar', () => {
  // Whole class names: "max-sm:hidden" on the desktop button must not count as "sm:hidden".
  const found = header.split('\n').filter((l) => l.includes('aria-label="Quick add an idea, issue or task"') && /[" ]sm:hidden[" ]/.test(l));
  assert.equal(found.length, 1, 'expected one phone Quick add button in the header');
  has(found[0], 'h-11', 'w-11', 'shrink-0');
  assert.match(found[0], /onClick=\{quickAdd\}/);
  assert.match(found[0], /\{pid && </);
});
