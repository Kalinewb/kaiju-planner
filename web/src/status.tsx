import { useImperativeHandle, useState } from 'react';
import type { Ref } from 'react';
import { KINDS, FEATURE_NEEDS_APPROVAL } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, ApiError } from './api.ts';
import { couldNot } from './could-not.ts';
import { Confirm, cx } from './ui.tsx';
import { offerStatusUndo } from './undo.ts';

/** Lets a page start the same change another way, such as a card dropped on a column. */
export interface StatusPicker { choose: (to: string) => void }

/** One status picker used everywhere. Shows errors, asks before Completed, and says why an option is locked. */
export function StatusControl({ entity, onChanged, className, selectClassName = '!w-auto', label = true, name, describedBy, guard = (go) => go(), request = async (send) => { await send(); }, disabled, onError, ref }: {
  entity: Entity; onChanged: (e: Entity) => void; className?: string; selectClassName?: string; label?: boolean;
  name?: string; // what a screen reader says for the picker, on a page with a picker for each record
  describedBy?: string; // the id of a line that explains the picker
  guard?: (go: () => void) => void; // may ask first, and runs `go` only if the change should happen
  request?: (send: () => Promise<boolean>) => Promise<void>; // may leave out `send`, so that a second press does nothing; `send` answers true when the change was made
  disabled?: boolean; // the page keeps the picker off
  onError?: (text: string) => void; // shows what went wrong in a place of the page's own, not under the picker; '' when a change starts
  ref?: Ref<StatusPicker>;
}) {
  const def = KINDS[entity.kind];
  const [err, setErr] = useState(''); const [askDone, setAskDone] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const choose = (to: string) => { if (!busy) guard(() => change(to)); };
  useImperativeHandle(ref, () => ({ choose }));
  if (!def.statuses) return null;
  const locked = (s: string) => {
    if (entity.approved) return false;
    if (entity.kind === 'feature') return FEATURE_NEEDS_APPROVAL.includes(s);
    if (entity.kind === 'decision' || entity.kind === 'brief') return s === 'Approved';
    return false;
  };
  const anyLocked = def.statuses.some(locked);
  async function change(to: string, confirmed = false) {
    const say = onError ?? setErr;
    await request(async () => {
      say(''); setBusy(true);
      try { const changed = await api.setStatus(entity.id, to, confirmed); offerStatusUndo(entity, to); onChanged(changed); setAskDone(null); return true; }
      catch (x) {
        if (confirmed) { setAskDone(null); say(couldNot(`Could not mark "${entity.title || 'this'}" as completed.`, x)); } // the question is answered; say what happened
        else if (x instanceof ApiError && x.body?.needsConfirmation) setAskDone(to);
        else say(couldNot(`The status of “${entity.title || 'this'}” was not changed.`, x));
        return false;
      }
      finally { setBusy(false); }
    });
  }
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {label && <label htmlFor={`status-${entity.id}`} className="font-medium">Status</label>}
        {/* Not `disabled` while saving: that drops the keyboard, and a question that follows could not give it back. */}
        {/* A picker with its own name has no id: the form of the same record may be open over the page, and the label there must find the picker there. */}
        <select id={name ? undefined : `status-${entity.id}`} aria-label={name ?? 'Status'} aria-describedby={describedBy} aria-disabled={busy} disabled={disabled} className={cx(selectClassName, 'aria-disabled:opacity-50')} value={entity.status} onChange={(ev) => choose(ev.target.value)}>
          {def.statuses.map((s) => <option key={s} value={s} disabled={locked(s)}>{s}{locked(s) ? ' (approve first)' : ''}</option>)}
        </select>
      </div>
      {anyLocked && <p className="text-xs text-muted">Some statuses unlock once you approve this {def.label.toLowerCase()}. Nothing is approved automatically.</p>}
      {err && <div role="alert" className="text-sm text-bad">{err}</div>}
      {askDone && <Confirm title="Mark as completed?" confirmLabel="Yes, it is completed" body={`Nothing is marked completed automatically. Please confirm that "${entity.title || 'this'}" is really finished.`} onConfirm={() => change(askDone, true)} onCancel={() => setAskDone(null)} />}
    </div>
  );
}
