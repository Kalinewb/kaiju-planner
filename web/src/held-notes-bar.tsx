// What was kept on this device while the planner could not be reached: a bar that says so, and a panel that adds it.
// Nothing is sent until a person presses Add.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from './api.ts';
import { Button, Drawer, LinkButton, LoadState, fmtDate, useAsync } from './ui.tsx';
import { connection } from './connection.ts';
import { KindPicker, createQuick } from './quickadd.tsx';
import type { QuickKind } from './quickadd.tsx';
import { addAll, defaultProject, markTried, notesStamp, oncePerNote, readNotes, removeNote, restoreNote, sendNote, watchNotes } from './held-notes.ts';
import type { HeldNote, Sent } from './held-notes.ts';

const KINDS: QuickKind[] = ['feature', 'issue', 'task'];
const UNREADABLE = 'Notes kept on this device could not be read.';

/** What the person picked for a note. Kept while the panel is closed, so that a second try looks where the first one went. */
type Choice = { project?: string; kind?: QuickKind };
type Removed = { note: HeldNote; index: number };
type Project = { id: string; title: string };

/** The bar under the header, while notes are kept here and the planner can be reached. */
export function HeldNotesBar() {
  useSyncExternalStore(watchNotes, notesStamp, () => '');
  const lost = useSyncExternalStore(connection.subscribe, connection.lost, connection.lost);
  const { notes, damaged } = readNotes();
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [removed, setRemoved] = useState<Removed[]>([]);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [said, setSaid] = useState<string[]>([]);
  const [sending, setSending] = useState<string[]>([]);
  const [allBusy, setAllBusy] = useState(false);
  const [once] = useState(oncePerNote);
  const allRunning = useRef(false);

  /** Sends one note as it is stored now: another tab may have added, removed or tried it since it was drawn. */
  const send = (id: string, project: Project, kind: QuickKind) => once(id, async (): Promise<Sent | null> => {
    const note = readNotes().notes.find((n) => n.id === id);
    if (!note) return null;
    setChoices((c) => ({ ...c, [id]: { project: project.id, kind } }));
    setFailed(({ [id]: _, ...rest }) => rest);
    setSending((s) => [...s, id]);
    const r = await sendNote(note, project.id, kind, {
      projectTitle: project.title,
      markTried,
      list: (p, k) => api.list({ project: p, kind: k }),
      create: createQuick,
      // Already gone (removed in another tab) is as good as removed.
      remove: (gone) => ({ ok: removeNote(gone).ok || !readNotes().notes.some((n) => n.id === gone) }),
    });
    setSending((s) => s.filter((x) => x !== id));
    if (!r.ok) setFailed((f) => ({ ...f, [id]: r.message }));
    return r;
  });

  const addOne = async (id: string, project: Project, kind: QuickKind) => {
    setSaid([]);
    const r = await send(id, project, kind);
    if (r?.ok) setSaid([r.message]);
  };
  const addEvery = async (picked: { id: string; project: Project; kind: QuickKind }[]) => {
    if (allRunning.current) return;
    allRunning.current = true; setAllBusy(true); setSaid([]);
    const r = await addAll(picked.map((p) => p.id), (id) => { const p = picked.find((x) => x.id === id)!; return send(id, p.project, p.kind); });
    const failure = r.sent.find((s) => !s.ok);
    setSaid([
      failure ? `Added ${r.added} of ${r.total}. The rest are still kept on this device.` : `Added ${r.added} of ${r.total}.`,
      ...new Set(r.sent.filter((s) => s.ok).map((s) => s.message)),
    ]);
    allRunning.current = false; setAllBusy(false);
  };
  const remove = (id: string) => {
    const r = removeNote(id);
    if (!r.ok) { setFailed((f) => ({ ...f, [id]: 'It could not be removed from this device. Try again.' })); return; }
    setSaid([]); setRemoved((list) => [...list, { note: r.note, index: r.index }]);
  };
  const undo = (r: Removed) => {
    if (!restoreNote(r.note, r.index).ok) { setSaid(['It could not be put back. Try again.']); return; }
    setRemoved((list) => list.filter((x) => x !== r));
  };

  const n = notes.length;
  return (
    <>
      <div role="status">
        {!lost && (n > 0 || damaged) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-sunken px-4 py-2 text-sm">
            <p>{damaged ? UNREADABLE : n === 1 ? '1 idea you wrote on this device is waiting to be added.' : `${n} ideas you wrote on this device are waiting to be added.`}</p>
            <Button type="button" className="min-h-11" onClick={() => { setSaid([]); setFailed({}); setOpen(true); }}>{damaged ? 'What can I do?' : n === 1 ? 'Add it' : 'Add them'}</Button>
          </div>
        )}
      </div>
      {open && (
        <Drawer title="Kept on this device" onClose={() => setOpen(false)}>
          {damaged
            ? <p>{UNREADABLE} Nothing has been deleted or changed. To start again, clear this site’s data in your browser’s settings.</p>
            : <Panel notes={notes} choices={choices} removed={removed} failed={failed} said={said} sending={sending} allBusy={allBusy}
                onChoose={(id, c) => setChoices((all) => ({ ...all, [id]: { ...all[id], ...c } }))}
                onAdd={addOne} onAddAll={addEvery} onRemove={remove} onUndo={undo} />}
        </Drawer>
      )}
    </>
  );
}

