import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { KINDS } from '../../shared/schema.ts';
import { descendantIds, pathTo } from '../../shared/tree.ts';
import { DRAFTS_PER_PAGE, allPicked, detailValue, editUndo, featureUndo, hiddenWarning, noFailedMessage, pageGroup, rowPlace, runUndos, saidNoMessage, sayNoWords, selection, toggleShown, undoProblem } from '../../shared/needsPage.ts';
import { ApiError, BAD_ANSWER, api, newerRecord, readAgain } from './api.ts';
import type { AttentionItem } from './api.ts';
import type { NoFailure, Undo } from '../../shared/needsPage.ts';
import { Button, Card, Confirm, Empty, PageHeader, StatusBadge, cx, useAsync, LoadState } from './ui.tsx';
import { useProject } from './App.tsx';
import { toast, aboveBar } from './toast.tsx';
import { openUrl } from './item-url.ts';
import { ChatWaitingLine } from './chat.tsx';
import { WhatChanged } from './what-changed.tsx';
import { HEADING_ID, rowId, tickId, useKeepPlace } from './needs-focus.ts';
import { lazyPage } from './lazy-page.tsx';

// "Try it" (Settings → Experimental): its code loads only while it is on. The cards open with ?try=1. The way in, in
// "Fixes to retest", draws nothing while it loads, and nothing if it cannot be loaded: the section is then as before.
const TryIt = lazyPage(() => import('./try-it.tsx'), 'TryIt');
const TryStart = lazy<ComponentType<{ pid: string }>>(() => import('./try-it.tsx').then((m) => ({ default: m.TryStart }), () => ({ default: () => null })));

const KIND_ORDER = ['project', 'part', 'feature', 'decision'];
const KIND_LABEL: Record<string, string> = { project: 'Project definition', part: 'Components', feature: 'Features', decision: 'Decisions' };
// What "✕ No" does, said on the page itself: a hover tooltip never shows on a touch screen.
const NO_FEATURE = 'Mark it Rejected (kept so you remember). Undo is offered.';
const NO_OTHER = 'Move it to the Trash. Undo is offered.';
// For one approved before and edited since: it keeps its approved version and status (server/store.ts turnDownEdit).
const NO_EDIT = 'Turn down only the edit. The approved version comes back, the status stays the same, and the turned-down text is kept on its page. Undo is offered.';
const NO_EDIT_SOME = 'If it was edited after you approved it:';

/** How a No is undone: from the Trash, by giving a feature its status back, or by putting a turned-down edit back. */
type NoUndo = Undo & { how: 'trashed' | 'rejected' | 'edit' };

/** What the planner answered when a No failed. An error that is not its answer counts as not reaching it. */
function noFailure(title: string, x: unknown): NoFailure {
  if (!(x instanceof ApiError)) return { title, status: 0, reason: '' };
  const refs: { title?: string }[] = x.body?.references ?? [];
  return { title, status: x.status, reason: x.message === BAD_ANSWER ? '' : x.message, usedBy: refs.map((r) => r.title || 'Untitled') };
}

/** Where a row on Needs you leads: to the record itself. */
export function needsPath(pid: string, it: Pick<AttentionItem, 'id' | 'kind' | 'part_id'>): string {
  return openUrl({ id: it.id, kind: it.kind, project_id: pid, data: { part_id: it.part_id } });
}

/** One row under "Decisions and questions", here and on the Dashboard. The title opens the record itself. */
/** The empty list of decisions and questions. Questions that wait in Chat are answered there, so this never says nothing is waiting. */
export function NoDecisions({ chatWaiting }: { chatWaiting: number }) {
  return (
    <Card className="mb-6">
      <p className="text-muted">{chatWaiting > 0
        ? (chatWaiting === 1 ? 'The question that is waiting is answered in Chat. Use Open Chat above.' : 'The questions that are waiting are answered in Chat. Use Open Chat above.')
        : 'Nothing is waiting on a decision.'}</p>
    </Card>
  );
}

export function DecideRow({ d, to, where }: { d: AttentionItem; to: string; where: (partId: string) => string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div className="min-w-0 break-words"><Link className="tap-link font-medium hover:text-accent" to={to}>{d.title || 'Untitled'}</Link>
        <div className="text-xs text-muted">{KINDS[d.kind]?.label ?? d.kind}{where(d.part_id) ? ` · ${where(d.part_id)}` : ''} · {d.why}</div></div>
      <StatusBadge status={d.status} />
    </li>
  );
}

