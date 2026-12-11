// A QA edit the planner had not answered when the page was left or hidden (a save sent as the page closes may never
// arrive, a large one especially) is held on this device only until the planner answers. Logging out removes it.
// No React here, so it is tested without a browser.
import type { Entity } from '../../shared/schema.ts';

/**
 * `sent` are values already sent without an answer: the planner may have them, so finding one there later is not a
 * change made somewhere else (an untick after a tick that arrived, or notes typed on after a part that arrived).
 */
export interface KeptEdit { base: Entity; edits: Record<string, string>; sent?: Record<string, string>[] }
export interface Kept {
  put(id: string, edit: KeptEdit): void;
  drop(id: string): void;
}

const PREFIX = 'kaiju-unsent-qa:';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** `tab` keeps two open tabs from writing over each other's copy of the same checklist. */
export function createKept(storage: () => Store = () => localStorage, tab = Math.random().toString(36).slice(2)) {
  let stopped = false;
  const keyOf = (id: string) => `${PREFIX}${tab}:${id}`;
  const keys = () => {
    const s = storage();
    return Array.from({ length: s.length }, (_, i) => s.key(i)!).filter((k) => k.startsWith(PREFIX));
  };
  // A browser can block or fill its storage. Closing the tab still asks then (see warnBeforeUnload).
  const attempt = <T>(f: () => T): T | undefined => { try { return f(); } catch { return undefined; } };
  const remove = (key: string) => { attempt(() => storage().removeItem(key)); };
  return {
    put(id: string, edit: KeptEdit) {
      if (stopped) return;
      // An older copy must not stay behind if the newer one does not fit.
      try { storage().setItem(keyOf(id), JSON.stringify({ at: Date.now(), ...edit })); } catch { remove(keyOf(id)); }
    },
    drop(id: string) { remove(keyOf(id)); },
    /** What earlier pages left behind, oldest first. */
    others(): (KeptEdit & { key: string; id: string })[] {
      return (attempt(keys) ?? []).filter((key) => !key.startsWith(`${PREFIX}${tab}:`)).flatMap((key) => {
        const found = attempt(() => JSON.parse(storage().getItem(key)!) as KeptEdit & { at: number });
        return found?.base?.data && found.edits ? [{ ...found, key, id: found.base.id }] : [];
      }).sort((a, b) => a.at - b.at);
    },
    /** Whether this tab holds a copy for the checklist, so an older one can be removed. */
    has: (id: string) => attempt(() => storage().getItem(keyOf(id))) != null,
    remove,
    /** For logging out: removes every copy and writes no more. */
    clear() { stopped = true; for (const key of attempt(keys) ?? []) remove(key); },
  };
}

export const qaKept = createKept();
