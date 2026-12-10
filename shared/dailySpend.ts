// "Day by day" on the AI team page: one card per helper, in plain words. Only that page may import this, so that
// it stays out of the first-screen script.
import type { UsageDaily } from './loopUsage.ts';
import type { TeamReport } from './teamReport.ts';
import { money, percent } from './usageSummary.ts';

type Role = Pick<TeamReport['roles'][number], 'handle' | 'name'>;

/** The names of the Kaiju team's roster, for a helper the report does not name. */
const ROSTER: Record<string, string> = {
  lead: 'Lead', pm: 'Product manager', kaiju: 'Kaiju manager', designer: 'Designer', 'product-review': 'Product reviewer',
  engineer: 'Engineers', 'code-review': 'Code reviewer', qa: 'QA', tester: 'QA tester', polish: 'Polish',
};

export interface DailyCard {
  title: string;
  total: string; // "Last 7 days: $12.40, about 9% of your weekly limit"
  busiest: string; // "Busiest: Tuesday, $4.10"
  bars: number[]; // each day's height, 0 to 1 of this card's busiest day
  days: { date: string; label: string; initial: string; amount: string; runs: string }[]; // oldest first
}

/** The weekday of a "YYYY-MM-DD" date. Read and written as UTC, so no time zone can move it to another day. */
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** The name the Team cards use for this helper. Never a script name or a handle. */
function titleOf(handle: string, roles: Role[]): string {
  let role = roles.find((r) => r.handle === `@${handle}`);
  if (!role && handle === 'engineer') {
    const engineers = roles.filter((r) => r.handle.startsWith('@engineer'));
    if (engineers.length === 1) role = engineers[0];
  }
  const name = role?.name.trim() ?? '';
  if (name && !name.startsWith('@') && name !== handle) return name;
  return Object.hasOwn(ROSTER, handle) ? ROSTER[handle] : 'Other helpers';
}

/** What a share of the weekly limit is called, or nothing when the loop does not know it. */
function limitWords(usd: number, weekPctPerUsd: number | null): string {
  if (weekPctPerUsd === null) return '';
  const pct = usd * weekPctPerUsd;
  return `, ${pct < 0.5 ? 'less than 1%' : `about ${percent(pct)}`} of your weekly limit`;
}

/** Cards with the highest spend first, and one sentence for the helpers who spent nothing. */
export function dailyCards(daily: UsageDaily, weekPctPerUsd: number | null, roles: Role[]): { cards: DailyCard[]; quiet: string | null } {
  const { days } = daily;
  const period = days.length === 1 ? 'day' : `${days.length} days`;
  // Helpers that end up with the same name share one card, so no name is shown twice.
  const byTitle = new Map<string, { usd: number[]; runs: number[] }>();
  for (const a of daily.agents) {
    const title = titleOf(a.handle, roles);
    const sum = byTitle.get(title) ?? { usd: days.map(() => 0), runs: days.map(() => 0) };
    days.forEach((_, i) => { sum.usd[i] += Math.max(0, a.usd[i] || 0); sum.runs[i] += Math.max(0, a.runs[i] || 0); });
    byTitle.set(title, sum);
  }
  const helpers = [...byTitle].map(([title, h]) => ({ title, ...h, total: h.usd.reduce((a, b) => a + b, 0) }));
  const quiet = helpers.filter((h) => h.total === 0).map((h) => h.title);
  const cards = helpers.filter((h) => h.total > 0).sort((a, b) => b.total - a.total).map((h) => {
    const most = Math.max(...h.usd), busiest = h.usd.indexOf(most);
    return {
      title: h.title,
      total: `Last ${period}: ${money(h.total)}${limitWords(h.total, weekPctPerUsd)}`,
      busiest: `Busiest: ${weekday(days[busiest])}, ${money(most)}`,
      bars: h.usd.map((v) => v / most),
      days: days.map((date, i) => {
        const today = i === days.length - 1; // the loop sends today last
        return {
          date,
          label: today ? 'Today' : weekday(date),
          initial: today ? 'Today' : weekday(date).charAt(0),
          amount: money(h.usd[i]),
          runs: `${h.runs[i]} ${h.runs[i] === 1 ? 'run' : 'runs'}`,
        };
      }),
    };
  });
  return { cards, quiet: quiet.length ? `No spend in the last ${period}: ${quiet.join(', ')}` : null };
}
