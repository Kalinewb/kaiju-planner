// Read first: a feature as a short page to read, before any form. Pure rules are in shared/readView.ts.
import { useEffect, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { KINDS, hasUnapprovedChanges } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { EarlierImportNote } from './import-note.tsx';
import { readSections, statusLine } from '../../shared/readView.ts';
import { api, newerRecord } from './api.ts';
import { ApproveConfirm } from './EntityEditor.tsx';
import { StatusControl } from './status.tsx';
import { saveMessage } from './save-feedback.ts';
import { toast } from './toast.tsx';
import { Button, Card, fmtDate, LoadState, useAsync } from './ui.tsx';
import { TurnedDownEdits } from './turned-down.tsx';
import { detailValue } from '../../shared/needsPage.ts';
import { pathTo } from '../../shared/tree.ts';
import { ChangesToggle, describeFrom } from './what-changed.tsx';

/** The first field the owner marked as unclear or not decided, in the order the form shows them. */
export function firstFlagged(entity: Pick<Entity, 'flags'>): { key: string; label: string; count: number } | null {
  const flagged = KINDS.feature.fields.filter((f) => !f.hidden && entity.flags[f.key]);
  return flagged.length ? { key: flagged[0].key, label: flagged[0].label, count: flagged.length } : null;
}

/** In edit mode, an address ending in #f-<field> scrolls to that field and puts the keyboard in it. */
export function useFocusFlagged(active: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (!active || !hash.startsWith('#f-')) return;
    const field = document.getElementById(hash.slice(1));
    if (!field) return;
    field.scrollIntoView({ block: 'center' });
    field.focus();
  }, [active, hash]);
}

/** Plain text as written: line breaks kept, long words wrapped, nothing cut off and no inner scroll box. */
const TEXT = 'whitespace-pre-wrap break-words';