/** Fixes nobody has checked yet. Each row opens the issue, where the status is changed. `start` is the way into the Try it cards, while that is on. */
export function RetestList({ items, to, where, start }: { items: AttentionItem[]; to: (it: AttentionItem) => string; where: (partId: string) => string; start?: ReactNode }) {
  return (
    <section className="mt-8" aria-labelledby="retest-heading">
      <h2 id="retest-heading" className="font-semibold">Fixes to retest <span className="text-muted">({items.length})</span></h2>
      <p className="mb-2 mt-1 max-w-2xl text-sm text-muted">These problems are marked as fixed, but not checked yet. To check one, open it and try again what went wrong. Anyone who has tried it can set its status to Verified if it works now, or back to Open if it does not. Nothing else waits on this.</p>
      {start}
      {items.length === 0 ? <Card><p className="text-muted">No fixes are waiting to be checked.</p></Card> : (
        <Card className="!p-0">
          <ul className="divide-y divide-line">{items.map((d) => (
            <li key={d.id}>
              <Link className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-2.5 hover:bg-sunken" to={to(d)}>
                <span className="min-w-0 break-words"><span className="font-medium">{d.title || 'Untitled'}</span>
                  {where(d.part_id) && <span className="block text-xs text-muted">{where(d.part_id)}</span>}</span>
                <StatusBadge status={d.status} />
              </Link>
            </li>))}</ul>
        </Card>)}
    </section>
  );
}

/** A problem on the page that does not stop the rest of it: what happened, what to do, and a finger-sized Try again. */
function ReloadNotice({ children, onRetry }: { children: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
      <span className="min-w-0 break-words">{children}</span>
      <Button type="button" className="min-h-11" onClick={onRetry}>Try again</Button>
    </div>
  );
}
// Said when a reload of the list, or of the component names, failed. Each is true whether the first read or a later one failed.
export const LIST_STALE = 'Could not refresh this list, so what you see may be out of date. Check your connection, then try again.';
export const NAMES_MISSING = 'Could not load the component names. Some items may not show which component they belong to, and the Component filter may be missing some. Check your connection, then try again.';

/** Why a draft is busy: its own button was pressed, or one of the buttons for the ticked drafts. */
type Press = 'approve' | 'reject' | 'selected';

/**
 * The drafts that have a request running, so that nothing is sent twice for one. A draft that was dealt with stays
 * busy until the list has been read again (new `list`), or that failed (`listError`), because its row is on
 * screen until then.
 */
/**
 * One plain sentence for a reason the planner gave for not approving a draft. The sentences the planner already words
 * for people (changed somewhere else, set aside, brief) are kept; an unknown reason gets a safe fallback, never raw text.
 */
export function skippedReason(reason: string): string {
  if (reason === 'not found') return 'it is not here any more. Look in the Trash if you want it back';
  if (reason === 'not in this project') return 'it belongs to another project. Open that project to approve it there';
  if (reason === 'has no name') return 'it has no name. Open it and give it a name, then approve it';
  if (reason.startsWith('no chosen solution')) return 'no solution is chosen yet. Open it, choose one, then approve it';
  if (reason.startsWith('cannot be approved together')) return reason;
  if (reason.startsWith('cannot be approved')) return 'it cannot be approved. Open it to see what it is';
  if (reason.startsWith('was changed somewhere else') || reason.startsWith('is marked ')) return reason;
  return 'it could not be approved. Open it to check it, then try again';
}
/** "Name (what to do)" for each skipped draft. The name is the one on screen when the button was pressed, never an id. */
function skippedText(skipped: { id: string; reason: string }[], titles: Map<string, string>) {
  return skipped.map((s) => `${titles.get(s.id)?.trim() || 'Untitled'} (${skippedReason(s.reason)})`).join('; ');
}

