// What each AI helper is doing right now, as a build loop sends it. Only the fields below are kept. Text goes through
// the same secret hiding and length cut as the team report.
import { entries, isObject, text, TeamReportError } from './teamReport.ts';
import { span, teamRoles, timeAgo, timeOf } from './teamSummary.ts';
import type { TeamReport } from './teamReport.ts';

export const TEAM_ACTIVITY_MAX_BYTES = 64 * 1024;
const DOING_MAX = 500;
const OTHER_MAX = 300;

export interface TeamActivity {
  generated_at: string;
  helpers: { handle: string; state: 'working' | 'idle'; doing: string; since: string; last: string; last_at: string }[];
}

export function validateTeamActivity(raw: unknown): TeamActivity {
  if (!isObject(raw)) throw new TeamReportError('The update was not saved. Send it as one JSON object.');
  const generated_at = text(raw.generated_at, OTHER_MAX);
  if (Number.isNaN(timeOf(generated_at))) // year first only: a looser reading turns a bare number into a date
    throw new TeamReportError('The update was not saved. Add "generated_at" with the date and time it was made, such as "2026-01-31T15:00:00Z", and send it again.');
  return {
    generated_at,
    helpers: entries(raw.helpers, 30).map((h) => ({
      handle: text(h.handle, OTHER_MAX),
      state: h.state === 'working' ? 'working' : 'idle', // there is no "waiting": questions stay in Questions
      doing: text(h.doing, DOING_MAX),
      since: text(h.since, OTHER_MAX),
      last: text(h.last, OTHER_MAX),
      last_at: text(h.last_at, OTHER_MAX),
    })),
  };
}

const FRESH_FOR = 10 * 60_000;

export interface LiveCard {
  title: string; job: string; model: string; state: 'working' | 'idle'; doing: string;
  /** "for 4 minutes", only while working. Empty otherwise. */
  duration: string;
  /** The activity is too old, so `doing` is what the report said. */
  fromReport: boolean;
  last: string; last_at: string;
}

const handleKey = (handle: string) => handle.trim().replace(/^@+/, '').toLowerCase();
const when = (at: string) => { const t = timeOf(at); return Number.isNaN(t) ? -Infinity : t; };

/**
 * The Team cards with what each helper is doing at this moment: working ones first, otherwise in the report's order.
 * `receivedAt` is when the planner got the activity. After 10 minutes `sentence` says so and nobody counts as working.
 */
export function liveCards(roles: TeamReport['roles'], activity: TeamActivity, receivedAt: string, now: number): { cards: LiveCard[]; sentence: string | null } {
  const stale = now - timeOf(receivedAt) > FRESH_FOR;
  const clock = Math.max(now, timeOf(receivedAt)); // a device clock that is behind must not shorten the duration
  const helpers = new Map<string, TeamActivity['helpers'][number]>();
  const unnamed: TeamActivity['helpers'] = [];
  for (const h of activity.helpers) {
    const key = handleKey(h.handle);
    if (!key) unnamed.push(h); else if (!helpers.has(key)) helpers.set(key, h);
  }
  const card = (role: Omit<TeamReport['roles'][number], 'name' | 'handle'> & { title: string }, h?: TeamActivity['helpers'][number]): LiveCard => {
    const state = !stale && h?.state === 'working' ? 'working' : 'idle';
    const ran = state === 'working' ? clock - timeOf(h!.since) : NaN;
    const newer = !!h && !!(h.last || h.last_at) && (!(role.last_result || role.last_at) || when(h.last_at) >= when(role.last_at));
    return {
      title: role.title, job: role.job, model: role.model, state,
      doing: (!stale && h?.doing) || role.now,
      duration: ran >= 60_000 ? `for ${span(ran)}` : '',
      fromReport: stale && !!role.now,
      last: newer ? h.last : role.last_result,
      last_at: newer ? h.last_at : role.last_at,
    };
  };
  const matched = new Set<string>();
  const cards = teamRoles(roles).map((r) => {
    const key = handleKey(r.handle);
    matched.add(key);
    return card(r, helpers.get(key));
  });
  const others = [...[...helpers].filter(([key]) => !matched.has(key)).map(([, h]) => h), ...unnamed];
  cards.push(...others.map((h) => card({ title: h.handle.trim() || 'Unnamed helper', job: '', model: '', now: '', last_result: '', last_at: '' }, h)));
  return {
    cards: cards.sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working')),
    sentence: stale ? `Last heard from your AI team ${timeAgo(receivedAt, now)}. It may be paused.` : null,
  };
}
