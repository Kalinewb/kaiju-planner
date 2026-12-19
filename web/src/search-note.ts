/** The line under the search box that says where the search stands, or nothing when there are results to show. */
export function searchNote({ query, busy, failed, count, touch = false }: { query: string; busy: boolean; failed: boolean; count: number; touch?: boolean }): string | null {
  // A touch screen has no arrow keys or Enter to name: it says to tap.
  if (query.trim().length < 2) return touch ? 'Type at least two letters, then tap a result to open it.' : 'Type at least two letters. Arrow keys to choose, Enter to open.';
  if (busy) return 'Searching…';
  if (failed) return 'Search is not working right now. Check your connection, then try again.';
  return count === 0 ? 'Nothing found.' : null;
}

/** The words in the empty search box: it finds issues and projects as well as the plan. Shorter on a phone, where a long line is cut off. */
export function searchPlaceholder(touch: boolean): string {
  return touch ? 'Search issues, projects, components…' : 'Search everything: issues, projects, components, features, decisions…';
}