function useBusyDrafts(list: unknown, listError: string | null) {
  const [busy, setBusy] = useState<ReadonlyMap<string, Press>>(new Map());
  // Also kept outside the state: a second press can arrive before the screen is drawn again.
  const taken = useRef(new Set<string>());
  const dealtWith = useRef<string[]>([]);
  function free(ids: string[]) {
    for (const id of ids) taken.current.delete(id);
    setBusy((s) => { const n = new Map(s); for (const id of ids) n.delete(id); return n; });
  }
  const release = () => free(dealtWith.current.splice(0));
  useEffect(() => { release(); }, [list]);
  // Only a new failure counts: an old one being cleared means the list is only now being asked for.
  useEffect(() => { if (listError) release(); }, [listError]);
  return {
    busy,
    /** Marks these drafts as busy. Says no, and marks nothing, if one of them is busy already. */
    start(ids: string[], press: Press) {
      if (ids.some((id) => taken.current.has(id))) return false;
      for (const id of ids) taken.current.add(id);
      setBusy((s) => { const n = new Map(s); for (const id of ids) n.set(id, press); return n; });
      return true;
    },
    /** The requests for `ids` have ended. Those in `done` wait for the new list; the rest can be pressed again now. */
    finish(ids: string[], done: string[]) {
      dealtWith.current.push(...done);
      free(ids.filter((id) => !done.includes(id)));
    },
  };
}

/**
 * Needs you. With Try it on, ?try=1 shows the cards instead; while the setting is still loading it shows "Loading…".
 * Off, not known or not read, the page is the usual one, also with ?try=1.
 */
export function NeedsYou() {
  const { expState } = useProject();
  const [search] = useSearchParams();
  if (search.get('try') === '1') {
    if (expState === 'loading') return <LoadState error={null} />;
    if (typeof expState === 'object' && expState.try_it === true) return <TryIt />;
  }
  return <NeedsList />;
}

