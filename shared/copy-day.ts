// The name a project brought back from a daily safety copy gets: "My app (as on 9 Dec)". The server names the new
// project with it and the question in Settings shows it first, so both say the same.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "9 Dec" for the copy day "2026-12-09": the planner's local day the copy was made. */
export function copyDay(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** " (as on 9 Dec)": added to the name of a project brought back from that day's copy. */
export const asOn = (day: string) => ` (as on ${copyDay(day)})`;
