import type { Entity } from '../../shared/schema.ts';

/** The page a record is shown on. */
export function itemUrl(e: Entity): string {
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
