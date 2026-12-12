/** What the history shows: plain words, one group per day, search and filter. Worked out apart from the page so it can be tested. */
import { LINK_TYPES } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { TEAM_REPORT_HISTORY } from '../../shared/teamReport.ts';
import type { HistoryItem } from './api.ts';
import { openUrl } from './item-url.ts';
import { POSSIBLE } from './relationship-words.ts';

/** The most entries the server sends at once. */
export const HISTORY_LIMIT = 200;

/** Every action the server records, in the order the filter lists them. */
const ACTIONS: Record<string, string> = {
  created: 'Created', edited: 'Edited', approved: 'Approved', status: 'Status changed', completed: 'Completed',
  deleted: 'Deleted', restored: 'Restored', commented: 'Commented', 'comment removed': 'Comment removed', 'comment edited': 'Comment corrected',
  link: 'Relationship changed', imported: 'Imported', token: 'Claude Code activity',
};
/** Offered in the filter only when there is something to find with them. */
const ONLY_WHEN_PRESENT = ['token', 'comment edited'];
const known = (action: string) => Object.hasOwn(ACTIONS, action);
/** An action this version does not know (for example from an imported file) is never shown as its code. */
export const actionWords = (action: string) => (known(action) ? ACTIONS[action] : 'Something else changed');
const filterKey = (action: string) => (known(action) ? action : 'other');

/** The filter's choices. Claude Code activity, corrected comments and other changes are only offered when there is something to find with them. */
export function filterChoices(items: HistoryItem[]): { value: string; label: string }[] {
  const present = new Set(items.map((x) => filterKey(x.action)));
  const keys = [...Object.keys(ACTIONS).filter((k) => !ONLY_WHEN_PRESENT.includes(k) || present.has(k)), ...(present.has('other') ? ['other'] : [])];
  return [{ value: '', label: 'Everything' }, ...keys.map((value) => ({ value, label: actionWords(value) }))];
}

const LEVELS: Record<string, string> = { drafts: 'drafts only', manager: 'manager level', admin: 'admin level', full: 'full level' };

/** Who made a change. The server records a token as "name (level token)". */
export function whoWords({ actor, via }: Pick<HistoryItem, 'actor' | 'via'>): string {
  if (!via) return actor;
  const parts = /^(.*) \((drafts|manager|admin|full) token\)$/s.exec(via);
  const name = (parts ? parts[1] : via).trim();
  return `${actor}, using ${name ? `the access token “${name}”` : 'an access token'}${parts ? ` (${LEVELS[parts[2]]})` : ''}`;
}

/** The recorded sentence, without the codes some of them carry. */
export function summaryWords({ action, summary }: Pick<HistoryItem, 'action' | 'summary'>): string {
  // A token's change the server has no sentence for is recorded as its web address.
  if (action === 'token' && /^[A-Z]+ \//.test(summary)) return 'Made a change with an access token';
  const link = action === 'link' ? /^(Linked|Possible link): (".*") ↔ (".*") \(([^()]*)\)$/s.exec(summary) : null;
  if (!link) return summary;
  const [, start, from, to, type] = link;
  const head = start === 'Possible link' ? POSSIBLE : start;
  return Object.hasOwn(LINK_TYPES, type) ? `${head}: ${from} ${LINK_TYPES[type]} ${to}` : `${head}: ${from} and ${to}`;
}

const valid = (at: string) => !Number.isNaN(Date.parse(at));
/** The day in this device's own time zone. */
function dayKey(date: Date): string {
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function dayHeading(at: string, now = new Date()): string {
  const day = dayKey(new Date(at));
  if (!day) return 'Date not known';
  if (day === dayKey(now)) return 'Today';
  if (day === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export const timeOfDay = (at: string) => (valid(at) ? new Date(at).toLocaleTimeString(undefined, { timeStyle: 'short' }) : '');

/** Where an entry's item is, if it still exists. */
function itemPath(entityId: string | null, byId: Map<string, Entity>): string | undefined {
  let e = entityId ? byId.get(entityId) : undefined;
  // A brief is shown with the record it was made for.
  if (e?.kind === 'brief') e = byId.get(e.data.source_id ?? '');
  if (!e) return undefined;
  if (e.kind === 'page' && !e.data.part_id) return undefined;
  return openUrl(e);
}

/** One line on screen. `count` is above 1 for a line that stands for several team reports; `at` is the newest. */
export interface Entry { id: string; label: string; text: string; who: string; at: string; count: number; path?: string }

const isTeamReport = (x: HistoryItem) => x.action === 'token' && x.summary === TEAM_REPORT_HISTORY;

/** Entries ready to show, newest first as given. Each day's team reports become one line, where the newest was. */
export function historyEntries(items: HistoryItem[], entities: Entity[] = []): Entry[] {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const reports = new Map<string, Entry>();
  const out: Entry[] = [];
  for (const x of items) {
    const report = isTeamReport(x);
    const day = dayKey(new Date(x.at));
    const who = whoWords(x);
    const line = report ? reports.get(day) : undefined;
    if (line) {
      line.count++;
      line.text = `Received ${line.count} AI team reports`;
      if (line.who !== who) line.who = 'Claude Code, using more than one access token';
      continue;
    }
    const entry: Entry = { id: x.id, label: actionWords(x.action), text: summaryWords(x), who, at: x.at, count: 1, path: itemPath(x.entity_id, byId) };
    if (report) reports.set(day, entry);
    out.push(entry);
  }
  return out;
}

/** Every word typed must be somewhere in what the entry shows, in any order. */
function matches(x: HistoryItem, words: string[], now: Date): boolean {
  const text = [summaryWords(x), actionWords(x.action), whoWords(x), dayHeading(x.at, now), isTeamReport(x) ? 'AI team reports' : ''].join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

export interface Day { key: string; heading: string; entries: Entry[] }

/** The filtered and searched history under day headings. Reports are folded afterwards, so a count covers what matches. */
export function historyView(items: HistoryItem[], o: { entities?: Entity[]; filter?: string; query?: string; now?: Date } = {}): Day[] {
  const now = o.now ?? new Date();
  const words = (o.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.filter((x) => (!o.filter || filterKey(x.action) === o.filter) && matches(x, words, now));
  const days = new Map<string, Day>();
  for (const entry of historyEntries(found, o.entities)) {
    const key = dayKey(new Date(entry.at));
    if (!days.has(key)) days.set(key, { key, heading: dayHeading(entry.at, now), entries: [] });
    days.get(key)!.entries.push(entry);
  }
  return [...days.values()];
}

/** Claude Code's change: made with an access token, or recorded as Claude's. A suggestion you accepted is yours. */
export const byHelper = (x: HistoryItem) => !!x.via || /^Claude(?! \(suggestion you)/.test(x.actor);

/**
 * What Recent activity (Overview and Dashboard) shows: everything except a record that Claude or an access token only
 * created. Its completions, status changes, approvals and deletions stay, and so does all you did, including a
 * suggestion you accepted. The Change history page shows everything.
 */
export const ownerActivity = (items: HistoryItem[]) => items.filter((x) => x.action !== 'created' || !byHelper(x));

/** Recent activity with nothing left to show. */
export const NO_ACTIVITY = 'Nothing to show yet. New records Claude added are in Change history.';