function NeedsList() {
  const { project, expState } = useProject();
  const compare = typeof expState === 'object' && expState.what_changed === true;
  const tryOn = typeof expState === 'object' && expState.try_it === true;
  const att = useAsync(() => api.attention(project.id), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const pathOf = (it: AttentionItem) => needsPath(project.id, it);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [limits, setLimits] = useState<Record<string, number>>({});
  // What each opened draft said when it was last read, what was approved then, and the version that was.
  const [details, setDetails] = useState<Record<string, { data: Record<string, string>; approved: Record<string, string> | null; at: string }>>({});
  const [detailErrors, setDetailErrors] = useState<Record<string, string>>({});
  // The number of the newest read of each draft's details, so that an older answer arriving late changes nothing.
  const reads = useRef(new Map<string, number>());
  const [kindFilter, setKindFilter] = useState(''); const [compFilter, setCompFilter] = useState(''); const [q, setQ] = useState('');
  // While "Approve selected" asks to be confirmed: the versions that were on screen when it was pressed.
  const [ask, setAsk] = useState<Record<string, string> | null>(null); const [askReject, setAskReject] = useState<Record<string, string> | null>(null); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const { busy, start, finish } = useBusyDrafts(att.data, att.error);
  const keep = useKeepPlace();
  // What is running now, said in the status line of the bar below the list for screen readers.
  const [progress, setProgress] = useState('');
  // Which of the two buttons for the ticked drafts is working.
  const [working, setWorking] = useState({ approve: false, reject: false });
  const P = parts.data ?? [];
  // Only a list that arrived without an error can say that a component is gone.
  const partsLoaded = !!parts.data && !parts.error;
  const where = (id: string) => (id ? pathTo(P, id).map((x) => x.title).join(' › ') : '');
  // Where a draft is: a component is named by the one it is inside, never by itself.
  const placeOf = (d: AttentionItem) => rowPlace(P, d);
  const inComp = useMemo(() => (compFilter ? new Set([compFilter, ...descendantIds(P, compFilter)]) : null), [compFilter, P]);
  const drafts = (att.data?.drafts ?? []).filter((d) => (!kindFilter || d.kind === kindFilter) && (!inComp || inComp.has(d.part_id)) && (!q || d.title.toLowerCase().includes(q.toLowerCase())));
  const groups = KIND_ORDER.map((k) => { const items = drafts.filter((d) => d.kind === k); return { kind: k, items, ...pageGroup(items, limits[k]) }; }).filter((g) => g.items.length);
  // Counted against every draft, not only the filtered ones: what is ticked but out of sight must still be said.
  const selected = selection(picked, att.data?.drafts ?? [], groups.flatMap((g) => g.shown));
  const rejectable = selection(picked, (att.data?.drafts ?? []).filter((d) => d.kind !== 'project'), groups.flatMap((g) => g.shown));

  // The drafts on screen in order, for the keyboard to know which one comes next.
  const onScreen = () => groups.flatMap((g) => g.shown).map((d) => d.id);
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // The keyboard moves to the first new row, because the button moves down or disappears.
  function showMore(kind: string, firstNew: string) {
    flushSync(() => setLimits((l) => ({ ...l, [kind]: (l[kind] ?? DRAFTS_PER_PAGE) + DRAFTS_PER_PAGE })));
    document.getElementById(tickId(firstNew))?.focus();
  }
  function expand(id: string) {
    setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    if (!open.has(id)) loadDetails(id);
  }
  // Read on every opening, and again below: the text on screen must be the text that Approve approves.
  async function loadDetails(id: string) {
    const read = (reads.current.get(id) ?? 0) + 1;
    reads.current.set(id, read);
    // Without a message, text read earlier stays on screen while this runs; a draft with none shows "Loading…".
    setDetailErrors((s) => ({ ...s, [id]: '' }));
    try {
      const r = await api.get(id);
      if (reads.current.get(id) === read) setDetails((d) => ({ ...d, [id]: { data: r.entity.data, approved: r.entity.approved, at: r.entity.updated_at } }));
    } catch (x) {
      if (reads.current.get(id) !== read) return;
      const gone = x instanceof ApiError && x.status === 404;
      // The text of a deleted draft is not kept. After any other failure it is.
      if (gone) setDetails(({ [id]: _, ...rest }) => rest);
      setDetailErrors((s) => ({ ...s, [id]: gone ? 'This item is not here any more. It may be in the Trash.' : 'Could not load the details. Check your connection, then try again.' }));
    }
  }
  // Coming back to this window or tab: read everything again (list, names, sidebar count). A focus and a visibility
  // event together make one read, because readAgain waits a moment and counts once. Nothing is read while hidden.
  useEffect(() => {
    const back = () => { if (document.visibilityState !== 'hidden') readAgain(); };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, []);
  // A ticked draft whose text changed since the last list is unticked: the owner has not seen the new text.
  const lastSeen = useRef(new Map<string, string>());
  const [unticked, setUnticked] = useState<string[]>([]);
  // While a confirm question is open it keeps the versions it was asked with, which the planner checks; the check waits until it closes.
  useEffect(() => {
    if (ask || askReject) return;
    const now = new Map<string, string>();
    const changedNow: AttentionItem[] = [];
    for (const d of att.data?.drafts ?? []) {
      now.set(d.id, d.updated_at ?? '');
      const before = lastSeen.current.get(d.id);
      if (before !== undefined && before !== (d.updated_at ?? '') && picked.has(d.id)) changedNow.push(d);
    }
    lastSeen.current = now;
    if (!changedNow.length) return;
    setPicked((p) => { const n = new Set(p); for (const d of changedNow) n.delete(d.id); return n; });
    setUnticked((u) => [...new Set([...u, ...changedNow.map((d) => d.title || 'Untitled')])]);
  }, [att.data, ask, askReject]);
  // The list has been read again, so an open draft may have changed too.
  useEffect(() => { for (const d of att.data?.drafts ?? []) if (open.has(d.id)) loadDetails(d.id); }, [att.data]);
  /**
   * The version of each draft that is on screen, sent with Approve so that text changed since is not approved. That is
   * the row's, unless an open draft still shows older details (the new ones are still loading, or could not be read).
   */
  function versions(items: AttentionItem[]) {
    return Object.fromEntries(items.flatMap((d) => {
      const read = open.has(d.id) ? details[d.id]?.at : undefined;
      return d.updated_at ? [[d.id, read && read < d.updated_at ? read : d.updated_at]] : [];
    }));
  }
  /**
   * The text kept for a draft that was not approved, or not said no to, may be old, so it is dropped and read again.
   * With `show`, the draft is opened too, so that the newer text is on screen.
   */
  function forget(ids: string[], show = false) {
    setDetails((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !ids.includes(id))));
    if (show) setOpen((s) => new Set([...s, ...ids]));
    for (const id of ids) if (show || reads.current.has(id)) loadDetails(id);
  }
  async function approve() {
    const seen = ask!;
    setAsk(null);
    const ids = selected.items.map((d) => d.id);
    if (!start(ids, 'selected')) return;
    keep.begin(ids, 'needs-approve-selected', onScreen(), true);
    setErr(''); setUnticked([]); setMsg(''); setWorking((w) => ({ ...w, approve: true }));
    setProgress(`Approving ${ids.length} item${ids.length === 1 ? '' : 's'}…`);
    let done: string[] = [];
    const titles = new Map(selected.items.map((d) => [d.id, d.title]));
    try {
      const r = await api.approveMany(project.id, selected.items.map((d) => d.id), seen);
      done = r.ids;
      forget(r.skipped.map((s) => s.id));
      setMsg(`Approved ${r.approved}.${r.skipped.length ? ' Not approved: ' + skippedText(r.skipped, titles) : ''}`);
      setPicked(new Set()); att.reload();
    } catch (x) { setErr((x as Error).message); }
    finish(ids, done); keep.end(ids, done); setProgress(''); setWorking((w) => ({ ...w, approve: false }));
  }

  /**
   * Saying no. To an edit of something approved: only the edit is turned down, so it is never rejected or put in the
   * Trash. Otherwise a feature is marked Rejected (kept, so you remember you said no) and anything else goes to the Trash.
   * All can be undone.
   */
  async function rejectOne(d: AttentionItem, seen: string): Promise<NoUndo> {
    const title = d.title || 'Untitled';
    if (d.edited) { const r = await api.turnDownEdit(d.id, seen); return { ...editUndo(api.update, d, r), how: 'edit' }; }
    if (d.kind === 'feature') { await api.setStatus(d.id, 'Rejected', false, seen); return { ...featureUndo(api.setStatus, d), how: 'rejected' }; }
    const r = await api.remove(d.id, false, 'Not wanted (from Needs you)', seen); return { title, how: 'trashed', run: () => api.restore(r.trash_id) };
  }
  // The message is a toast because Undo can be pressed after leaving this page.
  async function undoNo(undos: NoUndo[]) {
    const of = (how: NoUndo['how']) => undos.filter((u) => u.how === how);
    const problem = undoProblem(await runUndos(of('trashed')), await runUndos(of('rejected')), await runUndos(of('edit')));
    att.reload();
    if (problem) toast(problem, { tone: 'bad', ms: 60_000 });
    else toast(undos.length === 1 ? `Brought back “${undos[0].title}”.` : `Brought back ${undos.length} items`);
  }
  /**
   * `press` is 'reject' for a row's own No button; otherwise it was the button for the ticked drafts. `seen` holds the
   * versions that were on screen: a draft changed since then is left as it is and its newer text is shown.
   */
  async function reject(items: AttentionItem[], press: 'reject' | 'selected' = 'selected', seen = askReject ?? {}) {
    setAskReject(null);
    const ids = items.map((d) => d.id);
    if (!start(ids, press)) return;
    keep.begin(ids, press === 'reject' ? `no-${ids[0]}` : 'needs-say-no-selected', onScreen(), press === 'selected');
    setErr(''); setUnticked([]); setMsg('');
    setProgress(items.length === 1 ? `Saying no to “${items[0].title || 'Untitled'}”…` : `Saying no to ${items.length} items…`);
    if (press === 'selected') setWorking((w) => ({ ...w, reject: true }));
    const undo: NoUndo[] = []; const failed: NoFailure[] = []; const done: string[] = []; const changed: AttentionItem[] = [];
    for (const d of items) {
      // A draft that came to the list after the question opened has no version here, so it is refused, not guessed.
      try { undo.push(await rejectOne(d, seen[d.id] ?? '')); done.push(d.id); } catch (x) {
        if (newerRecord(x)) changed.push(d); else failed.push(noFailure(d.title || 'Untitled', x));
      }
    }
    forget(changed.map((d) => d.id), true);
    finish(ids, done); keep.end(ids, done); setProgress('');
    if (press === 'selected') setWorking((w) => ({ ...w, reject: false }));
    setPicked((s) => { const n = new Set(s); for (const d of items) n.delete(d.id); return n; }); att.reload();
    const said = undo.length === 1 && undo[0].how === 'edit' ? `Turned down the edit to “${undo[0].title}”. The approved version is back.` : saidNoMessage(undo.map((u) => u.title));
    if (undo.length) toast(said, { action: { label: 'Undo', run: () => undoNo(undo) } });
    const problems: string[] = [];
    if (changed.length) problems.push(`Did not say no to: ${changed.map((d) => `${d.title || 'Untitled'} (was changed somewhere else after it was shown to you. Read the newer text, then press ✕ No again)`).join('; ')}`);
    if (failed.length) problems.push(noFailedMessage(failed));
    if (problems.length) setErr(problems.join('. '));
  }
  async function approveOne(d: AttentionItem) {
    const ids = [d.id];
    if (!start(ids, 'approve')) return;
    keep.begin(ids, `approve-${d.id}`, onScreen());
    setErr(''); setUnticked([]); setMsg(''); setProgress(`Approving “${d.title || 'Untitled'}”…`);
    let done: string[] = [];
    try {
      const r = await api.approveMany(project.id, ids, versions([d]));
      done = r.ids;
      if (r.skipped.length) { forget(ids); setErr(`Not approved: ${skippedText(r.skipped, new Map([[d.id, d.title]]))}`); }
      else toast(`Approved “${d.title || 'Untitled'}”.`);
      att.reload();
    } catch (x) { setErr((x as Error).message); }
    finish(ids, done); keep.end(ids, done); setProgress('');
  }

  /** Everything an opened draft says now. */
  const wholeText = (d: AttentionItem) => {
    // The same fields are listed and counted, so a draft with only a name says "No details yet." instead of a blank strip.
    const shown = Object.entries(details[d.id].data).filter(([k, v]) => v && k !== 'origin' && k !== 'name');
    return (
      <dl className={cx('mt-2 space-y-1 rounded-lg bg-sunken p-3 text-sm')}>
        {shown.map(([k, v]) => (
          <div key={k}><dt className="inline text-muted">{KINDS[d.kind]?.fields.find((f) => f.key === k)?.label ?? k}: </dt><dd className="inline whitespace-pre-wrap">{detailValue(k, v, where, partsLoaded)}</dd></div>))}
        {!shown.length && <div className="text-muted">No details yet.</div>}
      </dl>);
  };

  if (!att.data) return <LoadState error={att.error} onRetry={() => { att.reload(); parts.reload(); }} />;
  const a = att.data;
  const barParts = (
    <>
      <span role="status" className="text-sm text-muted">{progress || (selected.items.length ? `${selected.items.length} selected${selected.hidden ? `, including ${selected.hidden} not shown in the list right now` : ''}.` : 'Tick drafts to approve or say no to several at once.')}</span>
      <div className="flex flex-wrap gap-2"><Button variant="ghost" disabled={!selected.items.length} onClick={() => setPicked(new Set())}>Clear</Button><Button id="needs-say-no-selected" variant="danger" disabled={working.reject || !rejectable.items.length || rejectable.items.some((d) => busy.has(d.id))} onClick={() => setAskReject(versions(rejectable.items))}>{working.reject ? 'Saying no…' : 'Say no to selected'}</Button><Button id="needs-approve-selected" variant="primary" disabled={working.approve || !selected.items.length || selected.items.some((d) => busy.has(d.id))} onClick={() => setAsk(versions(selected.items))}>{working.approve ? 'Approving…' : 'Approve selected'}</Button></div>
    </>);
  return (
    <>
      <PageHeader title="Needs you" headingId={HEADING_ID} help={a.drafts.length > 0
        ? 'Everything waiting for your call. Approve what is right, say No to what you do not want (features are kept as Rejected, the rest goes to the Trash; for something edited after you approved it, only the edit is turned down). All of it can be undone. Tick several to do them at once. Fixes waiting to be checked are listed last.'
        : 'Everything waiting for your call. Open decisions and questions come first. Fixes waiting to be checked are listed last.'} />
      {msg && <div role="status" className="mb-3 rounded-lg bg-ok-soft px-3 py-2 text-sm text-ok">{msg}</div>}
      {err && <div role="alert" className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}
      {unticked.length > 0 && <div role="alert" className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">Changed while you were away, so no longer ticked: {unticked.join(', ')}. Open each one to read the new text, then tick it again.</div>}
      {att.error && <ReloadNotice onRetry={att.reload}>{LIST_STALE}</ReloadNotice>}
      {parts.error && <ReloadNotice onRetry={parts.reload}>{NAMES_MISSING}</ReloadNotice>}

      {(a.chat_waiting?.length ?? 0) > 0 && <div className="mb-4"><ChatWaitingLine pid={project.id} count={a.chat_waiting!.length} /></div>}
      <h2 className="mb-2 font-semibold">Decisions and questions <span className="text-muted">({a.decide.length})</span></h2>
      {a.decide.length === 0 ? <NoDecisions chatWaiting={a.chat_waiting?.length ?? 0} /> : (
        <Card className="mb-6 !p-0">
          <ul className="divide-y divide-line">{a.decide.map((d) => <DecideRow key={d.id + d.why} d={d} to={pathOf(d)} where={where} />)}</ul>
        </Card>)}

      {a.drafts.length > 0 && (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Drafts to approve <span className="text-muted">({a.drafts.length})</span></h2>
            {/* On a phone each control takes the full row. A long component path is cut inside its drop-down, never wider than the page. */}
            <div className="flex w-full min-w-0 flex-wrap gap-2 sm:w-auto">
              <input aria-label="Search drafts" placeholder="Search…" className="sm:!w-40" value={q} onChange={(e) => setQ(e.target.value)} />
              <select aria-label="Type" className="max-w-full sm:!w-auto" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}><option value="">All types</option>{KIND_ORDER.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
              <select aria-label="Component" className="max-w-full sm:!w-auto" value={compFilter} onChange={(e) => setCompFilter(e.target.value)}><option value="">Everywhere</option>{P.map((p) => ({ id: p.id, label: where(p.id) })).sort((x, y) => x.label.localeCompare(y.label)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
            </div>
          </div>
          {groups.length === 0 ? <Empty>No drafts match.</Empty> : groups.map((g) => (
            <Card key={g.kind} className="mb-4 !p-0">
              <div className="flex flex-wrap items-center gap-x-2 border-b border-line px-4 py-2">
                <label className="-my-1 -ml-2 flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-sunken">
                  <input type="checkbox" className="!h-5 !w-5 cursor-pointer" aria-label={g.hidden ? `Select the ${g.shown.length} shown in ${KIND_LABEL[g.kind]}` : `Select all ${KIND_LABEL[g.kind]}`} checked={allPicked(picked, g.shown)} onChange={() => setPicked((s) => toggleShown(s, g.shown))} />
                  <span className="font-medium">{KIND_LABEL[g.kind]}</span><span className="text-xs text-muted">{g.items.length}</span></label>
                {g.hidden > 0 && <span className="text-xs text-muted">Showing {g.shown.length}. This box selects only those.</span>}
              </div>
              {g.kind !== 'project' && <p id={`no-help-${g.kind}`} className="border-b border-line px-4 py-1.5 text-xs text-muted"><span className="font-medium">✕ No:</span> {g.items.some((d) => !d.edited) && (g.kind === 'feature' ? NO_FEATURE : NO_OTHER)}{g.items.some((d) => d.edited) && <>{g.items.some((d) => !d.edited) && ` ${NO_EDIT_SOME} `}{NO_EDIT}</>}</p>}
              <ul className="divide-y divide-line">{g.shown.map((d) => (
                <li key={d.id} id={rowId(d.id)} tabIndex={-1} className={cx('px-4 py-1.5', picked.has(d.id) && 'bg-accent-soft/50')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="-my-1 -ml-2 flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 cursor-pointer items-center self-stretch rounded-lg px-2 hover:bg-sunken" title="Select">
                      <input id={tickId(d.id)} type="checkbox" className="!h-5 !w-5 cursor-pointer" aria-label={`Select ${d.title}`} checked={picked.has(d.id)} onChange={() => toggle(d.id)} /></label>
                    {/* On a phone the name takes the whole row beside the tick box (44px on touch), so the badge and buttons wrap below it. */}
                    <button className="min-w-[calc(100%-max(2.75rem,44px))] flex-1 break-words text-left sm:min-w-0" onClick={() => expand(d.id)} aria-expanded={open.has(d.id)}>
                      <span className="font-medium">{d.title || 'Untitled'}</span>
                      <span className="block text-xs text-muted sm:ml-2 sm:inline">{placeOf(d) || ''}{placeOf(d) ? ' · ' : ''}{d.why}</span>
                    </button>
                    <StatusBadge status={d.status} />
                    <div className="flex items-center gap-2 pointer-coarse:gap-3">
                      <Button id={`approve-${d.id}`} className="pointer-coarse:min-h-11 pointer-fine:!px-2 pointer-fine:!py-1 pointer-fine:text-xs" disabled={busy.has(d.id)} onClick={() => approveOne(d)} aria-label={busy.get(d.id) === 'approve' ? `Approving… ${d.title}` : `Approve ${d.title}`}>{busy.get(d.id) === 'approve' ? 'Approving…' : '✓ Approve'}</Button>
                      {d.kind !== 'project' && <Button id={`no-${d.id}`} variant="ghost" className="pointer-coarse:min-h-11 pointer-fine:!px-2 pointer-fine:!py-1 pointer-fine:text-xs" disabled={busy.has(d.id)} onClick={() => reject([d], 'reject', versions([d]))} aria-label={busy.get(d.id) === 'reject' ? `Saying no… ${d.title}` : `Say no to ${d.title}`} aria-describedby={`no-help-${g.kind}`}>{busy.get(d.id) === 'reject' ? 'Saying no…' : '✕ No'}</Button>}
                      <Link className="tap-link px-1 text-xs text-accent pointer-coarse:px-2" to={pathOf(d)}>Open</Link>
                    </div>
                  </div>
                  {open.has(d.id) && (!details[d.id] || detailErrors[d.id]) && (
                    <div className="mt-2 text-sm"><LoadState error={detailErrors[d.id] || null} onRetry={() => loadDetails(d.id)} /></div>)}
                  {open.has(d.id) && details[d.id] && (compare && d.edited && details[d.id].approved
                    ? <WhatChanged key={details[d.id].at} kind={d.kind} approved={details[d.id].approved!} data={details[d.id].data} describe={(k, v) => detailValue(k, v, where, partsLoaded)} whole={wholeText(d)} />
                    : wholeText(d))}
                </li>))}</ul>
              {g.hidden > 0 && (
                <div className="border-t border-line p-2">
                  <Button variant="ghost" className="min-h-11 w-full" aria-label={`Show more (${g.hidden} hidden) in ${KIND_LABEL[g.kind]}`} onClick={() => showMore(g.kind, g.items[g.shown.length].id)}>Show more ({g.hidden} hidden)</Button>
                </div>)}
            </Card>))}

          {/* Pinned only while something is ticked, so it does not cover a phone screen otherwise. */}
          {selected.items.length ? (
            <div ref={aboveBar} className="sticky bottom-3 !bottom-[calc(0.75rem+var(--places-bar,0px))] mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel p-3 shadow-lg">{barParts}</div>
          ) : (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel p-3">{barParts}</div>)}
        </>)}
      <RetestList items={a.retest} to={pathOf} where={where} start={tryOn && <Suspense fallback={null}><TryStart pid={project.id} /></Suspense>} />
      {ask && <Confirm title={`Approve ${selected.items.length} item${selected.items.length === 1 ? '' : 's'}?`} confirmLabel={`Yes, approve ${selected.items.length}`}
        body={<>{selected.hidden > 0 && <p className="mb-2 font-medium text-fg">{hiddenWarning(selected.hidden)}</p>}Approving means you confirm their text is correct. Only approved text is given to Claude Code as instructions. Decisions without a chosen solution are skipped. You can still edit later; approved versions are kept in the history.</>}
        onConfirm={approve} onCancel={() => setAsk(null)} />}
      {askReject && <Confirm title={`Say no to ${rejectable.items.length} item${rejectable.items.length === 1 ? '' : 's'}?`} confirmLabel={`Yes, say no to ${rejectable.items.length}`}
        body={<>{rejectable.hidden > 0 && <p className="mb-2 font-medium text-fg">{hiddenWarning(rejectable.hidden)}</p>}{sayNoWords(rejectable.items)}{rejectable.items.length < selected.items.length && ' The project definition is left as it is.'}</>}
        onConfirm={() => reject(rejectable.items)} onCancel={() => setAskReject(null)} />}
    </>
  );
}
