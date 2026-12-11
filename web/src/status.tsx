import { useState } from 'react';
import { KINDS, FEATURE_NEEDS_APPROVAL } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, ApiError } from './api.ts';
import { couldNot } from './could-not.ts';
import { Confirm, cx } from './ui.tsx';
import { offerStatusUndo } from './undo.ts';

/** One status picker used everywhere. Shows errors, asks before Completed, and says why an option is locked. */
export function StatusControl({ entity, onChanged, className, label = true, describedBy, guard = (go) => go() }: {
  entity: Entity; onChanged: (e: Entity) => void; className?: string; label?: boolean;
  describedBy?: string; // the id of a line that explains the picker
  guard?: (go: () => void) => void; // may ask first, and runs `go` only if the change should happen
}) {
  const def = KINDS[entity.kind];
  const [err, setErr] = useState(''); const [askDone, setAskDone] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  if (!def.statuses) return null;
  const locked = (s: string) => {
    if (entity.approved) return false;
    if (entity.kind === 'feature') return FEATURE_NEEDS_APPROVAL.includes(s);
    if (entity.kind === 'decision' || entity.kind === 'brief') return s === 'Approved';
    return false;
  };
  const anyLocked = def.statuses.some(locked);
  async function change(to: string, confirmed = false) {
    setErr(''); setBusy(true);
    try { const changed = await api.setStatus(entity.id, to, confirmed); offerStatusUndo(entity, to); onChanged(changed); setAskDone(null); }
    catch (x) {
      if (confirmed) { setAskDone(null); setErr(couldNot(`Could not mark "${entity.title || 'this'}" as completed.`, x)); } // the question is answered; say what happened
      else if (x instanceof ApiError && x.body?.needsConfirmation) setAskDone(to);
      else setErr(couldNot(`The status of “${entity.title || 'this'}” was not changed.`, x));
    }
    finally { setBusy(false); }
  }
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {label && <label htmlFor={`status-${entity.id}`} className="font-medium">Status</label>}
        {/* Not `disabled` while saving: that drops the keyboard, and a question that follows could not give it back. */}
        <select id={`status-${entity.id}`} aria-label="Status" aria-describedby={describedBy} aria-disabled={busy} className="!w-auto aria-disabled:opacity-50" value={entity.status} onChange={(ev) => { const to = ev.target.value; if (!busy) guard(() => change(to)); }}>
          {def.statuses.map((s) => <option key={s} value={s} disabled={locked(s)}>{s}{locked(s) ? ' (approve first)' : ''}</option>)}
        </select>
      </div>
      {anyLocked && <p className="text-xs text-muted">Some statuses unlock once you approve this {def.label.toLowerCase()}. Nothing is approved automatically.</p>}
      {err && <div role="alert" className="text-sm text-bad">{err}</div>}
      {askDone && <Confirm title="Mark as completed?" confirmLabel="Yes, it is completed" body={`Nothing is marked completed automatically. Please confirm that "${entity.title || 'this'}" is really finished.`} onConfirm={() => change(askDone, true)} onCancel={() => setAskDone(null)} />}
    </div>
  );
}
