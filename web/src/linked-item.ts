import { cloneElement, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { unsaved } from './unsaved.ts';

/**
 * Shows the record a link names. `openId` is what the side panel shows now ('new' for an empty form, null if closed).
 * The record already shown stays as it is; replacing a form that holds unsaved changes asks first.
 */
export function openLinked(openId: string | null, id: string, show: () => void, changes: Pick<typeof unsaved, 'leave'> = unsaved) {
  if (openId !== id) changes.leave({ by: 'opening another record' }, show);
}

/** A list read before the linked record was added does not have it yet, so it is read once more. */
export function useReloadForLink(linked: string | null, missing: boolean, reload: () => void) {
  // Only when the link changes: a list still being read for the first time needs no second request.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (linked && missing) reload(); }, [linked]);
}

/** What a page knows about a list it reads (useAsync): the rows, why a read failed, how many reads succeeded, and whether one is under way. */
export type LinkedList<T> = { data: T[] | null; error: string | null; reads: number; busy: boolean };

/**
 * Whether the list was read again since the link was first seen (`seen` is the number of reads then), and whether the last read failed.
 * Only a finished read that came after the link says anything about the record, and a failed one says nothing.
 */
export function linkedRead(list: Pick<LinkedList<unknown>, 'reads' | 'busy' | 'error'>, seen: number) {
  return { read: list.reads > seen && !list.busy, failed: !!list.error };
}

/**
 * What a page says about a link to a record:
 * 'none' (no link, or its record is in the list), 'loading' (the list is being read again), 'failed' (it could not be read),
 * 'gone' (it was read again and the record is not in it, so it is deleted or in the Trash).
 */
export type LinkedState = 'none' | 'loading' | 'failed' | 'gone';
export function linkedState(linked: string | null, found: boolean, list: Pick<LinkedList<unknown>, 'reads' | 'busy' | 'error'>, seen: number): LinkedState {
  if (!linked || found) return 'none';
  const { read, failed } = linkedRead(list, seen);
  if (failed) return 'failed';
  return read ? 'gone' : 'loading';
}

/**
 * Says why a linked record (?item=…, or another name) is not shown. Use it beside useLinkedItem and show <LinkedNotice> for its answer.
 * The page's own list is what is asked, so a read that failed is never taken for a record in the Trash.
 */
export function useLinkedRead<T>(list: LinkedList<T>, idOf: (row: T) => string, param = 'item'): LinkedState {
  const [search] = useSearchParams();
  const linked = search.get(param);
  // The number of reads when this link was first seen: only a read after that can say the record is gone.
  const [seen, setSeen] = useState({ linked, reads: list.reads });
  if (seen.linked !== linked) setSeen({ linked, reads: list.reads });
  const found = !!linked && !!list.data?.some((row) => idOf(row) === linked);
  return linkedState(linked, found, list, seen.linked === linked ? seen.reads : list.reads);
}

/** A link such as one in Search or the Change history (?item=…) opens that record. The address then loses ?item= (and keeps the rest, such as ?view=), so closing stays closed. */
export function useLinkedItem(list: Entity[] | null, shown: Entity | 'new' | null, show: (e: Entity) => void, reload: () => void) {
  const [search, setSearch] = useSearchParams();
  const linked = search.get('item');
  const found = linked ? list?.find((e) => e.id === linked) : undefined;
  useReloadForLink(linked, !!list && !found, reload);
  useEffect(() => {
    if (!found) return;
    setSearch((p) => { const n = new URLSearchParams(p); n.delete('item'); return n; }, { replace: true }); openLinked(shown === 'new' ? 'new' : shown?.id ?? null, found.id, () => show(found));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, setSearch]);
}

/** Wraps a redirect so that a link to one record (?item=…) still names it after the redirect. */
export function KeepLinkedItem({ children }: { children: ReactElement<{ to: string }> }) {
  const [search] = useSearchParams();
  const linked = search.get('item');
  if (!linked) return children;
  const to = children.props.to;
  return cloneElement(children, { to: `${to}${to.includes('?') ? '&' : '?'}item=${encodeURIComponent(linked)}` });
}
