// The edits turned down with No on Needs you (server/store.ts turnDownEdit), kept on the record's page so their text can be used again.
import type { Entity } from '../../shared/schema.ts';
import { TURNED_DOWN_HEADING, turnedDownFields } from '../../shared/needsPage.ts';
import { pathTo } from '../../shared/tree.ts';
import { api } from './api.ts';
import { fmtDate, useAsync } from './ui.tsx';

/** The same fields as on screen, as one text: "Label: text", with a blank line between fields. */
export function turnedDownText(kind: string, data: Record<string, string>, pathOf: (id: string) => string = () => '', loaded = false): string {
  return turnedDownFields(kind, data, pathOf, loaded).map((f) => `${f.label}: ${f.text}`).join('\n\n');
}

/** Nothing at all for a record that never had an edit turned down. Only an approved record can have one. */
export function TurnedDownEdits({ entity }: { entity: Pick<Entity, 'id' | 'kind' | 'project_id' | 'approved' | 'updated_at'> }) {
  const list = useAsync(() => (entity.approved ? api.turnedDown(entity.id) : Promise.resolve([])), [entity.id, entity.updated_at, !!entity.approved]);
  // The components are only needed to name them, so they are asked for once there is an edit to show.
  const any = !!list.data?.length;
  const parts = useAsync(() => (any && entity.project_id ? api.list({ project: entity.project_id, kind: 'part' }) : Promise.resolve(null)), [entity.project_id, any]);
  const pathOf = (id: string) => pathTo(parts.data ?? [], id).map((x) => x.title || 'Untitled').join(' › ');
  const loaded = !!parts.data && !parts.error;
  if (list.error) return <p role="status" className="mt-2 text-sm text-muted">Could not load the edits you turned down. Reload the page to try again.</p>;
  if (!list.data?.length) return null;
  return (
    <section className="mt-3" aria-label={TURNED_DOWN_HEADING}>
      <h3 className="text-sm font-medium">{TURNED_DOWN_HEADING}</h3>
      <p className="text-xs text-muted">To use one again, copy the text you need and paste it in when you edit.</p>
      {list.data.map((t) => (
        <details key={t.id} className="mt-1 text-sm">
          <summary className="cursor-pointer pointer-coarse:min-h-11">Turned down {fmtDate(t.at)}{t.actor && t.actor !== 'You' ? ` by ${t.actor}` : ''}</summary>
          <dl className="mt-1 space-y-2 break-words rounded-lg bg-sunken p-3">
            {turnedDownFields(entity.kind, t.data, pathOf, loaded).map((x) => (
              <div key={x.key}><dt className="inline text-muted">{x.label}: </dt><dd className="inline whitespace-pre-wrap">{x.text}</dd></div>))}
          </dl>
        </details>))}
    </section>
  );
}
