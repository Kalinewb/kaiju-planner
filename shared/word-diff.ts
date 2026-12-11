// What was edited since a record was approved, word by word. Pure: it only compares text and changes nothing.
import { kindDef } from './schema.ts';

export type DiffPart = { op: 'same' | 'add' | 'del'; text: string };
/** The parts in reading order, or why a word-by-word view would not help: show the two texts instead. */
export type WordDiff = DiffPart[] | { tooLong: true } | { rewritten: true };

/** Words before × words after. Above this the comparison would be slow on a phone. */
const MAX_CELLS = 250_000;

type Word = { space: string; word: string };
const words = (s: string): Word[] => Array.from(s.matchAll(/(\s*)(\S+)/g), (m) => ({ space: m[1], word: m[2] }));
const run = (list: Word[]) => list.map((w, i) => (i ? w.space : '') + w.word).join('');

/** Compares word by word. Any run of spaces or line breaks counts as the same, so re-wrapped lines are no change. */
export function diffWords(before: string, after: string): WordDiff {
  const a = words(before); const b = words(after);
  if (a.length === b.length && a.every((w, i) => w.word === b[i].word)) return b.length ? [{ op: 'same', text: after }] : [];
  if (a.length * b.length > MAX_CELLS) return { tooLong: true };

  // Longest common subsequence: at(i, j) is how many words a from i and b from j have in common, in order.
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number) => table[i * width + j];
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i * width + j] = a[i].word === b[j].word ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  // More than half the words changed: marks all over the text would be harder to read than the two texts.
  if (a.length && b.length && (Math.max(a.length, b.length) - at(0, 0)) * 2 > Math.max(a.length, b.length)) return { rewritten: true };

  const parts: DiffPart[] = [];
  const put = (op: DiffPart['op'], text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last?.op === op) last.text += text; else parts.push({ op, text });
  };
  let dels: Word[] = []; let adds: Word[] = [];
  // The words that differ between two shared words: what was there, then what is there now.
  const flush = () => {
    if (!dels.length && !adds.length) return;
    // The space before them is not marked, so no line or highlight starts on a blank.
    put('same', (adds[0] ?? dels[0]).space);
    put('del', run(dels));
    if (dels.length && adds.length) put('same', ' ');
    put('add', run(adds));
    dels = []; adds = [];
  };
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i].word === b[j].word) {
      flush();
      // A word that is now first has no space before it, but removed words may stand in front of it here.
      put('same', (b[j].space || (parts.length ? a[i].space || ' ' : '')) + b[j].word);
      i++; j++;
    } else if (j >= b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1))) dels.push(a[i++]);
    else adds.push(b[j++]);
  }
  flush();
  return parts;
}

export interface Change {
  key: string;
  label: string;
  /** 'value' is a choice, a date or a link to another record. 'hidden' is machine data, which is never shown. */
  type: 'text' | 'value' | 'hidden';
  before: string;
  after: string;
  /** For text that can be marked word by word. Without it, show `before` and `after` whole. */
  parts?: DiffPart[];
}

/** The fields that differ from the approved version, in the order the form has them. */
export function approvedChanges(kind: string, approved: Record<string, string>, data: Record<string, string>): Change[] {
  return (kindDef(kind)?.fields ?? []).flatMap((f): Change[] => {
    const before = approved[f.key] ?? ''; const after = data[f.key] ?? '';
    if (f.key === 'origin' || before === after) return [];
    const change = { key: f.key, label: f.label, before, after };
    if (f.hidden) return [{ ...change, type: 'hidden' }];
    // A key ending in _id holds an id, also where the form calls it text.
    if (f.type === 'select' || f.type === 'ref' || f.type === 'date' || f.key.endsWith('_id')) return [{ ...change, type: 'value' }];
    const parts = diffWords(before, after);
    if (!Array.isArray(parts)) return [{ ...change, type: 'text' }];
    // Only spaces or line breaks differ: nothing to read.
    return parts.every((p) => p.op === 'same') ? [] : [{ ...change, type: 'text', parts }];
  });
}
