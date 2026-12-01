/** The line under the search box that says where the search stands, or nothing when there are results to show. */
export function searchNote({ query, busy, failed, count }: { query: string; busy: boolean; failed: boolean; count: number }): string | null {
  if (query.trim().length < 2) return 'Type at least two letters. Arrow keys to choose, Enter to open.';
  if (busy) return 'Searching…';
  if (failed) return 'Search is not working right now. Check your connection, then try again.';
  return count === 0 ? 'Nothing found.' : null;
}
