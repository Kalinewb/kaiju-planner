import { cloneElement, useEffect } from 'react';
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
