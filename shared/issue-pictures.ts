// Pictures on issues: a picture is an ordinary screenshot record that names an issue in its hidden "issue_id" field.
import type { Entity } from './schema.ts';

type Shot = Pick<Entity, 'id' | 'created_at'> & { data: Record<string, string> };

/** The pictures of one issue, oldest first (ties keep the order they were given in). */
export function picturesOf<T extends Shot>(shots: T[], issueId: string): T[] {
  if (!issueId) return [];
  return shots.filter((s) => s.data.issue_id === issueId)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => (a.s.created_at < b.s.created_at ? -1 : a.s.created_at > b.s.created_at ? 1 : a.i - b.i))
    .map((x) => x.s);
}

/** How many pictures each issue has. An issue without pictures is not in the answer. */
export function pictureCounts(shots: Pick<Shot, 'data'>[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const s of shots) { const id = s.data.issue_id; if (id) counts[id] = (counts[id] ?? 0) + 1; }
  return counts;
}
