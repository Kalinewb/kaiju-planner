// QA checklists: a list of checks, each pass / fail / skip / not yet tested.
import { QA_STATES, parseItems } from './qa-items.ts';
import type { QaItem, QaState } from './qa-items.ts';
export { QA_STATES, parseItems };
export type { QaItem, QaState };
export interface QaRun { at: string; pass: number; fail: number; skip: number; total: number }
export const QA_LABEL: Record<QaState, string> = { todo: 'Not tested', pass: 'Pass', fail: 'Fail', skip: 'Skip' };
const uid = () => Math.random().toString(36).slice(2, 9);
export const newItem = (text: string): QaItem => ({ id: uid(), text, state: 'todo', note: '' });
/** The longest a check can be (the server refuses more; see parseItems). */
export const MAX_CHECK_LENGTH = 500;
/**
 * Splits a text that is too long for one check into several of at most 500 characters, breaking at a space where it
 * can, and inside a word (never inside a surrogate pair) only when one word is longer than that. Every word stays, in
 * order. A text that fits is returned as it is. Used for checks made from a template; typed checks are still refused.
 */
export function splitLongCheck(text: string, max: number = MAX_CHECK_LENGTH): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = max;
    while (cut > 0 && !/\s/.test(rest[cut])) cut--; // rest[cut] is the space the part ends before
    if (cut <= 0) {
      cut = max; // one word longer than a check: cut inside it
      const last = rest.charCodeAt(cut - 1);
      if (last >= 0xd800 && last <= 0xdbff) cut--; // do not part a pair of characters that make one
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
export function parseRuns(json: string | undefined): QaRun[] {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v.slice(-50) : []; } catch { return []; }
}
/** One QA run in plain words, such as "3 passed, 1 failed, 2 skipped, of 6 checks"; parts that are 0 are left out. */
export function runWords(r: { pass: number; fail: number; skip: number; total: number }): string {
  const parts = [[r.pass, 'passed'], [r.fail, 'failed'], [r.skip, 'skipped']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`);
  parts.push(`of ${r.total} ${r.total === 1 ? 'check' : 'checks'}`);
  return parts.join(', ');
}
/** Words for an empty checklist in the list. Not "No checks yet": the open checklist's own empty line already says that. */
export const NO_CHECKS_WORDS = 'No checks added yet';
/**
 * One checklist's results in plain words, for the checklist list, such as "2 passed, 1 failed, 1 skipped, 3 not tested, of 7 checks".
 * Parts that are 0 are left out; every check is counted once, so the numbers add up to the total.
 */
export function listWords(t: { pass: number; fail: number; skip: number; total: number }): string {
  if (!t.total) return NO_CHECKS_WORDS;
  const todo = Math.max(0, t.total - t.pass - t.fail - t.skip); // a check with any other result is not tested yet
  const parts = ([[t.pass, 'passed'], [t.fail, 'failed'], [t.skip, 'skipped'], [todo, 'not tested']] as const).filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  parts.push(`of ${t.total} ${t.total === 1 ? 'check' : 'checks'}`);
  return parts.join(', ');
}
export const tally = (items: QaItem[]) => ({
  pass: items.filter((i) => i.state === 'pass').length, fail: items.filter((i) => i.state === 'fail').length,
  skip: items.filter((i) => i.state === 'skip').length, todo: items.filter((i) => i.state === 'todo').length, total: items.length,
});

import { ELEMENT_BY_TYPE, conditionText, splitOptions } from './uikit.ts';
import type { El } from './uikit.ts';

/** Ready-made checks for the elements of one designed page, so a checklist can start from the design. */
export function checksFromDesign(pageName: string, els: El[], nameOfPage: (v: string) => string = (v) => v): string[] {
  const out: string[] = [`Page "${pageName}" looks like the design (compare with its screenshot under Screenshots)`];
  for (const el of els) {
    const p = el.props; const name = p.label || p.title || p.text || ELEMENT_BY_TYPE[el.type]?.label || el.type;
    const where = `${pageName} > ${name}`;
    switch (el.type) {
      case 'selector': out.push(`${where}: choosing each of ${splitOptions(p.options).join(', ')} makes only that one active`); break;
      case 'switch': out.push(`${where}: turns on and off, and the change sticks`); break;
      case 'stepper': out.push(`${where}: stays between ${p.from} and ${p.to}`); break;
      case 'slider': out.push(`${where}: moves across its range and shows the value`); break;
      case 'dropdown': out.push(`${where}: opens${p.inline === 'true' ? ' a list under the row' : ''}, picks one of ${splitOptions(p.options).join(', ')}, closes with Esc`); break;
      case 'field': out.push(`${where}: Enter saves, Esc reverts an unsaved change`); break;
      case 'button': out.push(`${where}: does what "${p.label}" says${p.opens ? ` and opens "${nameOfPage(p.opens)}"` : ''}`); break;
      case 'buttons': out.push(`${where}: each button does what its label says`); break;
      case 'row': if (p.toggle && p.toggle !== 'none') out.push(`${where}: the switch turns on and off and the change sticks`); if (p.buttons) out.push(`${where}: each of ${splitOptions(p.buttons).join(', ')} does what its label says`); if (p.clickable === 'true') out.push(`${where}: Enter, Space and a click all activate it${p.opens ? ` and open "${nameOfPage(p.opens)}"` : ''}`); break;
      case 'notice': case 'toast': out.push(`${where}: appears when it should and reads correctly`); break;
      case 'tabs': case 'sidenav': out.push(`${where}: choosing each of ${splitOptions(p.options).join(', ')} shows only that one's content`); break;
      case 'multipick': out.push(`${where}: opens its list, each of ${splitOptions(p.options).join(', ')} ticks on and off, and the row shows what is picked`); break;
      case 'keybind': out.push(`${where}: pressing it records a new combination, Esc cancels, and a clash names the other use`); break;
      case 'section': if (p.fold && p.fold !== 'no') out.push(`${where}: folds open and closed and hides what is under it`); break;
      case 'disclosure': out.push(`${where}: opens and closes, and the text inside reads correctly`); break;
      case 'state': out.push(`${where}: each of ${splitOptions(p.options).join(', ')} shows the right elements and hides the others`); break;
      case 'card': if (p.toggle && p.toggle !== 'none') out.push(`${where}: the switch turns on and off and the change sticks`); break;
      case 'header': if (p.master && p.master !== 'none') out.push(`${where}: the master switch turns the whole thing on and off`); break;
      case 'confirm': out.push(`${where}: Cancel and Esc do nothing, Confirm does the action`); break;
      default: break;
    }
    const cond = conditionText(el, els);
    if (cond) out.push(`${where}: shown only if ${cond}, and hidden otherwise`);
  }
  return out;
}

/** A check taken out of a list, with the place it had. */
export interface RemovedCheck { item: QaItem; index: number }

/** The list without one check, and what is needed to put it back; nothing if there is no such check. */
export function removeCheck(items: QaItem[], id: string): { items: QaItem[]; removed: RemovedCheck } | undefined {
  const index = items.findIndex((i) => i.id === id);
  if (index < 0) return;
  return { items: items.filter((_, n) => n !== index), removed: { item: items[index], index } };
}

/** The list with a removed check back at its old place (or last, if the list has become shorter). Already there: unchanged. */
export function restoreCheck(items: QaItem[], removed: RemovedCheck): QaItem[] {
  if (items.some((i) => i.id === removed.item.id)) return items;
  const next = [...items];
  next.splice(Math.min(removed.index, next.length), 0, { ...removed.item });
  return next;
}
