// The "AI team" report a build loop sends about itself. Only the fields below are kept; everything else is dropped.
// Secrets are hidden before anything is shortened, so a cut can never leave part of one behind.

export const TEAM_REPORT_MAX_BYTES = 1024 * 1024; // mcp/server.ts must be one file, so it repeats this number
const TEXT_MAX = 4000;
const STANDUP_MAX = 20_000;
const SHORTENED = '… (shortened)';
const TASK_STATUSES = ['ready', 'running', 'blocked', 'done', 'dropped'];
// What follows "Bearer", up to a space, quote or bracket: some tokens hold "|" or ":", and no part may be left.
const SECRETS = [
  /kpt_[A-Za-z0-9_-]+/g,
  /sk-ant-[A-Za-z0-9_-]+/g,
  /\bBearer\s+[^\s"'`,;<>()[\]{}]+/g,
  /\bbearer\s+[^\s"'`,;<>()[\]{}]{16,}/gi, // any spelling, when what follows is long enough to be a token
];

export interface TeamReport {
  generated_at: string;
  roles: { handle: string; name: string; job: string; model: string; now: string; last_result: string; last_at: string }[];
  tasks: { id: string; title: string; status: string; holder: string; bar: string }[];
  feed: { at: string; from: string; text: string }[];
  standup: string;
  scorecard: { label: string; value: string; ok: boolean }[];
  needs_you: { text: string; at: string }[];
}

/** The report cannot be used. The message is written for the person who sent it. */
export class TeamReportError extends Error {}

export function text(v: unknown, max = TEXT_MAX): string {
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') return '';
  const s = SECRETS.reduce((t, re) => t.replace(re, '[hidden]'), String(v));
  if (s.length <= max) return s;
  // never end on the first half of an emoji
  return s.slice(0, max - SHORTENED.length).replace(/[\uD800-\uDBFF]$/, '') + SHORTENED;
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The first `max` entries of a list that are objects. */
export const entries = (v: unknown, max: number) => (Array.isArray(v) ? v : []).filter(isObject).slice(0, max);
/** Only the named fields, each as safe text. */
const pick = <K extends string>(o: Record<string, unknown>, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, text(o[k])])) as Record<K, string>;
const list = <K extends string>(v: unknown, max: number, keys: readonly K[]) => entries(v, max).map((o) => pick(o, keys));

export function validateTeamReport(raw: unknown): TeamReport {
  if (!isObject(raw)) throw new TeamReportError('The report was not saved. Send it as one JSON object.');
  const generated_at = text(raw.generated_at);
  if (!generated_at || Number.isNaN(Date.parse(generated_at)))
    throw new TeamReportError('The report was not saved. Add "generated_at" with the date and time it was made, such as "2026-01-31T15:00:00Z", and send it again.');
  return {
    generated_at,
    roles: list(raw.roles, 20, ['handle', 'name', 'job', 'model', 'now', 'last_result', 'last_at']),
    tasks: list(raw.tasks, 300, ['id', 'title', 'status', 'holder', 'bar']).map((t) => ({ ...t, status: TASK_STATUSES.includes(t.status) ? t.status : 'other' })),
    feed: list(raw.feed, 200, ['at', 'from', 'text']),
    standup: text(raw.standup, STANDUP_MAX),
    scorecard: entries(raw.scorecard, 40).map((o) => ({ ...pick(o, ['label', 'value']), ok: o.ok === true })), // only a clear yes counts as fine
    needs_you: list(raw.needs_you, 50, ['text', 'at']),
  };
}

/** The history line the server writes for each report it receives. The app folds these into one line a day. */
export const TEAM_REPORT_HISTORY = 'Received an AI team report';
