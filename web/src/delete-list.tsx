import { referenceLine } from './delete-list.ts';
import type { Reference } from './delete-list.ts';

/** The list under "These records use it" in a delete warning, shared by the record form and a component's Delete. */
export function UsedByList({ references }: { references: Reference[] }) {
  return <ul className="mt-2 list-disc pl-5">{references.map((r, i) => <li key={i}>{referenceLine(r)}</li>)}</ul>;
}
