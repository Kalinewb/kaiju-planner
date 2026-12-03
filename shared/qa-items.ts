// The checks of a QA checklist and how they are read. Kept apart from qa.ts so that code which only reads checks
// (the saving of checklists, which every page loads) does not pull in the design kit that qa.ts needs.
export type QaState = 'todo' | 'pass' | 'fail' | 'skip';
export interface QaItem { id: string; text: string; state: QaState; note: string }
export const QA_STATES: QaState[] = ['todo', 'pass', 'fail', 'skip'];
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
    const note = typeof r.note === 'string' ? r.note : ''; // never cut: the next save would keep the cut text
    const text = r.text.trim();
    return { id: ownId(r.id) || textId(text, taken), text, state, note };
  });
}
