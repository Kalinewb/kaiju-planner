// QA checklists: a list of checks, each pass / fail / skip / not yet tested.
export type QaState = 'todo' | 'pass' | 'fail' | 'skip';
export interface QaItem { id: string; text: string; state: QaState; note: string }
export interface QaRun { at: string; pass: number; fail: number; skip: number; total: number }
export const QA_STATES: QaState[] = ['todo', 'pass', 'fail', 'skip'];
export const QA_LABEL: Record<QaState, string> = { todo: 'Not tested', pass: 'Pass', fail: 'Fail', skip: 'Skip' };
const uid = () => Math.random().toString(36).slice(2, 9);
export const newItem = (text: string): QaItem => ({ id: uid(), text, state: 'todo', note: '' });
const ownId = (id: unknown) => (typeof id === 'string' ? id.slice(0, 20) : '');
// A check stored without an id (written through the API, say) gets one made from its text, the same every time it is
// read, so that a change which arrives later still finds it. Checks with the same text are numbered in order.
function textId(text: string, taken: Set<string>): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  let n = 0; let id: string;
  do id = `t${(h >>> 0).toString(36)}-${n++}`; while (taken.has(id));
  taken.add(id);
  return id;
}

export function parseItems(json: string | undefined): QaItem[] {
  if (!json || !json.trim()) return [];
  let v: unknown;
  try { v = JSON.parse(json); } catch { throw new Error('The checks are not valid JSON.'); }
  if (!Array.isArray(v)) throw new Error('The checks must be a list.');
  if (v.length > 300) throw new Error('A checklist can have at most 300 checks.');
  const taken = new Set(v.map((raw) => ownId((raw as Partial<QaItem> | null)?.id)));
  return v.map((raw, i) => {
    const r = raw as Partial<QaItem>;
    if (typeof r?.text !== 'string' || !r.text.trim()) throw new Error(`Check ${i + 1} needs some text.`);
    if (r.text.length > 500) throw new Error(`Check ${i + 1} is longer than 500 characters.`);
    const state = QA_STATES.includes(r.state as QaState) ? (r.state as QaState) : 'todo';
    const note = typeof r.note === 'string' ? r.note.slice(0, 1000) : '';
    const text = r.text.trim();
    return { id: ownId(r.id) || textId(text, taken), text, state, note };
  });
}
export function parseRuns(json: string | undefined): QaRun[] {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v.slice(-50) : []; } catch { return []; }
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
