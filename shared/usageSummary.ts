// What the "Usage" section of the AI team page says, in plain words. The clock is passed in, so every sentence can be tested.
import type { LoopUsage, UsageWindow } from './loopUsage.ts';
import { span, timeOf } from './teamSummary.ts';

const STALE_AFTER = 30 * 60_000;
const known = (n: number | null): n is number => n !== null;

export const money = (n: number | null) => (known(n) ? `$${n.toFixed(2)}` : 'Not known');
export const percent = (n: number | null) => (known(n) ? `${Math.round(n)}%` : 'Not known');

/** "Thu 14:00", in the reader's own language and time zone. */
export const dayTime = (at: string) => new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });

/** Said only when the figures arrived more than 30 minutes ago. */
export function usageStale(receivedAt: string, now: number): string | null {
  const age = now - timeOf(receivedAt);
  return age > STALE_AFTER ? `These figures are ${span(age)} old. Your build loop may be paused.` : null;
}

/** How long a plan limit will last. `warn` is true when it runs out before it starts again. */
export function runway(w: UsageWindow, limit: string, now: number): { text: string; warn: boolean } {
  const say = (text: string, warn = false) => ({ text, warn });
  if (w.resets_at && Date.parse(w.resets_at) <= now) return say('This limit has reset since these figures were sent.');
  if (known(w.pct) && w.pct >= 100) return say(`The ${limit} is used up.`, true);
  if (known(w.collecting_hours) && w.collecting_hours > 0) {
    // under an hour in minutes, otherwise in whole hours, rounded up
    const minutes = Math.max(1, Math.round(w.collecting_hours * 60));
    return say(`Measuring the pace: about ${span((minutes < 60 ? minutes : Math.ceil(minutes / 60) * 60) * 60_000)} more`);
  }
  if (w.full_before_reset) return say(`At this pace the ${limit} is reached ${w.full_at ? `${dayTime(w.full_at)}, ` : ''}before it resets`, true);
  return known(w.pace_pct_per_hour) ? say('Lasts until it resets') : say('Not known yet how long it will last');
}

export const paceLine = (pace: LoopUsage['pace']) =>
  (!pace.waiting ? 'Loops are working' : pace.reason ? `Loops are waiting: ${pace.reason}` : 'Loops are waiting');

/** How the average cost of a run changed against the period before. */
export function trendWords(pct: number | null): { arrow: string; text: string } {
  if (!known(pct)) return { arrow: '', text: 'Not known yet' };
  const n = Math.round(pct);
  return n === 0 ? { arrow: '', text: 'No change' } : { arrow: n > 0 ? '↑' : '↓', text: `${n > 0 ? 'Up' : 'Down'} ${Math.abs(n)}%` };
}
