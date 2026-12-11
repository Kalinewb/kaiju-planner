// "Paste a list" (experimental): the panel under Quick add that adds each pasted line as its own record.
// Fetched only while the setting is on, so the first screen does not carry it.
import { useEffect, useRef } from 'react';
import type { ClipboardEvent, Dispatch, KeyboardEvent, SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { splitPasted } from '../../shared/paste-lines.ts';
import { Button } from './ui.tsx';
import { dismiss, toast } from './toast.tsx';
import { connection } from './connection.ts';
import { addNote, deviceSwitchOn } from './held-notes.ts';
import { createQuick, quickAddFailure } from './quickadd.tsx';
import type { QuickKind } from './quickadd.tsx';

export interface PastedState {
  rows: { id: number; text: string; on: boolean }[];
  more: number;
  /** The box as it was when the list was pasted, and what was selected in it. */
  at: { text: string; start: number; end: number };
  /** While adding: "Adding 3 of 7…". */
  progress?: string;
  /** Why adding stopped. `keep`: the rest can be kept on this device. */
  problem?: { text: string; keep: boolean };
}
export type SetPasted = Dispatch<SetStateAction<PastedState | null>>;

/** The kind word from the picker, as one and as several. */
const WORDS: Record<QuickKind, [string, string]> = { feature: ['idea', 'ideas'], issue: ['issue', 'issues'], task: ['task', 'tasks'] };
const many = (kind: QuickKind, n: number) => `${n} ${WORDS[kind][n === 1 ? 0 : 1]}`;
const PAGE: Record<QuickKind, string> = { feature: 'features', issue: 'issues', task: 'tasks' };

/** Opens the panel for a pasted list. Anything else is left to the browser's own paste. */
function takePaste(e: ClipboardEvent, open: PastedState | null, set: SetPasted) {
  const { lines, more } = splitPasted(e.clipboardData?.getData('text/plain') ?? '');
  if (lines.length < 2) return;
  e.preventDefault();
  // A second list must not throw away what is still waiting in the first.
  if (open) { toast('Add or cancel the list below first, then paste again.'); return; }
  const { value, selectionStart, selectionEnd } = e.currentTarget as HTMLInputElement;
  set({ rows: lines.map((text, id) => ({ id, text, on: true })), more, at: { text: value, start: selectionStart ?? value.length, end: selectionEnd ?? value.length } });
}

/** The lists being added, by their setter: kept outside the panel, which a closed dialog takes off the screen. */
const sending = new WeakSet<SetPasted>();

/** What Quick add hangs on its box and its form. */
export function pasting(list: PastedState | null, set: SetPasted) {
  return {
    onPaste: (e: ClipboardEvent) => takePaste(e, list, set),
    // Escape closes the panel before anything around it. While adding, it stays.
    onKeyDown: (e: KeyboardEvent) => { if (e.key !== 'Escape' || !list) return; e.stopPropagation(); if (!sending.has(set)) set(null); },
    panel: (props: Omit<PastedListProps, 'list' | 'set'>) => list && <PastedList {...props} list={list} set={set} />,
  };
}

interface PastedListProps {
  list: PastedState; set: SetPasted;
  kind: QuickKind; project: { id: string; title: string }; partId: string; partTitle?: string;
  /** The list of components is still being read. */
  waiting?: boolean;
  /** Where "Open" goes, without the page: "/p/…". */
  base: string;
  /** Writes the box, for "Paste as one line". */
  setTitle: Dispatch<SetStateAction<string>>;
}

function PastedList({ list, set, kind, project, partId, partTitle, waiting, base, setTitle }: PastedListProps) {
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const { rows, more, at, progress, problem } = list;
  const ticked = rows.filter((r) => r.on);
  const busy = progress !== undefined;
  // The keyboard moves into the panel, so Tab goes through the lines, and goes back to the box when the panel closes.
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => { if (!document.activeElement || document.activeElement === document.body) from?.focus(); };
  }, []);
  const change = (patch: (s: PastedState) => Partial<PastedState>) => set((s) => s && { ...s, ...patch(s) });
  const drop = (id: number) => change((s) => ({ rows: s.rows.filter((r) => r.id !== id) }));

  async function add() {
    if (sending.has(set) || waiting || !ticked.length) return;
    sending.add(set);
    const total = ticked.length;
    let done = 0;
    try {
      for (const row of ticked) {
        const at = `Adding ${done + 1} of ${total}…`;
        change(() => ({ progress: at, problem: undefined }));
        await createQuick(project.id, kind, row.text, partId);
        done++;
        drop(row.id); // only what the planner has saved leaves the panel
      }
      set(null);
      toast(`Added ${many(kind, total)}`, { action: { label: 'Open', run: () => nav(`${base}/${PAGE[kind]}`) } });
    } catch (x) {
      const left = total - done;
      const reason = (x as Error).message.replace(/[.!?]?$/, (end) => end || '.');
      const text = `Added ${done} of ${total}. The other ${left} ${left === 1 ? 'was' : 'were'} not added: ${reason} Press Add ${many(kind, left)} to try again.`;
      change(() => ({ progress: undefined, problem: { text, keep: quickAddFailure(x, deviceSwitchOn(), connection.lost()) === 'keep' } }));
    } finally { sending.delete(set); }
  }

  /** One note per line, in order. A full list on the device stops it, and the rest stay here. */
  function keep() {
    if (sending.has(set)) return;
    let kept = 0;
    for (const row of ticked) {
      const result = addNote({ text: row.text, kind, project_id: project.id, project_title: project.title, ...(partId ? { part_id: partId, part_title: partTitle } : {}), tried: new Date().toISOString() });
      if (!result.ok) { change(() => ({ problem: { text: result.message, keep: true } })); break; }
      kept++;
      drop(row.id);
    }
    if (kept) toast(`Kept ${kept} on this device. Add ${kept === 1 ? 'it' : 'them'} when you're connected again.`);
    if (kept === ticked.length) set(null);
  }

  /** The lines go where the browser would have pasted them. If the box was changed since, after what is in it. */
  function oneLine() {
    const joined = rows.map((r) => r.text).join(' ');
    setTitle((title) => (title === at.text ? title.slice(0, at.start) + joined + title.slice(at.end) : [title, joined].filter(Boolean).join(' ')));
    set(null);
  }

  // Enter on a tick box must not send the Quick add form around the panel.
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.target as Element).tagName === 'INPUT') e.preventDefault(); };

  const question = rows.length === 1 ? `Add this as a separate ${WORDS[kind][0]}?` : `Add these ${rows.length} as separate ${WORDS[kind][1]}?`;
  return (
    <div ref={box} role="group" aria-label={question} tabIndex={-1} onKeyDown={onKeyDown} className="w-full min-w-0 space-y-2 rounded-lg border border-line p-3 text-left">
      <h3 className="font-semibold">{question}</h3>
      <ul>
        {rows.map((row) => <li key={row.id}>
          <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
            <input type="checkbox" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={row.on} disabled={busy} onChange={(e) => { const on = e.target.checked; change((s) => ({ rows: s.rows.map((r) => (r.id === row.id ? { ...r, on } : r)) })); }} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.text}</span>
          </label>
        </li>)}
      </ul>
      {more > 0 && <p className="text-sm text-muted">{more === 1 ? '1 more line was left out. Paste it after these.' : `${more} more lines were left out. Paste them after these.`}</p>}
      {problem && <p role="alert" className="text-bad [overflow-wrap:anywhere]">{problem.text}</p>}
      <p role="status" aria-live="polite" className="sr-only">{progress}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => set(null)}>Cancel</Button>
        <Button type="button" className="min-h-11" disabled={busy} onClick={oneLine}>Paste as one line</Button>
        {problem?.keep && <Button type="button" className="min-h-11" disabled={busy || !ticked.length} onClick={keep}>Keep on this device</Button>}
        <Button type="button" variant="primary" className="min-h-11" disabled={busy || waiting || !ticked.length} onClick={add}>{progress ?? `Add ${many(kind, ticked.length)}`}</Button>
      </div>
    </div>
  );
}
