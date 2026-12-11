// Read first: the plain page a feature or decision opens on, before any edit form.
// Pure rules shared by the page and its tests. Empty fields are left out, and nothing is rewritten.
import { KINDS } from './schema.ts';
import { parseOptions } from './chatView.ts';
import { foldImportNote } from './import-note.ts';

export interface ReadRecord { data: Record<string, string | undefined>; status?: string; created_at?: string }
export interface ReadSection { title: string; text?: string; list?: string[] }
/** `earlier`: import notes written before a status was set, shown as history (dated `earlierOn`), never as the current state. */
export interface ReadDetail { key: string; label: string; text: string; earlier?: string[]; earlierOn?: string }
export interface ReadView { sections: ReadSection[]; details: ReadDetail[]; missingImportant: string[] }

const has = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const lines = (v: string) => v.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim()).filter(Boolean);

/** Fields shown in a section instead of Details. */
const FEATURE_SECTION_KEYS = ['original_input', 'description', 'problem', 'users', 'behavior', 'expected_result', 'acceptance'];
/** Fields that are not part of the reading text (shown in the header or hidden). */
const FEATURE_HEADER_KEYS = ['name', 'part_id', 'origin'];

/** Every feature field that is not a section lands here, so a field the owner wrote is never hidden. */
function featureDetails(data: ReadRecord['data'], status = '', created_at?: string): ReadDetail[] {
  return KINDS.feature.fields
    .filter((f) => !f.hidden && !FEATURE_SECTION_KEYS.includes(f.key) && !FEATURE_HEADER_KEYS.includes(f.key) && has(data[f.key]))
    .filter((f) => !(f.type === 'select' && ['Not set', 'Not estimated'].includes(String(data[f.key]))))
    .map((f): ReadDetail => {
      const { kept, notes } = f.key === 'technical_notes' ? foldImportNote('feature', status, data[f.key]) : { kept: String(data[f.key]), notes: [] };
      return { key: f.key, label: f.label, text: kept.trim(), ...(notes.length ? { earlier: notes, earlierOn: created_at } : {}) };
    })
    .filter((d) => d.text || d.earlier);
}

function featureSections(data: ReadRecord['data']): ReadSection[] {
  const out: ReadSection[] = [];
  const text = (title: string, ...vals: (string | undefined)[]) => {
    const t = vals.filter(has).map((v) => v!.trim()).join('\n\n');
    if (t) out.push({ title, text: t });
  };
  text('Your words', data.original_input);
  text('What it does', data.description);
  text('Why', data.problem);
  text('Who it is for', data.users);
  text('How it should work', data.behavior, data.expected_result);
  if (has(data.acceptance)) out.push({ title: "How you'll know it works", list: lines(data.acceptance!) });
  return out;
}

function decisionSections(data: ReadRecord['data']): ReadSection[] {
  const out: ReadSection[] = [];
  if (has(data.question)) out.push({ title: 'The question', text: data.question!.trim() });
  const { options } = parseOptions(data.options);
  if (options.length) out.push({ title: 'The options', list: options });
  if (has(data.chosen)) out.push({ title: 'What was chosen', text: data.chosen!.trim() });
  if (has(data.reason)) out.push({ title: 'Why', text: data.reason!.trim() });
  if (has(data.consequences)) out.push({ title: 'What follows from it', text: data.consequences!.trim() });
  return out;
}

/** The ordered sections of the read page. */
export function readSections(kind: 'feature' | 'decision', entity: ReadRecord): ReadView {
  const data = entity.data ?? {};
  if (kind === 'decision') {
    const details = KINDS.decision.fields
      .filter((f) => ['pros_cons', 'decided_on'].includes(f.key) && has(data[f.key]))
      .map((f) => ({ key: f.key, label: f.label, text: String(data[f.key]).trim() }));
    return { sections: decisionSections(data), details, missingImportant: [] };
  }
  const missingImportant = [
    ...(has(data.description) ? [] : ['What it does']),
    ...(has(data.problem) ? [] : ['Why']),
    ...(has(data.acceptance) ? [] : ["How you'll know it works"]),
  ];
  return { sections: featureSections(data), details: featureDetails(data, entity.status, entity.created_at), missingImportant };
}

/** One plain line under the Status picker for each feature status. */
export const STATUS_WORDS: Record<string, string> = {
  Idea: 'Just an idea',
  Proposed: 'Waiting for your approval',
  'Needs clarification': 'Needs more detail from you',
  'Under review': 'Being reviewed',
  Approved: 'Approved, not planned yet',
  Planned: 'Planned, not started',
  'In development': 'Being built',
  Testing: 'Being tested',
  Completed: 'Done',
  Rejected: 'Turned down',
  'On hold': 'Paused',
};

/** 'Being built · 1 open issue'. No task counts. */
export function statusLine(feature: { status: string }, openIssues: number): string {
  const words = STATUS_WORDS[feature.status] ?? feature.status;
  if (!openIssues) return words;
  return `${words} · ${openIssues === 1 ? '1 open issue' : `${openIssues} open issues`}`;
}

/** The feature page reads first only when the setting is on and the address has no ?edit=1. */
export function featureMode(readFirst: boolean, search: string): 'read' | 'edit' {
  return readFirst && new URLSearchParams(search).get('edit') !== '1' ? 'read' : 'edit';
}
