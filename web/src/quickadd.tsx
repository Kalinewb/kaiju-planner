import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { pathTo } from '../../shared/tree.ts';
import { DETAILS_FIELD } from '../../shared/shared-words.ts';
import { api } from './api.ts';
import { Button, cx, segmentClass, LoadState, useAsync, useLayer, useTabInside, useUnsaved } from './ui.tsx';
import { holdFocus } from './panel.ts';
import { addBoxQuestion } from './unsaved.ts';
import { isOnTop } from './layers.ts';
import { dismiss, toast } from './toast.tsx';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { nextTab } from './tabs.tsx';
import { routeParts } from './page-title.ts';
import { connection } from './connection.ts';
import { addNote, deviceSwitchOn } from './held-notes.ts';
import { NO_COMPONENT } from './no-component.ts';
import type { PastedState } from './pasted-list.tsx';

export type QuickKind = 'feature' | 'issue' | 'task';
// An idea is a new feature that nobody has approved yet, so people see the word "Idea" for it.
const LABEL: Record<QuickKind, string> = { feature: 'Idea', issue: 'Issue', task: 'Task' };
const HINT: Record<QuickKind, string> = { feature: 'Something it could do…', issue: 'What is wrong…', task: 'A piece of work to do…' };
const IDEA_NOTE = 'Your idea is saved as a new feature, so it is not counted as an open issue.';

export { DETAILS_FIELD };

/** `details`: more words that belong with the name, kept word for word in the record's description (an issue's problem). */
export async function createQuick(projectId: string, kind: QuickKind, title: string, partId: string, details?: string) {
  const name = title.trim();
  const more: Record<string, string> = details?.trim() ? { [DETAILS_FIELD[kind]]: details } : {};
  if (kind === 'issue') return api.create({ kind, project_id: projectId, data: { name, part_id: partId, type: 'Bug', severity: 'Not set', ...more } });
  return api.create({ kind, project_id: projectId, data: { name, part_id: partId, ...more } });
}

/** Where "Open" on the "Added …" message goes: the new idea, issue or task itself (a task opens on the Tasks page). */
const addedUrl = (base: string, kind: QuickKind, id: string) =>
  kind === 'feature' ? `${base}/features/${id}` : kind === 'issue' ? `${base}/issues?issue=${id}` : `${base}/tasks?item=${id}`;

/**
 * The choice of what to add, as a radio group: one Tab stop (on the chosen one), then the arrow keys, Home and End move it.
 * `fill`: the choices share the whole width, as in the Quick add window.
 */
export function KindPicker({ kinds, value, onChange, fill = false }: { kinds: QuickKind[]; value: QuickKind; onChange: (kind: QuickKind) => void; fill?: boolean }) {
  const buttonClass = fill ? 'flex-1 rounded-md px-3 py-1.5 text-sm' : 'rounded-md px-2.5 py-1 text-sm';
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.altKey || e.ctrlKey || e.metaKey) return; // for example Alt+Left, the browser's Back
    // A radio group takes Up and Down as well as Left and Right.
    const key = e.key === 'ArrowUp' ? 'ArrowLeft' : e.key === 'ArrowDown' ? 'ArrowRight' : e.key;
    const to = nextTab(key, index, kinds.length);
    if (to === null) return;
    e.preventDefault();
    onChange(kinds[to]);
    buttons.current[to]?.focus();
  }
  return (
    <div className="flex gap-1 rounded-lg bg-sunken p-1" role="radiogroup" aria-label="What to add">
      {kinds.map((k, i) => <button key={k} ref={(el) => { buttons.current[i] = el; }} type="button" role="radio" aria-checked={value === k} tabIndex={value === k ? 0 : -1}
        onClick={() => onChange(k)} onKeyDown={(e) => onKeyDown(e, i)} className={cx(buttonClass, segmentClass(value === k))}>{LABEL[k]}</button>)}
    </div>);
}

/**
 * What a failed Quick add offers. 'keep': the planner could not be reached and "Write ideas without a connection" is on
 * for this device, so the words can be kept here. 'message': only the planner's own message.
 */
export function quickAddFailure(error: unknown, switchOn: boolean, lost: boolean): 'keep' | 'message' {
  if (!switchOn) return 'message';
  return (error as { status?: unknown } | null)?.status === 0 || lost ? 'keep' : 'message';
}

export const NOT_REACHED = "Not added: your planner can't be reached.";
export const KEPT = "Kept on this device. Add it when you're connected again.";

/** What is in a Quick add form right now: Keep on this device reads it when pressed, not when adding failed. */
interface Latest { title: string; kind: QuickKind; project: { id: string; title: string }; partId: string; partTitle?: string }

