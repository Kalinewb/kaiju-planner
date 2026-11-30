import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closesPanel, holdFocus } from '../web/src/panel.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const read = (f: string) => readFileSync(join(src, f), 'utf8');
const pages = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx') && f !== 'ui.tsx');
const drawer = /export function Drawer\([\s\S]*?\n}\n/.exec(read('ui.tsx'))![0];

test('side panels: no page builds its own slide-over', () => {
  assert.ok(pages.length > 10);
  for (const file of pages) {
    for (const line of read(file).split('\n')) {
      const has = (c: string) => new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(line);
      // A full-screen layer that pushes its panel to the right, or a panel pinned to the right edge.
      const slideOver = has('fixed') && ((has('inset-0') && has('justify-end')) || (has('inset-y-0') && has('right-0')));
      assert.ok(!slideOver, `${file} builds its own side panel; use Drawer from ui.tsx: ${line.trim().slice(0, 120)}`);
    }
  }
});

test('side panels: tasks, phases, decisions, documents and technical debt open in the shared Drawer', () => {
  assert.equal(read('planning.tsx').match(/<Drawer /g)?.length, 2);
  assert.equal(read('pages-misc.tsx').match(/<Drawer /g)?.length, 1);
});

test('side panels: the Drawer is a labelled modal dialog with a Close button, and uses the keyboard rules', () => {
  for (const part of ['role="dialog"', 'aria-modal="true"', 'aria-label={title}', 'tabIndex={-1}', '>Close</Button>', 'closesPanel(e, panel.current', 'holdFocus<HTMLElement>(panel.current!']) assert.ok(drawer.includes(part), `Drawer lost ${part}`);
  // Listening in the capture phase is what lets it see a question that is about to close.
  assert.match(drawer, /addEventListener\('keydown', h, true\)/);
});

test('side panels: Escape closes the panel and other keys do not', () => {
  const panel = {};
  assert.equal(closesPanel({ key: 'Escape' }, panel, [panel]), true);
  assert.equal(closesPanel({ key: 'Enter' }, panel, [panel]), false);
  assert.equal(closesPanel({ key: 'Escape', repeat: true }, panel, [panel]), false);
  assert.equal(closesPanel({ key: 'Escape', isComposing: true }, panel, [panel]), false);
});

test('side panels: Escape leaves the panel open while a question or search box is over it', () => {
  const panel = {}, question = {};
  assert.equal(closesPanel({ key: 'Escape' }, panel, [panel, question]), false);
  assert.equal(closesPanel({ key: 'Escape' }, panel, [question, panel]), false);
});

test('side panels: the keyboard moves into the panel and goes back when it closes', () => {
  const log: string[] = [];
  const opener = { isConnected: true, focus: () => log.push('opener') };
  const panel = { focus: () => log.push('panel'), contains: (el: unknown) => el === panel };
  holdFocus(panel, opener)();
  assert.deepEqual(log, ['panel', 'opener']);
  // The button that opened it can be gone, for example after deleting its record.
  log.length = 0; opener.isConnected = false;
  holdFocus(panel, opener)();
  assert.deepEqual(log, ['panel']);
});

test('side panels: a field that already has the keyboard inside the panel keeps it', () => {
  let moved = false;
  const field = { focus: () => {} };
  holdFocus({ focus: () => { moved = true; }, contains: (el: unknown) => el === field }, field);
  assert.equal(moved, false);
});