function Panel({ notes, choices, removed, failed, said, sending, allBusy, onChoose, onAdd, onAddAll, onRemove, onUndo }: {
  notes: HeldNote[]; choices: Record<string, Choice>; removed: Removed[]; failed: Record<string, string>; said: string[]; sending: string[]; allBusy: boolean;
  onChoose: (id: string, choice: Choice) => void; onAdd: (id: string, project: Project, kind: QuickKind) => void;
  onAddAll: (picked: { id: string; project: Project; kind: QuickKind }[]) => void; onRemove: (id: string) => void; onUndo: (r: Removed) => void;
}) {
  const overview = useAsync(() => api.overview(), []);
  const projects: Project[] = (overview.data ?? []).map((o) => ({ id: o.project.id, title: o.project.title }));
  const rows = notes.map((note) => {
    const chosen = choices[note.id]?.project;
    const id = projects.some((p) => p.id === chosen) ? chosen : defaultProject(note, projects);
    return { note, project: projects.find((p) => p.id === id), kind: choices[note.id]?.kind ?? note.kind };
  });
  const ready = rows.every((r) => r.project);
  // The pressed button goes away with its note, so the keyboard moves to what happened.
  const news = useRef<HTMLDivElement>(null);
  useEffect(() => { if (said.length) news.current?.focus(); }, [said]);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Nothing is sent until you press Add. Anyone using this device can see these.</p>
      <div ref={news} role="status" tabIndex={-1} className="space-y-1 text-sm outline-none">{said.map((s, i) => <p key={i} className="[overflow-wrap:anywhere]">{s}</p>)}</div>
      {removed.map((r) => (
        <div key={r.note.id} className="flex items-center gap-2 rounded-lg bg-sunken px-3 py-1 text-sm">
          <p className="min-w-0 flex-1 truncate" title={r.note.text}>Removed: {r.note.text}</p>
          <Button type="button" autoFocus variant="ghost" className="min-h-11" onClick={() => onUndo(r)}>Undo</Button>
        </div>
      ))}
      {!overview.data && <LoadState error={overview.error} onRetry={overview.reload} />}
      {overview.data && !projects.length && notes.length > 0 && (
        <div className="space-y-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          <p>You have no projects yet. Start one, then add what you wrote to it.</p>
          <LinkButton to="/projects/new" variant="primary" className="min-h-11">New project</LinkButton>
        </div>
      )}
      {!notes.length && <p className="text-muted">Nothing is waiting to be added.</p>}
      <ul className="space-y-3">
        {rows.map(({ note, project, kind }) => {
          const busy = allBusy || sending.includes(note.id);
          return (
            <li key={note.id} className="space-y-2 rounded-lg border border-line p-3">
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.text}</p>
              {note.details && <p className="whitespace-pre-wrap text-sm text-muted [overflow-wrap:anywhere]">{note.details}</p>}
              <p className="text-xs text-muted">Written {fmtDate(note.at)}</p>
              <KindPicker kinds={KINDS} value={kind} onChange={(k) => onChoose(note.id, { kind: k })} fill />
              <label className="block text-sm text-muted">Project
                <select className="mt-1 min-h-11 text-fg" value={project?.id ?? ''} disabled={busy} onChange={(e) => onChoose(note.id, { project: e.target.value })}>
                  <option value="">Choose a project</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              </label>
              {failed[note.id] && <p role="alert" className="text-sm text-bad [overflow-wrap:anywhere]">{failed[note.id]}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => onRemove(note.id)}>Remove</Button>
                <Button type="button" variant="primary" className="min-h-11 min-w-20" disabled={busy || !project} onClick={() => onAdd(note.id, project!, kind)}>{sending.includes(note.id) ? 'Adding…' : 'Add'}</Button>
              </div>
            </li>
          );
        })}
      </ul>
      {notes.length > 1 && (
        <div className="space-y-1">
          <Button type="button" variant="primary" className="min-h-11 w-full" disabled={allBusy || !!sending.length || !ready}
            onClick={() => onAddAll(rows.map((r) => ({ id: r.note.id, project: r.project!, kind: r.kind })))}>{allBusy ? 'Adding…' : 'Add all'}</Button>
          {overview.data && projects.length > 0 && !ready && <p className="text-sm text-muted">To use Add all, choose a project for each one first.</p>}
        </div>
      )}
    </div>
  );
}