/** Says why adding failed and returns the message, so the next try can take it away. */
function showFailure(error: unknown, latest: { current: Latest }, clear: () => void): number {
  if (quickAddFailure(error, deviceSwitchOn(), connection.lost()) === 'message') return toast((error as Error).message, { tone: 'bad' });
  return toast(NOT_REACHED, { tone: 'bad', action: { label: 'Keep on this device', run: () => keepOnDevice(latest.current, clear) } });
}

/** Keeps the words exactly as typed, with what they were for. Only once they are kept is the box emptied. */
function keepOnDevice({ title, kind, project, partId, partTitle }: Latest, clear: () => void) {
  const kept = addNote({ text: title, kind, project_id: project.id, project_title: project.title, ...(partId ? { part_id: partId, part_title: partTitle } : {}), tried: new Date().toISOString() });
  if (!kept.ok) { toast(kept.message, { tone: 'bad' }); return; }
  clear();
  toast(KEPT);
}

/** "Paste a list": its state. The rest is in pasted-list.tsx, fetched only while the setting is on. */
function usePasting() {
  const { expState } = useProject();
  const on = typeof expState === 'object' && expState.paste_list;
  const [code, setCode] = useState<typeof import('./pasted-list.tsx')>();
  const [list, set] = useState<PastedState | null>(null);
  // If the code cannot be fetched, pasting works as usual.
  useEffect(() => { if (on) import('./pasted-list.tsx').then(setCode, () => {}); }, [on]);
  return { open: !!list, close: () => set(null), at: on ? code?.pasting(list, set) : undefined };
}

/** One line to add an idea (a new feature), an issue or a task. Enter adds it. */
export function QuickAdd({ kinds = ['feature', 'issue', 'task'], partId, className }: { kinds?: QuickKind[]; partId?: string; className?: string }) {
  const { project } = useProject();
  const scope = useScope();
  const nav = useNavigate();
  const [kind, setKind] = useState<QuickKind>(kinds[0]);
  const [title, setTitle] = useState(''); const [busy, setBusy] = useState(false);
  const paste = usePasting();
  useUnsaved(!!title.trim() || paste.open, undefined, undefined, addBoxQuestion(`Add ${LABEL[kind].toLowerCase()}`));
  const part = partId ?? scope.nodeId ?? '';
  const note = useId();
  const latest = useRef<Latest>(null!);
  latest.current = { title, kind, project: { id: project.id, title: project.title }, partId: part };
  // The message about the last try: the next try, or leaving the page, takes it away, so Keep never saves discarded words.
  const failure = useRef(0);
  useEffect(() => () => dismiss(failure.current), []);
  async function add() {
    if (!title.trim() || busy) return;
    setBusy(true);
    dismiss(failure.current);
    try {
      const e = await createQuick(project.id, kind, title, part);
      setTitle('');
      const to = addedUrl(scope.base || `/p/${project.id}`, kind, e.id);
      toast(`Added ${LABEL[kind].toLowerCase()} “${e.title}”.`, { action: { label: 'Open', run: () => nav(to) } });
    } catch (x) { failure.current = showFailure(x, latest, () => setTitle('')); } finally { setBusy(false); }
  }
  return (
    <form className={cx('flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-2', className)} onSubmit={(e) => { e.preventDefault(); add(); }} onKeyDown={paste.at?.onKeyDown} aria-label="Quick add">
      {kinds.length > 1 && <KindPicker kinds={kinds} value={kind} onChange={setKind} />}
      <input aria-label={`New ${LABEL[kind].toLowerCase()} title`} className="min-w-48 flex-1" aria-describedby={kind === 'feature' ? note : undefined} placeholder={HINT[kind]} value={title} onChange={(e) => setTitle(e.target.value)} onPaste={paste.at?.onPaste} />
      <Button variant="primary" disabled={busy || !title.trim()}>+ Add {LABEL[kind].toLowerCase()}</Button>
      {kind === 'feature' && <p id={note} className="w-full px-1 text-sm text-muted">{IDEA_NOTE}</p>}
      {paste.at?.panel({ kind, project, partId: part, base: scope.base || `/p/${project.id}`, setTitle })}
    </form>
  );
}

