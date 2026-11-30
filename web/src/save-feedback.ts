// The short confirmation the shared editor shows after something worked. Failures never use these:
// they show the error inside the form.
import { KINDS } from '../../shared/schema.ts';

export type SaveAction = 'save' | 'create' | 'approve';

export function saveMessage(action: SaveAction, record: { kind: string; title: string }): string {
  if (action === 'save') return 'Saved.';
  const name = `"${record.title.trim() || 'Untitled'}"`;
  return action === 'create' ? `Created ${KINDS[record.kind].label.toLowerCase()} ${name}.` : `Approved ${name}.`;
}
