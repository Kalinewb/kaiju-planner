import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MD_REM, PHONE_QUERY, menuAttrs, menuTab } from '../web/src/phone-menu.ts';

const stop = () => ({ focus() {} });
const [a, b, c] = [stop(), stop(), stop()];
const on = { open: true, phone: true, covered: false };

test('the menu is a modal dialog named Menu only while it is open on a phone', () => {
  assert.deepEqual(menuAttrs(true, true), { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu' });
  assert.deepEqual(menuAttrs(false, true), {});
  assert.deepEqual(menuAttrs(true, false), {});
  assert.deepEqual(menuAttrs(false, false), {});
});

test('Tab from the last stop wraps to the first, Shift+Tab from the first wraps to the last', () => {
  assert.equal(menuTab({ key: 'Tab', shiftKey: false }, on, [a, b, c], c), a);
  assert.equal(menuTab({ key: 'Tab', shiftKey: true }, on, [a, b, c], a), c);
  assert.equal(menuTab({ key: 'Tab', shiftKey: false }, on, [a, b, c], a), null);
  assert.equal(menuTab({ key: 'Tab', shiftKey: true }, on, [a, b, c], c), null);
  assert.equal(menuTab({ key: 'Tab', shiftKey: false }, on, [a, b, c], {}), a, 'from outside, Tab comes in');
});

test('nothing applies when the menu is closed, on a desktop, or under a question', () => {
  const e = { key: 'Tab', shiftKey: false };
  assert.equal(menuTab(e, { ...on, open: false }, [a, b, c], c), null);
  assert.equal(menuTab(e, { ...on, phone: false }, [a, b, c], c), null);
  assert.equal(menuTab(e, { ...on, covered: true }, [a, b, c], c), null);
  assert.equal(menuTab({ key: 'Enter', shiftKey: false }, on, [a, b, c], c), null);
});

test('the phone query is the exact complement of the md breakpoint, so no width falls between them', () => {
  assert.equal(MD_REM, 48);
  assert.equal(PHONE_QUERY, '(width < 48rem)');
  const css = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'styles.css'), 'utf8');
  // If the theme ever sets its own md, this test must be revisited.
  assert.doesNotMatch(css, /--breakpoint-md/);
});

test('App.tsx wires the menu: attributes, the Tab check and the ui.tsx ordering', () => {
  const app = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'App.tsx'), 'utf8');
  const ui = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'ui.tsx'), 'utf8');
  assert.match(app, /\{\.\.\.menuAttrs\(open, phone\)\}/);
  assert.match(app, /menuTab\(e, \{ open, phone, covered \}/);
  assert.match(app, /e\.key === 'Escape'\) closeMenu\(\)/);
  assert.match(ui, /\[aria-modal="true"\]:not\(\[data-menu\]\)/, 'a panel is not blocked by the open menu');
});
