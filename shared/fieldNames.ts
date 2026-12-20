// Which field names in a request a record does not have, and which real one was probably meant. The planner saves
// only the fields it knows, so these are said back to whoever sent them instead of the text vanishing without a word.
import { KINDS } from './schema.ts';
import type { Field } from './schema.ts';

export interface IgnoredField { field: string; did_you_mean?: string }

// Real fields that a token cannot write, so pointing someone to them would lose the text a second time.
const NEVER_SUGGEST = ['original_input', 'origin', 'issue_id']; // issue_id: a hidden link that kaiju_get_schema does not list

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** How many single-letter slips (added, missing, wrong, or two swapped) turn one word into the other. */
function slips(a: string, b: string): number {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let n = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) n = Math.min(n, rows[i - 2][j - 2] + 1);
      row.push(n);
    }
    rows.push(row);
  }
  return rows[a.length][b.length];
}

/** The field this name most likely stands for, or nothing when no field is close: better no hint than a wrong one. */
function closestField(fields: Field[], titleField: string, name: string): string | undefined {
  const want = plain(name);
  if (!want || want.length > 40) return undefined;
  // The same name written differently (expectedResult), or the words shown in the app (Acceptance criteria).
  const same = fields.find((f) => plain(f.key) === want) ?? fields.find((f) => plain(f.label) === want);
  if (same) return same.key;
  // Answers call a record's name its "title".
  if (want === 'title') return titleField;
  // A slip of one letter in a short name, two in a longer one.
  const allowed = want.length < 3 ? 0 : want.length < 5 ? 1 : 2;
  const near = fields.map((f) => ({ key: f.key, n: slips(want, plain(f.key)) })).filter((c) => c.n <= allowed).sort((a, b) => a.n - b.n)[0];
  if (near) return near.key;
  // Cut short or made longer: "expected" for expected_result, "feature" for feature_id.
  const cut = fields.map((f) => ({ key: f.key, k: plain(f.key) }))
    .filter(({ k }) => Math.min(k.length, want.length) >= 4 && (k.startsWith(want) || want.startsWith(k)))
    .sort((a, b) => Math.abs(a.k.length - want.length) - Math.abs(b.k.length - want.length))[0]?.key;
  if (cut) return cut;
  // Only the last word of a longer name: "result" for expected_result. When two fields end the same way, no guess.
  if (want.length < 4) return undefined;
  const ending = fields.filter((f) => f.key.includes('_') && plain(f.key.split('_').pop() ?? '') === want);
  return ending.length === 1 ? ending[0].key : undefined;
}

/** The names in "data" that this kind of record has no field for, in the order they were sent. */
export function ignoredFields(kind: string, data: unknown): IgnoredField[] {
  const def = KINDS[kind];
  if (!def || !data || typeof data !== 'object' || Array.isArray(data)) return [];
  const known = new Set(def.fields.map((f) => f.key));
  const suggestable = def.fields.filter((f) => !NEVER_SUGGEST.includes(f.key));
  return Object.keys(data).filter((k) => !known.has(k)).map((field) => {
    const did_you_mean = closestField(suggestable, def.titleField, field);
    return did_you_mean ? { field, did_you_mean } : { field };
  });
}
