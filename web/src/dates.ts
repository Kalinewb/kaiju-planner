/** A date entered without a time (YYYY-MM-DD), as that same day in every time zone. Anything else is shown as written. */
export function fmtDay(day: string) {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day) ?? [];
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  // A day that does not exist, such as 31 February, would roll over into the next month.
  return date.getMonth() === Number(m) - 1 && date.getDate() === Number(d) ? date.toLocaleDateString(undefined, { dateStyle: 'medium' }) : day;
}
