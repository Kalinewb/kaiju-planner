// The usage figures a build loop sends about itself (spend per agent, plan limits, pace). Only the fields below are
// kept; everything else is dropped. Text goes through the same secret hiding and length cut as the team report.
import { entries, isObject, text, TeamReportError } from './teamReport.ts';
import { timeOf } from './teamSummary.ts';

export const LOOP_USAGE_MAX_BYTES = 256 * 1024;
const HOURS_MAX = 168; // one week
const DAYS_MAX = 31;

export interface UsageWindow {
  pct: number | null; resets_at: string | null; pace_pct_per_hour: number | null; full_at: string | null;
  full_before_reset: boolean; collecting_hours: number | null;
}
export interface UsageAgent {
  agent: string; model: string; runs: number | null; total_usd: number | null; avg_usd: number | null;
  share_pct: number | null; trend_pct: number | null; week_pct_per_run: number | null;
}
/** Spend and runs of each helper on each day. "usd" and "runs" have one number per entry of "days", oldest first. */
export interface UsageDaily { days: string[]; agents: { handle: string; usd: number[]; runs: number[] }[] }
export interface LoopUsage {
  generated_at: string; hours: number | null; total_usd: number | null; usd_per_hour: number | null; prev_total_usd: number | null;
  hourly_usd: number[]; // oldest first
  by_loop: { loop: string; usd: number | null }[];
  runs: number | null; runs_without_spend: number | null; runs_with_error: number | null;
  agents: UsageAgent[];
  plan: { sample_at: string | null; samples: number | null; week_pct_per_usd: number | null; five_hour?: UsageWindow; seven_day?: UsageWindow };
  pace: {
    name: string; mode: string; hours: string; week_reserve_pct: number | null; session_reserve_pct: number | null;
    hour_pct: number | null; day_pct: number | null; hourly_usd: number | null; waiting: boolean; reason: string;
    allowed_now: { five_hour?: number; seven_day?: number };
  };
  daily?: UsageDaily;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const object = (v: unknown) => (isObject(v) ? v : {});
const numbers = <K extends string>(o: Record<string, unknown>, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, num(o[k])])) as Record<K, number | null>;

/** A date and time, or null. "+0100" is written "+01:00", the spelling every browser can read. */
function time(v: unknown): string | null {
  const s = text(v).replace(/(T[\d:.]+[+-]\d{2})(\d{2})$/, '$1:$2');
  return Number.isNaN(timeOf(s)) ? null : s; // year first only: a looser reading turns a bare number into a date
}

/** The two plan limits, each only when `keep` can use what was sent for it. */
function limits<T>(from: Record<string, unknown>, keep: (v: unknown) => T | undefined): { five_hour?: T; seven_day?: T } {
  return Object.fromEntries((['five_hour', 'seven_day'] as const).flatMap((k) => {
    const v = keep(from[k]);
    return v === undefined ? [] : [[k, v]];
  }));
}

const limitWindow = (v: unknown): UsageWindow | undefined => (isObject(v) ? {
  pct: num(v.pct), resets_at: time(v.resets_at), pace_pct_per_hour: num(v.pace_pct_per_hour), full_at: time(v.full_at),
  full_before_reset: v.full_before_reset === true, collecting_hours: num(v.collecting_hours),
} : undefined);

/** A real calendar date written "YYYY-MM-DD". */
function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v); // no 30 February
}

/** The day-by-day figures, or nothing when they cannot be used: the rest of the figures are still saved. */
function daily(v: unknown): UsageDaily | undefined {
  if (!isObject(v) || !Array.isArray(v.days) || !Array.isArray(v.agents)) return undefined;
  const days: unknown[] = v.days;
  if (!days.length || days.length > DAYS_MAX || !days.every(isDate)) return undefined;
  // one number per day; a missing one, or one that is not a number, counts as nothing
  const perDay = (list: unknown) => days.map((_, i) => num(Array.isArray(list) ? list[i] : 0) ?? 0);
  return { days, agents: entries(v.agents, 30).map((o) => ({ handle: text(o.handle), usd: perDay(o.usd), runs: perDay(o.runs) })) };
}

export function validateLoopUsage(raw: unknown): LoopUsage {
  if (!isObject(raw)) throw new TeamReportError('The usage figures were not saved. Send them as one JSON object.');
  const generated_at = time(raw.generated_at);
  if (!generated_at)
    throw new TeamReportError('The usage figures were not saved. Add "generated_at" with the date and time they were made, such as "2026-01-31T15:00:00Z", and send them again.');
  const plan = object(raw.plan), pace = object(raw.pace), byDay = daily(raw.daily);
  return {
    generated_at,
    ...numbers(raw, ['hours', 'total_usd', 'usd_per_hour', 'prev_total_usd']),
    // The newest hours are kept. An hour that is not a number counts as nothing, so the others keep their places.
    hourly_usd: (Array.isArray(raw.hourly_usd) ? raw.hourly_usd : []).slice(-HOURS_MAX).map((v) => num(v) ?? 0),
    by_loop: entries(raw.by_loop, 20).map((o) => ({ loop: text(o.loop), usd: num(o.usd) })),
    ...numbers(raw, ['runs', 'runs_without_spend', 'runs_with_error']),
    agents: entries(raw.agents, 50).map((o) => ({
      agent: text(o.agent), model: text(o.model),
      ...numbers(o, ['runs', 'total_usd', 'avg_usd', 'share_pct', 'trend_pct', 'week_pct_per_run']),
    })),
    plan: { sample_at: time(plan.sample_at), ...numbers(plan, ['samples', 'week_pct_per_usd']), ...limits(plan, limitWindow) },
    pace: {
      name: text(pace.name), mode: text(pace.mode), hours: text(pace.hours),
      ...numbers(pace, ['week_reserve_pct', 'session_reserve_pct', 'hour_pct', 'day_pct', 'hourly_usd']),
      waiting: pace.waiting === true, reason: text(pace.reason),
      allowed_now: limits(object(pace.allowed_now), (v) => num(v) ?? undefined),
    },
    ...(byDay ? { daily: byDay } : {}),
  };
}