/** The header button: add from anywhere in a project, choosing the component. */
export function QuickAddDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { project } = useProject();
  const scope = useScope();
  // Null until the list has been read, so that a failed read is not taken for a project without components.
  const parts = useAsync(() => (open ? api.list({ project: project.id, kind: 'part' }) : Promise.resolve(null)), [open, project.id]);
  const [kind, setKind] = useState<QuickKind>('feature'); const [title, setTitle] = useState(''); const [part, setPart] = useState('');
  // The dialog is drawn outside any component's pages, so the component being looked at is read from the address.
  const here = routeParts(useLocation().pathname).nid ?? scope.nodeId ?? '';
  // Each opening starts at that component. A title kept from last time keeps the choice made for it.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open && !title.trim()) setPart(here); }
  const [busy, setBusy] = useState(false);
  // A second Enter can arrive before the screen shows that the first is being saved.
  const sending = useRef(false); const failure = useRef(0);
  const latest = useRef<Latest>(null!);
  useEffect(() => () => dismiss(failure.current), []);
  const nav = useNavigate();
  const note = useId();
  const dialog = useRef<HTMLDivElement>(null);
  // Tab and Escape belong to whatever is on top: Quick add, or a question that opened over it (layers.ts).
  // Read while drawing: by the time effects run, autoFocus has already moved the keyboard into the title.
  const from = useRef<HTMLElement | null>(null);
  if (!open) from.current = null; else if (!from.current) from.current = (typeof document === 'undefined' ? null : document.activeElement) as HTMLElement | null;
  const field = useRef<HTMLInputElement>(null);
  useLayer(dialog, from.current, open);
  useTabInside(dialog, open);
  // Closing it gives the keyboard back to the button that opened it, or to where that one was taken from (layers.ts).
  useEffect(() => (open ? holdFocus<HTMLElement>({ contains: () => false, focus: () => field.current?.focus() }, from.current) : undefined), [open]);
  // Closing the dialog keeps the title for next time; choosing "Discard changes" when a page is left empties and closes it.
  const paste = usePasting();
  useUnsaved(open && (!!title.trim() || paste.open), () => { setTitle(''); paste.close(); onClose(); }, undefined, addBoxQuestion(`Add ${LABEL[kind].toLowerCase()}`));
  const P = parts.data ?? [];
  const options = P.map((p) => ({ id: p.id, label: pathTo(P, p.id).map((x) => x.title).join(' › ') })).sort((a, b) => a.label.localeCompare(b.label));
  const unlisted = !parts.data;
  const failed = unlisted && !!parts.error;
  // A component that is not in the list was deleted elsewhere: the whole project then, both on screen and when saving.
  const chosen = unlisted || P.some((p) => p.id === part) ? part : '';
  // Until the list has been read, nobody knows whether the chosen component is still there.
  const checking = !!part && unlisted && !failed;
  // Kept up to date while closed too: "Discard changes" empties the box then, and Keep must see that.
  latest.current = { title, kind, project: { id: project.id, title: project.title }, partId: chosen, partTitle: P.find((p) => p.id === chosen)?.title };
  if (!open) return null;
  async function add() {
    if (!title.trim() || sending.current || checking) return;
    sending.current = true; setBusy(true);
    dismiss(failure.current); // the message about an earlier try
    try {
      const e = await createQuick(project.id, kind, title, chosen);
      toast(`Added ${LABEL[kind].toLowerCase()} “${e.title}”.`, { action: { label: 'Open', run: () => nav(addedUrl(`/p/${project.id}`, kind, e.id)) } });
      setTitle(''); onClose();
    } catch (x) { failure.current = showFailure(x, latest, () => setTitle('')); } finally { sending.current = false; setBusy(false); }
  }
  return (
    <div ref={dialog} className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh] outline-none enter-layer" onClick={onClose} role="dialog" aria-modal="true" aria-label="Quick add" tabIndex={-1}
      // Escape closes it wherever in the box the keyboard is, unless a question opened over it: that one takes the key.
      onKeyDown={(e) => { if (e.nativeEvent.isComposing || !isOnTop(dialog.current)) return; if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <form className="enter-question max-h-full w-full max-w-lg space-y-3 overflow-y-auto rounded-xl border border-line bg-panel p-4 shadow-2xl" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); add(); }} onKeyDown={paste.at?.onKeyDown}>
        <KindPicker kinds={['feature', 'issue', 'task']} value={kind} onChange={setKind} fill />
        <input ref={field} autoFocus readOnly={busy} aria-label="Title" aria-describedby={kind === 'feature' ? note : undefined} placeholder={HINT[kind]} value={title} onChange={(e) => setTitle(e.target.value)} onPaste={paste.at?.onPaste} />
        {kind === 'feature' && <p id={note} className="text-sm text-muted">{IDEA_NOTE}</p>}
        {failed && <LoadState error={`Could not load the list of components. ${parts.error}`} onRetry={parts.reload}>{!part && <p className="mt-2 text-sm text-muted">You can still add this to the whole project.</p>}</LoadState>}
        {(!failed || part) && <div><label htmlFor="qa-part" className="mb-1 block text-sm text-muted">Where does it belong?</label>
          <select id="qa-part" value={chosen} onChange={(e) => setPart(e.target.value)}><option value="">{NO_COMPONENT}</option>{unlisted && part && <option value={part}>The component you chose</option>}{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div>}
        {paste.at?.panel({ kind, project, partId: chosen, partTitle: latest.current.partTitle, waiting: checking, base: `/p/${project.id}`, setTitle })}
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy || checking || !title.trim()}>Add {LABEL[kind].toLowerCase()}</Button></div>
      </form>
    </div>
  );
}
