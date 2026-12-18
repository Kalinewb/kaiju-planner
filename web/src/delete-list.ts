import { KINDS } from '../../shared/schema.ts';

/** A record that points at the one about to be deleted, as the server lists it (`field` is the form label). */
export type Reference = { kind?: string; title: string; field: string };

/**
 * One line of the "These records use it" list: what the record is and its name, like "Issue: Key is stiff".
 * Never the form field it was found through: that label means little to someone who did not build the form.
 * A component that lives inside the deleted one says where it goes, because the server moves it up a level.
 */
export function referenceLine(r: Reference): string {
  const def = r.kind ? KINDS[r.kind] : undefined;
  const line = `${def?.label ?? 'Record'}: ${r.title || 'Untitled'}`;
  const inside = def?.fields.some((f) => f.key === 'parent_id' && f.label === r.field);
  return inside ? `${line} (moves to the top level)` : line;
}
