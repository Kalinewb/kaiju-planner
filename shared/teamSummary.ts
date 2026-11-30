// What the "AI team" page says about a report, in plain words. The clock is passed in, so every sentence can be tested.
import type { TeamReport } from './teamReport.ts';

export const STATUS_WORDS = ['Being built', 'Waiting', 'Stuck', 'Done', 'Dropped', 'Other'] as const;
export type StatusWord = typeof STATUS_WORDS[number];
const WORDS: Record<string, StatusWord> = { running: 'Being built', ready: 'Waiting', blocked: 'Stuck', done: 'Done', dropped: 'Dropped' };
export const statusWord = (status: string): StatusWord => (Object.hasOwn(WORDS, status) ? WORDS[status] : 'Other');

/** The groups that have tasks, always in the same order. Finished and dropped work starts folded. */
export const taskGroups = (tasks: TeamReport['tasks']) => STATUS_WORDS
  .map((word) => ({ word, folded: word === 'Done' || word === 'Dropped', tasks: tasks.filter((t) => statusWord(t.status) === word) }))
  .filter((g) => g.tasks.length > 0);

/** One card per role, in the order the report gives: any build loop can send its own roles. */
export const teamRoles = (roles: TeamReport['roles']) => roles.map((r) => ({ ...r, title: r.name.trim() || r.handle.trim() || 'Unnamed helper' }));

/** The moment a text names, or NaN. Only dates written year first count: a looser reading turns words into dates. */
export const timeOf = (at: string) => (/^\d{4}-\d{2}-\d{2}/.test(at) ? Date.parse(at) : NaN);

const MINUTE = 60_000;
const CLOCKS_DIFFER = 5 * MINUTE; // this far ahead is still "just now"; any further is not something that has happened
const STALE_AFTER = 120 * MINUTE;

const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
/** "6 minutes", "4 hours", "3 days". */
export function span(ms: number) {
  const minutes = Math.floor(ms / MINUTE), hours = Math.floor(minutes / 60);
  return minutes < 60 ? count(minutes, 'minute') : hours < 48 ? count(hours, 'hour') : count(Math.floor(hours / 24), 'day');
}

/** "6 minutes ago". Empty when the text is not a past time, so the caller can show it as it is. */
export function timeAgo(at: string, now: number): string {
  const ago = now - timeOf(at);
  if (Number.isNaN(ago) || ago < -CLOCKS_DIFFER) return '';
  return ago < MINUTE ? 'just now' : `${span(ago)} ago`;
}

/** `receivedAt` is the planner's own clock, so one that looks like the future only means this device's clock is behind. */
export function topLine(receivedAt: string, report: Pick<TeamReport, 'tasks' | 'needs_you'>, now: number): string {
  const tasks = (status: string) => report.tasks.filter((t) => t.status === status).length;
  const questions = report.needs_you.length;
  return [
    `Last update ${timeAgo(receivedAt, Math.max(now, timeOf(receivedAt)))}`,
    `${tasks('running')} being built`,
    `${tasks('ready')} waiting`,
    `${questions} ${questions === 1 ? 'needs' : 'need'} you`,
  ].join(' · ');
}

/** Said only when the last update is more than 2 hours old. */
export function staleSentence(receivedAt: string, now: number): string | null {
  const age = now - timeOf(receivedAt);
  return age > STALE_AFTER ? `Your AI team has not sent an update for ${span(age)}. It may be paused.` : null;
}

export const MESSAGES_PER_PAGE = 30;

/** Newest first. Messages without a readable time go last, in the order the report gives. */
export function newestFirst(feed: TeamReport['feed']) {
  const when = (at: string) => { const t = timeOf(at); return Number.isNaN(t) ? -Number.MAX_VALUE : t; };
  return [...feed].sort((a, b) => Math.sign(when(b.at) - when(a.at)));
}
