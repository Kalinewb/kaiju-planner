// The edits turned down with No on Needs you (server/store.ts turnDownEdit), kept on the record's page so their text can be used again.
import { KINDS } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { TURNED_DOWN_HEADING } from '../../shared/needsPage.ts';
import { api } from './api.ts';
import { fmtDate, useAsync } from './ui.tsx';

/** Each field of a turned-down edit with its label, as "Label: text"; empty fields are left out. */
export function turnedDownText(kind: string, data: Record<string, string>): string {
  const fields = KINDS[kind]?.fields ?? [];
  return Object.entries(data).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => `${fields.find((f) => f.key === k)?.label ?? k}: ${v}`).join('\n\n');
}

/** Nothing at all for a record that never had an edit turned down. Only an approved record can have one. */
export function TurnedDownEdits({ entity }: { entity: Pick<Entity, 'id' | 'kind' | 'approved' | 'updated_at'> }) {
  const list = useAsync(() => (entity.approved ? api.turnedDown(entity.id) : Promise.resolve([])), [entity.id, entity.updated_at, !!entity.approved]);
  if (list.error) return <p role="status" className="mt-2 text-sm text-muted">Could not load the edits you turned down. Reload the page to try again.</p>;
  if (!list.data?.length) return null;
  return (
    <section className="mt-3" aria-label={TURNED_DOWN_HEADING}>
      <h3 className="text-sm font-medium">{TURNED_DOWN_HEADING}</h3>
      <p className="text-xs text-muted">To use one again, copy the text you need and paste it in when you edit.</p>
      {list.data.map((t) => (
        <details key={t.id} className="mt-1 text-sm">
          <summary className="cursor-pointer">Turned down {fmtDate(t.at)}{t.actor && t.actor !== 'You' ? ` by ${t.actor}` : ''}</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-sunken p-2 text-xs">{turnedDownText(entity.kind, t.data)}</pre>
        </details>))}
    </section>
  );
}
