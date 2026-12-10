// What each AI helper is doing right now, as a build loop sends it. Only the fields below are kept. Text goes through
// the same secret hiding and length cut as the team report.
import { entries, isObject, text, TeamReportError } from './teamReport.ts';
import { timeOf } from './teamSummary.ts';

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
