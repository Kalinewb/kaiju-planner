// What Search looks through. One place, so the server's search and any list filter match the same way.
import { KINDS } from './schema.ts';
import { ELEMENT_BY_TYPE } from './uikit.ts';

/** Comma-separated list props that hold words a person wrote (not button kinds, page names or numbers). */
const WRITTEN_LISTS: Record<string, string[]> = {
  row: ['chips', 'buttons'],
  buttons: ['labels'],
  selector: ['options'], dropdown: ['options'], tabs: ['options'], sidenav: ['options'], state: ['options'], multipick: ['options'],
  tiles: ['items'],
};

const fold = (s: string) => s.toLowerCase();
const parseList = (json: unknown): unknown[] => {
  if (typeof json !== 'string' || !json.trim()) return [];
  try { const v = JSON.parse(json); return Array.isArray(v) ? v : []; } catch { return []; }
};

/** The words written on a screen page's elements: property values only, never types, ids or kinds. */
function pageWords(elementsJson: unknown): string[] {
  const out: string[] = [];
  for (const raw of parseList(elementsJson)) {
    const el = raw as { type?: unknown; props?: Record<string, unknown> } | null;
    const def = typeof el?.type === 'string' ? ELEMENT_BY_TYPE[el.type] : undefined;
    if (!def || !el?.props || typeof el.props !== 'object') continue;
    const lists = WRITTEN_LISTS[def.type] ?? [];
    for (const p of def.props) {
      const v = el.props[p.key];
      if (typeof v !== 'string') continue;
      if (p.type === 'text') out.push(v);
      else if (p.type === 'options' && lists.includes(p.key)) {
        // Stat tiles are "name:value": only the name is written text.
        for (const part of v.split(',')) out.push(def.type === 'tiles' ? part.split(':')[0] : part);
      }
    }
  }
  return out;
}

/** The words written on a QA checklist: each check's text and note, never its state. */
function checkWords(itemsJson: unknown): string[] {
  const out: string[] = [];
  for (const raw of parseList(itemsJson)) {
    const c = raw as { text?: unknown; note?: unknown } | null;
    if (typeof c?.text === 'string') out.push(c.text);
    if (typeof c?.note === 'string') out.push(c.note);
  }
  return out;
}

/**
 * True when every word of `q` (split on white space, in any order) appears, ignoring capitals (also in non-ASCII
 * letters), somewhere in the record's title, in a visible field that is not a reference, in a QA check's text or note,
 * or in the words on a screen page's elements. Words may be found in different places. Every character in a word is
 * taken literally. Keys, ids, the image file, element types and check states are never searched.
 */
export function matchesSearch(e: { kind: string; title: string; data: Record<string, string> }, q: string): boolean {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const texts: string[] = [];
  const add = (s: unknown) => { if (typeof s === 'string') texts.push(fold(s)); };
  add(e.title);
  const def = KINDS[e.kind];
  if (def) {
    for (const f of def.fields) {
      if (f.hidden || f.type === 'ref') continue;
      add(e.data[f.key]);
    }
  }
  if (e.kind === 'qa') checkWords(e.data.items).forEach(add);
  if (e.kind === 'page') pageWords(e.data.elements).forEach(add);
  return words.every((w) => texts.some((t) => t.includes(w)));
}
