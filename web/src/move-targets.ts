import type { Entity } from '../../shared/schema.ts';
import { buildTree, descendantIds, pathTo } from '../../shared/tree.ts';
import type { TreeNode } from '../../shared/tree.ts';

/** One place a component can be moved to: `id` is '' for the top level. */
export interface MoveTarget { id: string; label: string; here: boolean }

export const TOP_LEVEL = 'Top level (not inside anything)';

/**
 * The places a component can be moved to, in the order of the tree: the top level, then every component except itself
 * and what it holds. This only shortens the list; the planner still refuses a move inside itself or its contents.
 */
export function moveTargets(parts: Entity[], id: string): MoveTarget[] {
  const current = parts.find((p) => p.id === id)?.data.parent_id || '';
  const barred = new Set([id, ...descendantIds(parts, id)]);
  const out: MoveTarget[] = [{ id: '', label: TOP_LEVEL, here: current === '' }];
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (!barred.has(n.part.id)) out.push({ id: n.part.id, label: pathTo(parts, n.part.id).map((p) => p.title || 'Untitled').join(' › '), here: n.part.id === current });
      walk(n.children);
    }
  };
  walk(buildTree(parts));
  return out;
}
