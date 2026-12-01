import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdFocus, keepTabInside } from '../web/src/panel.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const looks = readFileSync(join(src, 'looks.tsx'), 'utf8');
const viewer = /function Lightbox\([\s\S]*?\n}\n/.exec(looks)![0];

test('picture viewer: uses the shared keyboard rules and builds no Tab wrap of its own', () => {
  assert.match(looks, /import \{[^}]*\bholdFocus\b[^}]*\} from '\.\/panel\.ts'/);
  assert.match(looks, /import \{[^}]*\bkeepTabInside\b[^}]*\} from '\.\/panel\.ts'/);
  assert.match(looks, /import \{[^}]*\btabStops\b[^}]*\} from '\.\/ui\.tsx'/);
  assert.match(viewer, /holdFocus<HTMLElement>\(/);
  assert.match(viewer, /keepTabInside\(e, tabStops\(dialog\.current!\), document\.activeElement\)/);
  assert.ok(!/shiftKey|focusables|\.at\(0\)|\[0\]/.test(viewer), 'the viewer must not wrap Tab itself');
  assert.ok(!/const tabStops|function tabStops/.test(looks), 'use the tabStops from ui.tsx');
});

test('picture viewer: Tab yields to a dialog on top, such as the Delete question', () => {
  assert.match(viewer, /querySelectorAll\('\[aria-modal="true"\]'\)\]\.at\(-1\) !== dialog\.current\) return/);
  assert.match(viewer, /addEventListener\('keydown', h, true\)/);
});

test('picture viewer: still a labelled modal dialog that closes on the backdrop', () => {
  for (const part of ['role="dialog"', 'aria-modal="true"', 'onClick={close}', "e.key === 'Escape'", '!ask']) assert.ok(viewer.includes(part), `viewer lost ${part}`);
});

test('picture viewer: the keyboard goes in on open, wraps both ways, and returns to the picture on close', () => {
  const log: string[] = [];
  const opener = { isConnected: true, focus: () => log.push('opener') };
  const title = { focus: () => log.push('title') };
  const closeBtn = { focus: () => log.push('close') };
  const stops = [title, closeBtn];
  const back = holdFocus<typeof opener>({ contains: () => false, focus: () => title.focus() }, opener);
  assert.deepEqual(log, ['title']);
  assert.equal(keepTabInside({ key: 'Tab', shiftKey: false }, stops, closeBtn), title);
  assert.equal(keepTabInside({ key: 'Tab', shiftKey: true }, stops, title), closeBtn);
  assert.equal(keepTabInside({ key: 'Tab', shiftKey: false }, stops, title), null);
  assert.equal(keepTabInside({ key: 'Tab', shiftKey: false }, stops, opener), title);
  back();
  assert.deepEqual(log, ['title', 'opener']);
});
