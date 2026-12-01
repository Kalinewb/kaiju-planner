/** Which branches of the sidebar's component tree are open, worked out apart from the layout so it can be tested. */
import type { Entity } from '../../shared/schema.ts';
import { pathTo } from '../../shared/tree.ts';

/** The id of the component the address is showing, if any (`/p/<project>/n/<component>/...`). */
export function openComponentId(pathname: string): string | undefined {
  return /^\/p\/[^/]+\/n\/([^/]+)/.exec(pathname)?.[1];
}

/**
 * The branches that start open: every component that holds the open one, and the open one itself
 * (so its own parts show). All other branches start folded, so a long tree stays short.
 */
export function branchesOpenFor(parts: Entity[], openId: string | undefined): Set<string> {
  return new Set(openId ? pathTo(parts, openId).map((p) => p.id) : []);
}

/** A branch is open when the person chose so; otherwise when it holds the open component. */
export function isBranchOpen(id: string, chosen: ReadonlyMap<string, boolean>, startOpen: ReadonlySet<string>): boolean {
  return chosen.get(id) ?? startOpen.has(id);
}
