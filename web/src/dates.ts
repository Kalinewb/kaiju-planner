/** A date entered without a time (YYYY-MM-DD), as that same day in every time zone. Anything else is shown as written. */
export function fmtDay(day: string) {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day) ?? [];
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  // A day that does not exist, such as 31 February, would roll over into the next month.
  return date.getMonth() === Number(m) - 1 && date.getDate() === Number(d) ? date.toLocaleDateString(undefined, { dateStyle: 'medium' }) : day;
}

/** A phase's dates as written on the Roadmap. Only dates you entered are shown; '…' stands for a missing side. */
export function phaseDates({ start, end }: { start?: string; end?: string }): string | undefined {
  if (!start && !end) return undefined;
  return `${start ? fmtDay(start) : '…'} → ${end ? fmtDay(end) : '…'}`;
}
