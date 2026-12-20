import { useId, useRef, useState } from 'react';
import { KINDS, fieldCategory, hasUnapprovedChanges } from '../../shared/schema.ts';
import { descendantIds, pathTo } from '../../shared/tree.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, ApiError, newerRecord } from './api.ts';
import { foldImportNote } from '../../shared/import-note.ts';
import { Button, CategoryBadge, Confirm, cx, fmtDate, useAsync, useUnsaved } from './ui.tsx';
import { changedFields, hasChanges, rebase, unsaved } from './unsaved.ts';
import { StatusControl } from './status.tsx';
import { Comments } from './comments.tsx';
import { removeWithUndo } from './undo.ts';
import { toast } from './toast.tsx';
import { saveMessage } from './save-feedback.ts';
import { TurnedDownEdits } from './turned-down.tsx';
import { emptyRefLabel } from './no-component.ts';
import { ChangesToggle, describeFrom } from './what-changed.tsx';
import { UsedByList } from './delete-list.tsx';
import type { Reference } from './delete-list.ts';

interface Props {
  entity?: Entity;           // existing record; omit to create
  kind: string;
  projectId?: string;
  options?: Record<string, Entity[]>; // records for ref fields, keyed by kind
  initial?: Record<string, string>;
  onSaved: (e: Entity) => void;
  onDeleted?: () => void;
  extraActions?: React.ReactNode;
  beforeActions?: React.ReactNode; // drawn just above the Save row, inside the form
}

/** The question asked before approving a record. The edit form and the read page ask it in the same words.
 *  `approvedBefore` is true when the record already has an approved version: only then is there an earlier one to keep. */
export function ApproveConfirm({ label, approvedBefore, onConfirm, onCancel }: { label: string; approvedBefore: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Confirm title={`Approve this ${label.toLowerCase()}?`} confirmLabel="Yes, approve"
      body={`Approving means you confirm the text above is correct. Only approved information is used as instructions for Claude Code.${approvedBefore ? ' Your earlier approved version is kept in the history.' : ''}`}
      onConfirm={onConfirm} onCancel={onCancel} />
  );
}