export function ReadView({ entity, openIssues, onChanged, compare = false, parts }: {
  entity: Entity; openIssues: number; onChanged: (e: Entity) => void;
  /** The "What changed" switch (experimental) is on. */
  compare?: boolean;
  /** The components, once they have arrived, to name the one a feature belongs to. */
  parts?: Entity[];
}) {
  const lineId = `status-line-${useId()}`;
  const { pathname } = useLocation();
  // While the question is open, this is the version that was on screen when Approve was pressed.
  const [ask, setAsk] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const view = readSections('feature', entity);
  const flagged = firstFlagged(entity);
  const unapproved = hasUnapprovedChanges(entity);
  async function approve() {
    const shown = ask;
    setAsk(''); setBusy(true); setErr('');
    try { const e = await api.approve(entity.id, shown); toast(saveMessage('approve', e)); onChanged(e); }
    catch (x) { const newer = newerRecord(x); if (newer) onChanged(newer); setErr((x as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <StatusControl entity={entity} onChanged={onChanged} describedBy={lineId} />
          <p id={lineId} className="mt-1 text-sm text-muted">{statusLine(entity, openIssues)}</p>
        </div>
        {(!entity.approved || unapproved) && <Button variant="primary" disabled={busy} onClick={() => setAsk(entity.updated_at)}>{entity.approved ? 'Approve these changes' : 'Approve'}</Button>}
      </div>
      {!entity.approved && <p className="mt-3 text-sm text-warn">{view.sections.length
        ? 'Not approved yet. Press Approve when the text below is right.'
        : 'Not approved yet. Nothing is written yet. Press Edit to write it.'}</p>}
      {entity.approved && unapproved && <p className="mt-3 text-sm text-warn">You have changes that are not approved yet. The approved version ({fmtDate(entity.approved_at)}) stays until you approve these edits.</p>}
      {compare && entity.approved && unapproved && <ChangesToggle entity={entity} describe={describeFrom(parts ?? [], !!parts)}>Show what changed</ChangesToggle>}
      {err && <div role="alert" className="mt-3 break-words text-bad">{err}</div>}
      {flagged && (
        <p className="mt-3 text-sm">
          {flagged.count === 1 ? 'One field is marked as unclear.' : `${flagged.count} fields are marked as unclear.`}{' '}
          <Link className="tap-link text-accent underline" to={`${pathname}?edit=1#f-${flagged.key}`}>Open “{flagged.label}” to fix it</Link>
        </p>)}
      {view.sections.map((s) => (
        <section key={s.title} className="mt-4">
          <h2 className="mb-1 font-semibold">{s.title}</h2>
          {s.list ? <ul className="list-disc space-y-1 pl-5">{s.list.map((l, i) => <li key={i} className={TEXT}>{l}</li>)}</ul> : <p className={TEXT}>{s.text}</p>}
        </section>))}
      {view.missingImportant.length > 0 && <p className="mt-4 text-sm text-muted">Not written yet: {view.missingImportant.join(', ')}. Press Edit to add {view.missingImportant.length === 1 ? 'it' : 'them'}.</p>}
      {view.details.length > 0 && (
        <details className="mt-4 rounded-lg border border-line p-3">
          <summary className="cursor-pointer select-none text-sm font-medium text-muted pointer-coarse:min-h-11">Details ({view.details.length})</summary>
          <div className="mt-3 space-y-3">{view.details.map((d) => <div key={d.key}><div className="text-sm font-medium">{d.label}</div>{d.text && <p className={TEXT}>{d.text}</p>}{d.earlier && <EarlierImportNote notes={d.earlier} on={d.earlierOn} />}</div>)}</div>
        </details>)}
      {ask && <ApproveConfirm label={KINDS.feature.label} approvedBefore={!!entity.approved} onConfirm={approve} onCancel={() => setAsk('')} />}
    </Card>
  );
}

/** What was approved before, newest first, then any edits turned down. Shown in the edit page's side card and under History on the read page. */
export function ApprovedVersions({ entity, revisions, parts }: { entity: Entity; revisions: { id: string; approved_at: string; data: Record<string, string> }[]; parts?: { data: Entity[] | null; error?: unknown } }) {
  // Only a component list that arrived without an error can say that a component was removed.
  const loaded = !!parts?.data && !parts.error;
  const pathOf = (id: string) => pathTo(parts?.data ?? [], id).map((x) => x.title || 'Untitled').join(' › ');
  const line = (k: string, v: string) => `${KINDS.feature.fields.find((x) => x.key === k)?.label ?? 'Other detail'}: ${detailValue(k, v, pathOf, loaded)}`;
  return (
    <>
      {entity.approved ? <p className="text-sm">Current: approved {fmtDate(entity.approved_at)}</p> : <p className="text-sm text-muted">Not approved yet.</p>}
      {revisions.map((r) => <details key={r.id} className="mt-1 text-sm"><summary className="cursor-pointer">Earlier: {fmtDate(r.approved_at)}</summary><pre className="mt-1 whitespace-pre-wrap rounded bg-sunken p-2 text-xs">{Object.entries(r.data).filter(([, v]) => v).map(([k, v]) => line(k, v)).join('\n\n')}</pre></details>)}
      <TurnedDownEdits entity={entity} />
    </>
  );
}

/** Rendered only while History is open, so the list is asked for only when someone looks. */
export function FeatureHistory({ entity, projectId, revisions, parts }: { entity: Entity; projectId: string; revisions: { id: string; approved_at: string; data: Record<string, string> }[]; parts?: { data: Entity[] | null; error?: unknown } }) {
  const h = useAsync(() => api.history(projectId), [projectId, entity.updated_at]);
  const mine = (h.data ?? []).filter((i) => i.entity_id === entity.id);
  return (
    <div className="mt-3 space-y-3">
      <ApprovedVersions entity={entity} revisions={revisions} parts={parts} />
      {h.data ? (
        mine.length ? <ul className="space-y-1 text-sm">{mine.map((i) => <li key={i.id} className="break-words">{i.summary} <span className="text-xs text-muted">· {i.actor} · {fmtDate(i.at)}</span></li>)}</ul>
          : <p className="text-sm text-muted">No changes recorded yet.</p>
      ) : <LoadState error={h.error ? 'Could not load the changes. Check your connection, then press Try again.' : null} onRetry={h.reload} />}
    </div>
  );
}
