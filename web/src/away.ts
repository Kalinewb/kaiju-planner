/**
 * "While you were away": what Claude Code did since you last looked, in a few plain lines. Worked out apart from the
 * card so it can be tested. Times are the server's own ISO strings, compared as text; this device's clock is not used.
 */
import { KINDS, kindDef } from '../../shared/schema.ts';
import { TEAM_REPORT_HISTORY } from '../../shared/teamReport.ts';
import type { HistoryItem } from './api.ts';
import { HISTORY_LIMIT, byHelper } from './history-view.ts';
import { counted } from './plural.ts';

export { byHelper };

/** The most history pages read for one summary. */
const PAGES = 5;
/** The most changes named on a project's line, and the most project lines. */
const PHRASES = 4;
const PROJECTS = 3;

export interface AwayProject { id: string; name: string; waiting: number }
export interface AwaySummary {
  /** Newest change first. `phrases` ends with "and more" when some were left out. */
  projects: { pid: string; name: string; phrases: string[]; waiting: number }[];
  trashedProjects: number;
  /** Changes that belong to no project. */
  outside: { named: string[]; others: number };
  /** The newest time in what was read, '' for nothing. This is what "Got it" remembers. */
  newestAt: string;
  anything: boolean;
}

/** A line to count: Claude Code's, newer than what you saw, and not just an AI team report arriving. */
const counts = (x: HistoryItem, seenAt: string) => x.at > seenAt && byHelper(x) && !(x.action === 'token' && x.summary === TEAM_REPORT_HISTORY);
const newest = (items: HistoryItem[]) => items.reduce((at, x) => (x.at > at ? x.at : at), '');

/**
 * The history newer than `seenAt`, read a page at a time. `cut` is true when there was more than the last page read.
 * With nothing seen yet, only the first page is read, to find the time to count from.
 */
export async function awayHistory(fetchPage: (offset: number) => Promise<HistoryItem[]>, seenAt: string | null | undefined) {
  const items: HistoryItem[] = [];
  const ids = new Set<string>();
  const done = (cut: boolean) => ({ items, cut, newestAt: newest(items), anything: !!seenAt && items.some((x) => counts(x, seenAt)) });
  for (let page = 0; page < PAGES; page++) {
    const got = await fetchPage(page * HISTORY_LIMIT);
    for (const x of got) {
      if (seenAt && x.at <= seenAt) return done(false);
      // An entry written while paging pushes the older ones down a place, so the next page can repeat one.
      if (!ids.has(x.id)) { ids.add(x.id); items.push(x); }
    }
    if (!seenAt || got.length < HISTORY_LIMIT) return done(false);
  }
  return done(true);
}

/** The order the changes are named in. `must` ones are never left out. */
const CHANGES: { key: string; must?: boolean; words: (n: number, kind: string) => string }[] = [
  { key: 'completed', words: (n, kind) => `finished ${counted(n, kind)}` },
  { key: 'reported', words: (n, kind) => `reported ${counted(n, kind)}` },
  { key: 'created', words: (n, kind) => `added ${counted(n, kind)}` },
  { key: 'status', words: (n, kind) => `changed the status of ${counted(n, kind)}` },
  { key: 'edited', words: (n, kind) => `edited ${counted(n, kind)}` },
  { key: 'commented', words: (n) => `left ${counted(n, 'comment')}` },
  { key: 'approved', must: true, words: (n, kind) => `approved ${counted(n, kind)}` },
  { key: 'deleted', must: true, words: (n, kind) => `moved ${counted(n, kind)} to the trash` },
  { key: 'restored', must: true, words: (n, kind) => `restored ${counted(n, kind)} from the trash` },
  { key: 'other', words: (n) => `made ${counted(n, 'other change')}` },
];
const KIND_ORDER = Object.keys(KINDS);

/** The word for what changed: the kind's name, starting in lower case. A name that starts with capitals, like "UI", keeps them. */
function kindWord(x: HistoryItem): string {
  // A restored comment is recorded with the kind of the record it was written on.
  if (x.action === 'restored' && x.summary.startsWith('Restored a comment ')) return 'comment';
  if (x.kind === 'link') return 'relationship';
  return kindDef(x.kind)?.label.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()) ?? 'item';
}

