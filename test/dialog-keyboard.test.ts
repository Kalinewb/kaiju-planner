import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepTabInside } from '../web/src/panel.ts';

const ui = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'ui.tsx'), 'utf8');
const part = (name: string) => new RegExp(`export function ${name}\\([\\s\\S]*?\\n}\\n`).exec(ui)![0];
const stop = () => ({ focus: () => {} });
const first = stop(), middle = stop(), last = stop();
const all = [first, middle, last];
const tab = { key: 'Tab', shiftKey: false }, back = { key: 'Tab', shiftKey: true };

test('dialog keyboard: Tab on the last element wraps to the first', () => {
  assert.equal(keepTabInside(tab, all, last), first);
  assert.equal(keepTabInside(tab, all, first), null);
  assert.equal(keepTabInside(tab, all, middle), null);
});

test('dialog keyboard: Shift+Tab on the first element wraps to the last', () => {
  assert.equal(keepTabInside(back, all, first), last);
  assert.equal(keepTabInside(back, all, middle), null);
  assert.equal(keepTabInside(back, all, last), null);
});

test('dialog keyboard: focus outside the dialog comes back to the first element', () => {
  for (const e of [tab, back]) for (const outside of [stop(), null]) assert.equal(keepTabInside(e, all, outside), first);
});

test('dialog keyboard: a single element keeps the keyboard, and an empty dialog does nothing', () => {
  for (const e of [tab, back]) {
    assert.equal(keepTabInside(e, [first], first), first);
    assert.equal(keepTabInside(e, [], null), null);
  }
});

test('dialog keyboard: other keys are left alone', () => {
  for (const key of ['Enter', 'Escape', 'ArrowDown', ' ']) assert.equal(keepTabInside({ key, shiftKey: false }, all, last), null);
});

test('dialog keyboard: the question and the side panel both keep Tab inside', () => {
  for (const name of ['Confirm', 'Drawer']) {
    assert.match(part(name), /keepTabInside\(e, tabStops\(/, `${name} lets Tab leave`);
    assert.match(part(name), /e\.preventDefault\(\); next\.focus\(\);/);
    assert.match(part(name), /addEventListener\('keydown', h, true\)/);
  }
});

test('dialog keyboard: only the dialog on top owns Tab', () => {
  // The panel steps aside for anything open over it; a question counts only other questions and boxes, never a panel.
  assert.match(part('Drawer'), /every\(\(m\) => m === panel\.current\)\) \{\s*const next = keepTabInside/);
  assert.match(part('Drawer'), /data-panel role="dialog"/);
  assert.match(part('Confirm'), /:not\(\[data-panel\]\)'\)\]\.at\(-1\) !== dialog\.current\) return;/);
});

test('dialog keyboard: a question remembers where the keyboard was and gives it back', () => {
  assert.match(part('Confirm'), /useState\(\(\) => document\.activeElement/);
  assert.match(part('Confirm'), /useEffect\(\(\) => holdFocus<HTMLElement>\([^\n]*, before\), \[before\]\)/);
});