export function EntityEditor({ entity: given, kind, projectId, options = {}, initial, onSaved, onDeleted, extraActions, beforeActions }: Props) {
  const def = KINDS[kind];
  // A status change, "Keep as mine", a save and a refused approval answer with the record, shown at once. A status change
  // is not passed to `onSaved`, which closes some panels: the lists behind the form read themselves again after any change.
  const [restatused, setRestatused] = useState<Entity>();
  const entity = given && restatused?.id === given.id && restatused.updated_at >= given.updated_at ? restatused : given;
  const isFuture = entity?.data.origin === 'Future feature planning' || initial?.origin === 'Future feature planning';
  const fields = def.fields.filter((f) => !f.hidden && (!f.futureOnly || isFuture));
  const [data, setData] = useState<Record<string, string>>(() => ({ ...(entity?.data ?? initial ?? {}) }));
  const [flags, setFlags] = useState<Record<string, string>>(() => ({ ...(entity?.flags ?? {}) }));
  const [busy, setBusy] = useState(false);
  // Only for a save or create of its own, so the main button does not say 'Saving…' during an approval.
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const [askDelete, setAskDelete] = useState<null | { references: Reference[] }>(null);
  const [askApprove, setAskApprove] = useState(false);
  // What is saved, to compare with what is on screen: typing something and then undoing it is not a change.
  const [stored, setStored] = useState(() => ({ data, flags }));
  const [commentTyped, setCommentTyped] = useState(false);
  const [dropped, setDropped] = useState(0);
  // Only called once the person has agreed to lose a typed comment: it empties the comment box.
  const dropComment = () => { if (commentTyped) setDropped((n) => n + 1); };
  const defaults = Object.fromEntries(def.fields.filter((f) => f.type === 'select').map((f) => [f.key, f.options![0]]));
  const dirty = hasChanges(stored.data, data, defaults) || hasChanges(stored.flags, flags);
  const [gone, setGone] = useState(false); // deleted: nothing here is left to keep
  const form = useUnsaved(!gone && (dirty || commentTyped));

  // The record can be read again while the form is open, after a change here or one made somewhere else.
  const [seen, setSeen] = useState(entity?.updated_at);
  const [clash, setClash] = useState<string[]>([]);
  if (entity && entity.updated_at !== seen) {
    const d = rebase(stored.data, data, entity.data, defaults);
    const f = rebase(stored.flags, flags, entity.flags);
    setSeen(entity.updated_at); setData(d.values); setFlags(f.values); setStored({ data: entity.data, flags: entity.flags });
    setClash([...new Set([...clash, ...d.clashed, ...f.clashed])]);
  }
  /** Replaces everything in the fields with the record as it is. */
  const show = (e: Entity) => { setData({ ...e.data }); setFlags({ ...e.flags }); setStored({ data: e.data, flags: e.flags }); setClash([]); };
  const clashing = clash.filter((k) => hasChanges({ v: entity?.data[k], f: entity?.flags[k] }, { v: data[k], f: flags[k] }, { v: defaults[k] }))
    .map((k) => def.fields.find((f) => f.key === k)?.label ?? k);

  const set = (k: string, v: string) => setData((d) => ({ ...d, [k]: v }));
  const setFlag = (k: string, v: string) => setFlags((f) => { const n = { ...f }; if (v) n[k] = v; else delete n[k]; return n; });
  // The field just marked from the one list for the whole form: its mark box takes the keyboard, since the list goes back to its first line.
  const markedNext = useRef<string | null>(null);

  // `approving` is for saving as the first half of Approve: only over the version on screen, and with one message and
  // one `onSaved`, after both worked. So the panel stays open when either half is refused.
  async function save(approving = false): Promise<Entity | null> {
    // Save is greyed out without a name; however the form is sent, nothing is written and nothing says it was.
    if (nameMissing || (!approving && approvingNow.current)) return null;
    setBusy(true); setSending(!approving); setErr('');
    try {
      let e: Entity;
      if (entity) {
        e = await api.update(entity.id, { ...changedFields(stored, { data, flags }, defaults), ...(approving && { if_updated_at: entity.updated_at }) });
        setRestatused(e); // this is now the version on screen, whether or not `onSaved` hands it back
      } else {
        e = await api.create({ kind, project_id: projectId, data, flags });
      }
      if (!approving) toast(saveMessage(entity ? 'save' : 'create', e));
      setStored({ data, flags }); setClash([]); dropComment();
      if (approving) { form.dirty = commentTyped; return e; } // `approve` tells `onSaved`, once it has worked
      form.dirty = commentTyped; onSaved(e); return e;
    } catch (x) {
      const newer = newerRecord(x);
      if (newer) setRestatused(newer);
      setErr(newer ? 'This was changed somewhere else, so nothing was saved or approved. What you typed is still here. Read the newer text, then press Approve again.' : (x as Error).message);
      return null;
    } finally { setBusy(false); setSending(false); }
  }

  // From the confirmation until the planner answers: Approve, Save and Delete stay greyed out, and a second press sends nothing.
  const [approving, setApproving] = useState(false);
  const approvingNow = useRef(false);
  async function approve() {
    if (approvingNow.current) return;
    approvingNow.current = true; setApproving(true);
    try { await approveOnce(); } finally { approvingNow.current = false; setApproving(false); }
  }
  async function approveOnce() {
    setAskApprove(false);
    // The server refuses to approve a record with no name, but by then the save below would have stored the empty one.
    setErr(nameMissing ? 'Give it a name before approving.' : '');
    if (nameMissing) return;
    const saved = dirty || !entity ? await save(true) : entity;
    if (!saved) return;
    setBusy(true);
    try {
      const e = await api.approve(saved.id, saved.updated_at);
      dropComment();
      toast(saveMessage('approve', e));
      onSaved(e);
    } catch (x) {
      const newer = newerRecord(x);
      if (newer) setRestatused(newer);
      setErr((x as Error).message);
    } finally { setBusy(false); }
  }

  // One delete at a time: a second press of the question's button, before the first is answered, sends nothing.
  const deleting = useRef(false);
  async function del(force = false) {
    if (!entity || deleting.current) return;
    deleting.current = true; setErr('');
    try { await removeWithUndo(entity.id, entity.title, force); form.dirty = false; setGone(true); setAskDelete(null); onDeleted?.(); }
    catch (x) {
      if (x instanceof ApiError && x.status === 409 && x.body?.references) setAskDelete({ references: x.body.references });
      else {
        // Close the question so the message is not hidden behind it.
        setAskDelete(null);
        const name = `“${entity.title || 'Untitled'}”`;
        setErr(x instanceof ApiError && x.status === 404
          ? `${name} was already deleted somewhere else, so there is nothing left to delete. If you need it back, open the Trash page.`
          : `${name} was not deleted. ${(x as Error).message} Press Delete to try again.`);
      }
    } finally { deleting.current = false; }
  }

  // Choices for a "points to" field. A component cannot be placed inside itself or its own contents.
  const refOptions = (f: { key: string; refKind?: string }) => {
    // A task is offered approved features only, but the one it already points to stays listed, so the link shows and can be cleared.
    const approvedOnly = f.refKind === 'feature' && kind === 'task';
    const saved = entity ? stored.data[f.key] : undefined;
    const all = options[f.refKind!] ?? [];
    let list = all.filter((o) => !approvedOnly || o.approved || o.id === saved);
    if (f.refKind === 'part') {
      if (kind === 'part' && f.key === 'parent_id' && entity) { const bad = new Set([entity.id, ...descendantIds(all, entity.id)]); list = list.filter((o) => !bad.has(o.id)); }
      return list.map((o) => ({ id: o.id, label: pathTo(all, o.id).map((x) => x.title || 'Untitled').join(' › ') })).sort((a, b) => a.label.localeCompare(b.label));
    }
    return list.map((o) => ({ id: o.id, label: approvedOnly && !o.approved ? `${o.title} (not approved)` : o.title }));
  };

  const live = entity ? { ...entity, data, flags: flags as Entity['flags'] } : null;
  const unapproved = entity ? hasUnapprovedChanges({ data, approved: entity.approved }) : false;

  // Why Save or Create is greyed out. The name is the only field that has to be filled in.
  const nameMissing = !(data[def.titleField] ?? '').trim();
  const nameHint = useId();
  const nameLabel = def.fields.find((f) => f.key === def.titleField)!.label;
  // A saved record whose name was erased also says so at the name box, which can be far above the buttons.
  const nameErased = !!entity && nameMissing;
  const erasedWord = /name$/i.test(nameLabel) ? 'name' : /title$/i.test(nameLabel) ? 'title' : '';
  const askFor = nameErased && erasedWord ? `Give the ${def.label.toLowerCase()} a ${erasedWord}`
    : nameLabel === 'Name' || nameLabel === 'Title' ? `Give it a ${nameLabel.toLowerCase()} first` : `Fill in ${nameLabel} first`;

  const essential = fields.filter((f) => !f.advanced || f.futureOnly);
  const advanced = fields.filter((f) => f.advanced && !f.futureOnly);
  const advancedHasContent = advanced.some((f) => (data[f.key] ?? '').trim() || flags[f.key]);

  // "Mark a field as unclear" is offered once for the whole form and lists the fields that can be marked and are not yet.
  const canFlagField = (f: (typeof fields)[number]) => f.type !== 'select' && f.type !== 'ref' && f.type !== 'date';
  const unmarked = fields.filter((f) => canFlagField(f) && !flags[f.key]);

  const category = (key: string) => live ? fieldCategory(live, key) : flags[key] === 'clarify' ? 'clarify' : flags[key] === 'undecided' ? 'undecided' : 'user';
  // Text Claude wrote gets a dashed outline, which one line above the fields explains, so no field repeats a label.
  const byClaude = (key: string) => category(key) === 'ai' && !!(data[key] ?? '').trim();
  const claudeNote = useId();

  // The experimental switches are only read when there is something here they could change: text by Claude to offer
  // "Keep as mine" for, or saved edits to compare with the approved version.
  const hasClaudeText = !!entity && fields.some((f) => byClaude(f.key));
  const savedEdits = !!entity && hasUnapprovedChanges(entity);
  const wantsSwitches = hasClaudeText || savedEdits;
  const exp = useAsync(() => (wantsSwitches ? api.experimental() : Promise.resolve(null)), [wantsSwitches]);
  const [keepErr, setKeepErr] = useState<{ key: string; message: string } | null>(null);
  // Not offered for text changed on screen: saving that makes it yours anyway, and the saved text is not what you see.
  const canKeep = (key: string) => !!entity && exp.data?.keep_mine === true && byClaude(key) && data[key] === stored.data[key];

  /** Saves at once and touches no text, so whatever is typed elsewhere in the form stays unsaved. */
  async function keepMine(key: string) {
    setBusy(true); setKeepErr(null);
    try {
      setRestatused(await api.update(entity!.id, { keep_mine: key, if_updated_at: entity!.updated_at }));
      toast(`“${def.fields.find((f) => f.key === key)!.label}” is now marked as yours.`);
      document.getElementById(`f-${key}`)?.focus(); // the button goes away, so the keyboard stays on its field
    } catch (x) { setKeepErr({ key, message: (x as Error).message }); } finally { setBusy(false); }
  }

  function renderField(f: (typeof fields)[number]) {
    const cat = category(f.key);
    const ai = byClaude(f.key);
    const empty = !(data[f.key] ?? '').trim();
    const id = `f-${f.key}`;
    const canFlag = canFlagField(f);
    const needed = f.key === def.titleField && nameErased;
    // The Project definition page says an empty question reads 'Not answered yet'.
    const mark = { placeholder: kind === 'project' ? 'Not answered yet' : undefined, className: cx(ai && 'ai-suggestion'), 'aria-invalid': needed || undefined, 'aria-describedby': cx(needed && `${id}-need`, ai && `${id}-ai ${claudeNote}`) || undefined };
    return (
      <>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={id} className="font-medium">{f.label}</label>
          <span className="flex items-center gap-2">
            {ai && <span id={`${id}-ai`} className="sr-only">AI suggestion</span>}
            {cat !== 'user' && cat !== 'ai' && !(empty && !flags[f.key]) && <CategoryBadge cat={cat} />}
          </span>
        </div>
        {f.help && <p className="mb-1 text-xs text-muted">{f.help}</p>}
        {f.type === 'long' && entity && foldImportNote(kind, entity.status, data[f.key]).notes.length > 0 && (
          <p className="mb-1 text-xs text-muted">The line that starts “Status according to the import” is an older note from {entity.created_at ? fmtDate(entity.created_at) : 'the import'}. It is history, not the current status. You can leave it or delete it.</p>)}
        {f.type === 'long' ? (
          <textarea id={id} value={data[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} {...mark} />
        ) : f.type === 'select' ? (
          <select id={id} value={data[f.key] ?? f.options![0]} onChange={(e) => set(f.key, e.target.value)} {...mark}>
            {f.options!.filter((o) => !f.retired?.includes(o) || data[f.key] === o).map((o) => <option key={o}>{o}</option>)}
          </select>
        ) : f.type === 'ref' ? (
          <select id={id} value={data[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} {...mark}>
            <option value="">{emptyRefLabel(f.key)}</option>
            {refOptions(f).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        ) : f.type === 'date' ? (
          <input id={id} type="date" value={data[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} {...mark} />
        ) : (
          <>
            <input id={id} list={f.suggestions ? `${id}-list` : undefined} value={data[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)} {...mark} />
            {f.suggestions && <datalist id={`${id}-list`}>{f.suggestions.map((o) => <option key={o} value={o} />)}</datalist>}
          </>
        )}
        {needed && <p id={`${id}-need`} className="mt-1 text-sm text-bad">{askFor}.</p>}
        {canKeep(f.key) && (
          <div className="mt-1">
            <Button type="button" className="min-h-11" aria-label={`Keep as mine: ${f.label}`} disabled={busy} onClick={() => keepMine(f.key)}>Keep as mine</Button>
            {keepErr?.key === f.key && <p role="alert" className="mt-1 break-words text-sm text-bad">{keepErr.message}</p>}
          </div>
        )}
        {canFlag && flags[f.key] && (
          <div className="mt-1 flex items-center gap-2 text-xs">
            <select aria-label={`Mark ${f.label}`} className="!w-auto !py-0.5 text-xs" value={flags[f.key]} onChange={(e) => setFlag(f.key, e.target.value)}
              ref={(el) => { if (el && markedNext.current === f.key) { markedNext.current = null; el.focus?.(); } }}>
              <option value="clarify">Needs clarification</option><option value="undecided">Not decided</option>
            </select>
            <button type="button" className="text-muted underline" onClick={() => setFlag(f.key, '')}>Clear mark</button>
          </div>
        )}
      </>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); unsaved.keepComment(commentTyped, 'save', () => save()); }} className="space-y-4">
      {entity?.approved && unapproved && (
        <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          You have changes that are not approved yet. The approved version ({fmtDate(entity.approved_at)}) is unchanged until you approve these edits.
        </div>
      )}
      {savedEdits && exp.data?.what_changed === true && (
        <ChangesToggle entity={entity!} describe={describeFrom(Object.values(options).flat(), !!options.part?.length)}
          typing={hasChanges(stored.data, data, defaults)}>Show what changed</ChangesToggle>
      )}
      {/* Saving sends no status, so what is typed here can stay and be saved later without undoing this. */}
      {entity && def.statuses && <StatusControl entity={entity} onChanged={setRestatused} />}
      {fields.some((f) => byClaude(f.key)) && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <span aria-hidden="true" className="ai-suggestion h-4 w-6 shrink-0 rounded" />
          A dashed outline around a field means Claude wrote it.
          <span id={claudeNote} hidden>Claude wrote this.</span>
        </p>
      )}
      {essential.map((f) => <div key={f.key}>{renderField(f)}</div>)}
      {unmarked.length > 0 && (
        <div>
          <select id="mark-unclear" aria-label="Mark a field as unclear" className="min-h-11 !w-auto max-w-full text-sm text-muted" value=""
            onChange={(e) => { const key = e.target.value; if (!key) return; markedNext.current = key; setFlag(key, 'clarify'); }}>
            <option value="">+ Mark a field as unclear…</option>
            {unmarked.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </div>
      )}
      {advanced.length > 0 && (
        <details open={advancedHasContent} className="rounded-lg border border-line p-3">
          <summary className="cursor-pointer select-none text-sm font-medium text-muted">{kind === 'project' ? 'Optional questions' : 'More fields'} ({advanced.length}){!advancedHasContent && ' · all empty'}</summary>
          <div className="mt-3 space-y-4">{advanced.map((f) => <div key={f.key}>{renderField(f)}</div>)}</div>
        </details>
      )}
      {beforeActions}

      {entity && clashing.length > 0 && (
        <div role="alert" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          <p className="break-words">Also changed somewhere else while you were editing: {clashing.join(', ')}. What you typed is still here, and saving it replaces the newer text.</p>
          <Button type="button" className="mt-2 min-h-11" onClick={() => unsaved.leave({ by: 'replacing a form', form }, () => show(entity))}>Show the newer version</Button>
        </div>)}
      {approving && <p role="status" className="text-sm text-muted">Approving… please wait until the planner answers.</p>}
      {err && <div role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button variant="primary" type="submit" disabled={busy || approving || nameMissing} aria-describedby={nameMissing ? nameHint : undefined}>{sending ? (entity ? 'Saving…' : 'Creating…') : entity ? 'Save' : 'Create'}</Button>
        {def.approvable && entity && (entity.approved && !unapproved && !dirty
          ? <span className="inline-flex min-h-11 items-center text-sm text-ok"><span aria-hidden="true">✓&nbsp;</span>Approved {fmtDate(entity.approved_at)}</span>
          : <Button type="button" disabled={busy || approving} onClick={() => unsaved.keepComment(commentTyped, 'approve', () => setAskApprove(true))}>{entity.approved ? 'Approve these changes' : 'Approve'}</Button>)}
        {extraActions}
        {entity && <Button type="button" variant="danger" className="ml-auto" disabled={approving} onClick={() => setAskDelete({ references: [] })}>Delete</Button>}
        {nameMissing && <p id={nameHint} className={cx('w-full text-sm', nameErased ? 'text-bad' : 'text-muted')}>{askFor}. Everything else can be left empty.</p>}
      </div>
      {/* A feature lists these with its approved versions (read-view.tsx). */}
      {entity && kind !== 'feature' && <TurnedDownEdits entity={entity} />}
      {entity && <Comments key={dropped} entityId={entity.id} onTyped={setCommentTyped} />}

      {askApprove && entity && <ApproveConfirm label={def.label} approvedBefore={!!entity.approved} onConfirm={approve} onCancel={() => setAskApprove(false)} />}
      {askDelete && entity && (
        <Confirm danger title={`Delete “${entity.title}”?`} confirmLabel={askDelete.references.length ? 'Delete anyway' : 'Delete'}
          body={(
            <div className="space-y-2">
              {askDelete.references.length > 0 && (<>
                <p>These records use it. If you delete it, they stay but lose the connection:</p>
                <UsedByList references={askDelete.references} />
              </>)}
              <p>It moves to the trash, and you can undo it right after or restore it later from the Trash page.{kind === 'project' && ' Everything inside this project goes with it.'}</p>
            </div>)}
          onConfirm={() => del(askDelete.references.length > 0)} onCancel={() => setAskDelete(null)} />
      )}
    </form>
  );
}