function phrasesFor(items: HistoryItem[]): string[] {
  const groups = new Map<string, { change: number; kind: number; n: number; text?: string; word: string }>();
  for (const x of items) {
    const key = x.action === 'created' && x.kind === 'issue' ? 'reported' : x.action;
    let change = CHANGES.findIndex((c) => c.key === key);
    if (change < 0) change = CHANGES.length - 1;
    const whole = x.kind === 'project' ? ({ deleted: 'moved this project to the trash', restored: 'restored this project' } as Record<string, string>)[key] : undefined;
    // Comments and other changes are counted together, whatever they were made on.
    const word = CHANGES[change].key === 'commented' || CHANGES[change].key === 'other' ? '' : kindWord(x);
    const text = word === 'comment' ? undefined : whole;
    const group = groups.get(`${change} ${word}`) ?? { change, kind: (KIND_ORDER.indexOf(x.kind) + KIND_ORDER.length + 1) % (KIND_ORDER.length + 1), n: 0, text, word };
    group.n++;
    groups.set(`${change} ${word}`, group);
  }
  const all = [...groups.values()].sort((a, b) => a.change - b.change || a.kind - b.kind);
  let room = PHRASES - all.filter((g) => CHANGES[g.change].must).length;
  const shown = all.filter((g) => CHANGES[g.change].must || room-- > 0);
  const phrases = shown.map((g) => g.text ?? CHANGES[g.change].words(g.n, g.word));
  return shown.length < all.length ? [...phrases, 'and more'] : phrases;
}

/** What the token lines outside any project are called, by the sentence the server records (tokenAction). */
const NAMED: [summary: string, words: (n: number) => string][] = [
  ['Changed the password', (n) => (n === 1 ? 'changed the password' : `changed the password ${n} times`)],
  ['Created an access token', (n) => (n === 1 ? 'created an access token' : `created ${n} access tokens`)],
  ['Revoked an access token', (n) => (n === 1 ? 'revoked an access token' : `revoked ${n} access tokens`)],
];

/** `projects` are the ones not in the trash: a change in any other project counts as that project moved to the trash. */
export function awaySummary(items: HistoryItem[], seenAt: string | null | undefined, projects: AwayProject[]): AwaySummary {
  const found = seenAt ? items.filter((x) => counts(x, seenAt)).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)) : [];
  const listed = new Map(projects.map((p) => [p.id, p]));
  const here = new Map<string, HistoryItem[]>();
  const trashed = new Set<string>();
  const outside: HistoryItem[] = [];
  for (const x of found) {
    if (!x.project_id) outside.push(x);
    else if (!listed.has(x.project_id)) trashed.add(x.project_id);
    else here.set(x.project_id, [...(here.get(x.project_id) ?? []), x]);
  }
  let others = outside.length;
  const named = NAMED.flatMap(([summary, words]) => {
    const n = outside.filter((x) => x.summary === summary).length;
    others -= n;
    return n ? [words(n)] : [];
  });
  return {
    projects: [...here].map(([pid, lines]) => ({ pid, name: listed.get(pid)!.name, phrases: phrasesFor(lines), waiting: listed.get(pid)!.waiting })),
    trashedProjects: trashed.size,
    outside: { named, others },
    newestAt: newest(items),
    anything: found.length > 0,
  };
}

/** "a", "a and b", "a, b and c". A closing "and more" is already joined. */
function joined(parts: string[]): string {
  if (parts.at(-1) === 'and more') return `${parts.slice(0, -1).join(', ')} and more`;
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** The sentences to show for a summary. A line that has nothing to say is left out. */
export function awayLines({ projects, trashedProjects, outside }: AwaySummary) {
  const more = projects.length - PROJECTS;
  const elsewhere = outside.others ? [...outside.named, `made ${counted(outside.others, 'other change')}`] : outside.named;
  const also = projects.length || trashedProjects ? 'also ' : '';
  return {
    projects: projects.slice(0, PROJECTS).map((p) => ({ pid: p.pid, waiting: p.waiting, text: `${p.name}: Claude Code ${joined(p.phrases)}.` })),
    more: more > 0 ? `Changes in ${counted(more, 'more project')}.` : undefined,
    trashed: trashedProjects ? `Claude Code moved ${counted(trashedProjects, 'project')} to the trash.` : undefined,
    outside: elsewhere.length ? `Claude Code ${also}${joined(elsewhere)}.` : undefined,
  };
}
