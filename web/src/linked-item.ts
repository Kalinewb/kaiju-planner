import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';

/** A link such as one in the Change History (?item=…) opens that record. The address is then cleared, so closing stays closed. */
export function useLinkedItem(list: Entity[] | null, open: (e: Entity) => void) {
  const [search, setSearch] = useSearchParams();
  const linked = search.get('item');
  const found = linked ? list?.find((e) => e.id === linked) : undefined;
  useEffect(() => {
    if (!found) return;
    open(found); setSearch({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, setSearch]);
}
