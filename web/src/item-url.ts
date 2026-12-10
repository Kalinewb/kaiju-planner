import type { Entity } from '../../shared/schema.ts';

/** Kinds whose list page can open one record from the address. */
export const OPENS: Record<string, string> = { issue: 'issue', task: 'item', decision: 'item', doc: 'item', debt: 'item', phase: 'item', qa: 'item', shot: 'item', page: 'item' };

/** What an address is worked out from. */
type Linked = Pick<Entity, 'id' | 'kind' | 'project_id' | 'data'>;

/** The address that opens the record itself where its page can, not only the list it is in. */
export function openUrl(e: Linked): string {
  if (e.kind === 'project') return `/p/${e.id}/definition`;
  // A screen page that belongs to no component has no page of its own.
  if (e.kind === 'page' && !e.data.part_id) return `/p/${e.project_id}`;
  return itemUrl(e) + (Object.hasOwn(OPENS, e.kind) ? `?${OPENS[e.kind]}=${e.id}` : '');
}

/** The page a record is shown on. */
export function itemUrl(e: Linked): string {
  const pid = e.kind === 'project' ? e.id : e.project_id;
  switch (e.kind) {
    case 'project': return `/p/${pid}`;
    case 'part': return `/p/${pid}/n/${e.id}`;
    case 'feature': return `/p/${pid}/features/${e.id}`;
    case 'task': return `/p/${pid}/tasks`;
    case 'phase': return `/p/${pid}/roadmap`;
    case 'decision': return `/p/${pid}/decisions`;
    case 'doc': return `/p/${pid}/docs`;
    case 'debt': return `/p/${pid}/debt`;
    case 'issue': return `/p/${pid}/issues`;
    case 'page': return `/p/${pid}/n/${e.data.part_id}/design`;
    case 'qa': return e.data.part_id ? `/p/${pid}/n/${e.data.part_id}/qa` : `/p/${pid}/qa`;
    case 'shot': return e.data.part_id ? `/p/${pid}/n/${e.data.part_id}/looks` : `/p/${pid}/looks`;
    default: return `/p/${pid}`;
  }
}
