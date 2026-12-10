// Which roadmap phases the Dashboard lists under "Upcoming milestones".
import type { Entity } from './schema.ts';

/** The calendar date on this device as YYYY-MM-DD. The UTC date can be a day ahead or behind. */
export function localDay(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/**
 * The unfinished phases with a planned end, earliest end first, so those past it lead. A phase ending today is not past it.
 * `dated` says whether any phase has a planned end at all, so an empty list can be explained truthfully.
 */
export function milestones(phases: Entity[], today: string): { list: { phase: Entity; overdue: boolean }[]; dated: boolean } {
  const dated = phases.filter((p) => p.data.end);
  const list = dated.filter((p) => p.status !== 'Completed')
    .sort((a, b) => a.data.end.localeCompare(b.data.end))
    .map((phase) => ({ phase, overdue: phase.data.end < today }));
  return { list, dated: dated.length > 0 };
}
