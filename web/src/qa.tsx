import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { QA_LABEL, QA_STATES, newItem, parseItems, parseRuns, tally, runWords, checksFromDesign, splitLongCheck, removeCheck, restoreCheck } from '../../shared/qa.ts';
import type { QaItem, QaRun, QaState, RemovedCheck } from '../../shared/qa.ts';
import { lines } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { parseElements } from '../../shared/uikit.ts';
import { pathTo } from '../../shared/tree.ts';
import { api, ApiError, BAD_ANSWER } from './api.ts';
import { Button, Card, Confirm, Empty, PageError, PageHeader, Progress, cx, fmtDate, useAsync, useUnsaved, LoadState, withHint } from './ui.tsx';
import { unsaved } from './unsaved.ts';
import { useLinkedItem } from './linked-item.ts';
import type { Form } from './unsaved.ts';
import { qaChangedElsewhere, qaNotSaved, qaSaves } from './page-saves.ts';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { toast } from './toast.tsx';
import { removeWithUndo } from './undo.ts';
import { NO_COMPONENT } from './no-component.ts';

const GLYPH: Record<QaState, string> = { todo: '○', pass: '✓', fail: '✕', skip: '–' };
const TONE: Record<QaState, string> = { todo: 'text-muted', pass: 'bg-ok-soft text-ok', fail: 'bg-bad-soft text-bad', skip: 'bg-warn-soft text-warn' };

/** How far each arrow key moves along a check's results. */
const ARROW_STEP: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

// A change that cannot be saved yet (an empty check, say) still has to be shown as typed: showing no checks
// instead would let the next change replace every stored one.
function safeItems(json: string | undefined): QaItem[] {
  try { return parseItems(json); } catch {
    try { const v: unknown = JSON.parse(json ?? ''); return Array.isArray(v) ? (v as QaItem[]).filter((i) => typeof i?.text === 'string') : []; } catch { return []; }
  }
}

// Reports and runs still being sent, kept outside the screen: switching checklists or pages must not allow a second one.
let sending: ReadonlySet<string> = new Set();
const sendingSubs = new Set<() => void>();
const watchSending = (f: () => void) => { sendingSubs.add(f); return () => { sendingSubs.delete(f); }; };
function setSending(key: string, on: boolean) {
  const next = new Set(sending);
  if (on) next.add(key); else next.delete(key);
  sending = next;
  sendingSubs.forEach((f) => f());
}
/** The keys of a checklist's run while it is being sent: one for each button that sends it. */
const runKey = (qaId: string, reset: boolean) => `${qaId}/${reset ? 'new-run' : 'run'}`;
/** The run of each checklist being sent, by checklist id. It settles once the screen of that checklist has been told. */
const running = new Map<string, Promise<void>>();
/** What the screen of a checklist does when a run of it is answered, by checklist id. `failed` says why it was not saved. */
const runOver = new Map<string, (failed: string) => void>();

/** The checks with “Issue created” added to one of them, or nothing if that check has been removed. */
function withIssueNote(items: QaItem[], id: string): QaItem[] | undefined {
  if (!items.some((i) => i.id === id)) return;
  return items.map((i) => (i.id === id ? { ...i, note: `${i.note ? i.note + ' · ' : ''}Issue created` } : i));
}

/** How to mark a check in the checklist that is on screen, by checklist id. */
const onScreen = new Map<string, (checkId: string) => void>();

/**
 * Marks a check as reported in the newest version of its checklist, which may have changed, or left the screen,
 * since the report was started. Writing over it with the list as it was then would undo those changes.
 */
async function markReported(qaId: string, checkId: string) {
  // The checks are not changed while a new run is being saved: the note waits until they are reset.
  if (sending.has(runKey(qaId, true))) await running.get(qaId);
  if (!onScreen.has(qaId)) {
    await qaSaves.finish(qaId);
    let read: Entity | undefined; let unread: unknown;
    try { read = (await api.get(qaId)).entity; } catch (x) { unread = x; }
    // Not opened again while it was being read: the change is made to what was read, plus what still waits to be saved.
    if (!onScreen.has(qaId)) {
      if (unread instanceof ApiError && unread.status === 404) return; // the checklist was deleted
      if (!read) throw unread;
      qaSaves.learn(qaId, read); // the change is saved onto what was just read, so a newer list is not written over
      const next = withIssueNote(safeItems(qaSaves.current(read).data.items), checkId);
      if (next) qaSaves.save(qaId, { data: { items: JSON.stringify(next) } });
      return;
    }
  }
  onScreen.get(qaId)!(checkId);
}

/** How to bring back a removed check in the checklist that is on screen, by checklist id. */
const putBackOnScreen = new Map<string, (r: RemovedCheck) => void>();

/** Undo for a removed check: into the newest version of its checklist, which may have changed or left the screen since. */
async function putBack(qaId: string, removed: RemovedCheck) {
  try {
    if (sending.has(runKey(qaId, true))) await running.get(qaId);
    const here = putBackOnScreen.get(qaId);
    if (here) { here(removed); toast('Check restored.'); return; }
    await qaSaves.finish(qaId);
    const read = (await api.get(qaId)).entity;
    qaSaves.learn(qaId, read);
    const items = safeItems(qaSaves.current(read).data.items);
    qaSaves.save(qaId, { data: { items: JSON.stringify(restoreCheck(items, removed)) } });
    toast('Check restored.');
  } catch (x) {
    toast(x instanceof ApiError && x.status === 404 ? 'The check could not be restored, because this checklist is no longer there. If it was deleted, restore it from the Trash.' : 'The check could not be restored. Check your connection and press Undo again, or add it as a new check.', { tone: 'bad' });
  }
}

/** The form on screen that holds typed text, so that replacing it can ask first. */
type Typing = RefObject<Form | null>;
function useTyping(typing: Typing, text: string) {
  const form = useUnsaved(!!text.trim());
  useLayoutEffect(() => { typing.current = form; }, [typing, form]);
  return form;
}

/** What to say when a change to a checklist failed: what happened, why if the planner said, and what to do next. */
function failure(x: unknown, what: string, afterRefusal: string, retry: string): string {
  const status = x instanceof ApiError ? x.status : 0;
  if (status === 404) return `${what} This checklist is no longer there. If it was deleted, restore it from the Trash, then reload this page.`;
  // The planner was reached and said why not, so the connection is not what to check.
  if (x instanceof ApiError && status >= 400 && status < 500 && x.message !== BAD_ANSWER) return `${what} ${x.message.replace(/([^.!?])$/, '$1.')} ${afterRefusal}`;
  return `${what} Check your connection and ${retry}.`;
}

/** A reason the person can fix on this form (no feature chosen, say). Shown as it is, since it already says what to do. */
class Problem extends Error {}

/** What to say when an action that makes something new failed: what happened, why if the planner said, and what to do next. */
function actionFailure(x: unknown, what: string, again: string): string {
  const status = x instanceof ApiError ? x.status : -1;
  const said = x instanceof ApiError && x.message !== BAD_ANSWER ? x.message.replace(/([^.!?])$/, '$1.') : '';
  if (status === 0) return `${what} Your planner cannot be reached. Check your connection, then ${again}.`;
  if (said && status >= 400 && status < 500) return `${what} ${said} Fix that, then ${again}.`;
  return `${what}${said ? ` ${said}` : ''} Wait a moment, then ${again}.`;
}

function Summary({ items }: { items: QaItem[] }) {
  const t = tally(items);
  const done = t.pass + t.fail + t.skip;
  return (
    <div>
      <Progress value={t.total ? Math.round((done / t.total) * 100) : 0} />
      <div className="mt-1 flex flex-wrap gap-3 text-xs text-muted"><span className="text-ok">✓ {t.pass} passed</span><span className="text-bad">✕ {t.fail} failed</span><span>– {t.skip} skipped</span><span>○ {t.todo} not tested</span><span>{t.total} checks</span></div>
    </div>
  );
}

/** How often an open checklist looks for changes made elsewhere. */
const LOOK_EVERY_MS = 10_000;

function Detail({ qa, parts, feats, typing, gone, onChanged, onCopied }: { qa: Entity; parts: Entity[]; feats: Entity[]; typing: Typing; gone: boolean; onChanged: () => void; onCopied: (id: string) => void }) {
  const { project } = useProject();
  const [items, setItems] = useState<QaItem[]>(() => safeItems(qa.data.items));
  const [notes, setNotes] = useState(qa.data.notes ?? ''); const [name, setName] = useState(qa.data.name ?? qa.title);
  const [open, setOpen] = useState<Set<string>>(new Set()); const [draft, setDraft] = useState('');
  const [askDelete, setAskDelete] = useState(false); const [askReset, setAskReset] = useState(false);
  const [failed, setFailed] = useState(''); // what a button could not do, and what to do about it
  useTyping(typing, draft);
  const latest = useRef(items); latest.current = items; // what is on screen once a save has been answered
  const busy = useSyncExternalStore(watchSending, () => sending);
  const savingRun = busy.has(runKey(qa.id, false)), savingNewRun = busy.has(runKey(qa.id, true));
  // Opened while an earlier screen's new run is still being saved: these are the results from before the reset, and a
  // change to them would save them over it. So the checks are held until the run is answered.
  const [waiting, setWaiting] = useState(() => sending.has(runKey(qa.id, true)));
  const holding = useRef(waiting); // read by `change`, which can run before the screen is drawn again
  const runs: QaRun[] = parseRuns(qa.data.runs);
  useSyncExternalStore(useCallback((f: () => void) => qaSaves.subscribe(f, qa.id), [qa.id]), qaSaves.version);
  const saved = qaSaves.state(qa.id);
  // Deleted somewhere else, or changed in a way that could not be joined with what is on screen: nothing is written over it.
  const deleted = gone || qaSaves.deleted(qa.id);
  const held = deleted || saved === 'conflict';
  const [copying, setCopying] = useState(false);
  const save = (patch: Record<string, string>) => { qaSaves.save(qa.id, { data: patch }, 500); };
  // An emptied name is never sent: the box says so and the saved name stays as it was.
  const nameMissing = !name.trim();
  const unsentBlocks = (what: string, button: string) => setFailed(held
    ? `${what}, because your latest change to this checklist is not saved. Press “Save as a new checklist” above to keep it first.`
    : `${what}, because your latest change to this checklist is not saved. Fix what the message above names, or check your connection and press “Try again”. Once it is saved, press “${button}” again.`);
  // An edit still inside the save delay is sent at once when the checklist leaves the screen, or the tab is left or hidden.
  useEffect(() => {
    const send = () => qaSaves.flush(qa.id);
    const events = [[window, 'beforeunload'], [window, 'pagehide'], [document, 'visibilitychange']] as const;
    for (const [on, type] of events) on.addEventListener(type, send);
    return () => { for (const [on, type] of events) on.removeEventListener(type, send); send(); };
  }, [qa.id]);
  const change = (next: QaItem[]) => { if (holding.current) return; latest.current = next; setItems(next); save({ items: JSON.stringify(next) }); };
  const set = (id: string, patch: Partial<QaItem>) => change(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  // A check's results are one choice: Tab reaches the ticked one, and the arrow keys tick the one before or after it.
  const arrow = (e: KeyboardEvent<HTMLButtonElement>, id: string, from: QaState) => {
    const step = ARROW_STEP[e.key];
    if (!step || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; // Alt+Left, say, still goes back a page
    e.preventDefault(); // the page must not scroll
    const to = (QA_STATES.indexOf(from) + step + QA_STATES.length) % QA_STATES.length;
    (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
    set(id, { state: QA_STATES[to] });
  };
  const addLines = (text: string) => { if (holding.current) return; const ls = text.split('\n').map((l) => l.trim()).filter(Boolean); if (ls.length) change([...items, ...ls.map(newItem)]); setDraft(''); };
  const move = (i: number, d: number) => { const n = [...items]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j], n[i]]; change(n); };
  const removeOne = (id: string) => {
    const r = removeCheck(items, id);
    if (!r) return;
    change(r.items);
    toast('Check removed.', { action: { label: 'Undo', run: () => putBack(qa.id, r.removed) } });
  };
  const t = tally(items);
  // A newer version of this checklist was read, or was joined with a change waiting here: the screen shows it, and what
  // was typed and is not yet saved stays part of it.
  const reloads = qaSaves.reloads(qa.id), merged = qaSaves.merged(qa.id);
  const loaded = useRef({ reloads, merged });
  useEffect(() => {
    const was = loaded.current;
    if (was.reloads === reloads) return;
    loaded.current = { reloads, merged };
    const next = safeItems(qa.data.items);
    latest.current = next; setItems(next); setNotes(qa.data.notes ?? ''); setName(qa.data.name ?? qa.title);
    toast(merged > was.merged
      ? `“${qa.title || 'Untitled'}” was changed somewhere else (another tab, or Claude Code). Your changes and the newer ones are now together.`
      : `“${qa.title || 'Untitled'}” was changed somewhere else (another tab, or Claude Code). You now see the newer version.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloads]);
  useLayoutEffect(() => {
    onScreen.set(qa.id, (checkId) => { const next = withIssueNote(latest.current, checkId); if (next) change(next); });
    putBackOnScreen.set(qa.id, (r) => change(restoreCheck(latest.current, r)));
    runOver.set(qa.id, (message) => {
      if (message) setFailed(message);
      if (!holding.current) return;
      holding.current = false; setWaiting(false);
      const next = safeItems(qaSaves.current(qa).data.items);
      latest.current = next; setItems(next);
    });
    return () => { onScreen.delete(qa.id); putBackOnScreen.delete(qa.id); runOver.delete(qa.id); };
  });

  // After a failure the checklist is read again: the change may have reached the planner although its answer did not reach us.
  // A checklist that is gone is not read again, as that would take it, and the message, off the screen.
  const showFailure = (x: unknown, message: string) => { setFailed(message); if (!(x instanceof ApiError && x.status === 404)) onChanged(); return message; };
  // One run at a time: a second press, on either button, would keep the same results twice.
  async function finishRun(reset: boolean) {
    if (sending.has(runKey(qa.id, false)) || sending.has(runKey(qa.id, true))) return; // it can arrive before the buttons are drawn as disabled
    setSending(runKey(qa.id, reset), true);
    let over = () => {};
    running.set(qa.id, new Promise<void>((done) => { over = done; }));
    let failed = '';
    try { failed = await sendRun(reset); } finally {
      setSending(runKey(qa.id, reset), false);
      running.delete(qa.id);
      // The screen may have been left and opened again since: the one there now is told, or else the corner says it.
      const tell = runOver.get(qa.id);
      if (tell) tell(failed);
      else if (failed) toast(`Checklist “${qa.title || 'Untitled'}”: ${failed}`, { tone: 'bad', ms: 15000 });
      over();
    }
  }
  /** Saves a run. Says why if it could not, and nothing if it did. */
  async function sendRun(reset: boolean): Promise<string> {
    setFailed('');
    const run: QaRun = { at: new Date().toISOString(), pass: t.pass, fail: t.fail, skip: t.skip, total: t.total };
    const next = reset ? items.map((i) => ({ ...i, state: 'todo' as QaState })) : items;
    // Waiting edits go first, so they cannot arrive afterwards and undo the reset. If they are refused, the run
    // (which holds the same checks) is refused for the same reason, and that reason is shown under the buttons.
    await qaSaves.finish(qa.id);
    const what = reset ? 'Could not save this run, so the checklist was not reset.' : 'Could not save this run. Your checks are still here.';
    try {
      // Saved onto the version this screen is showing: a newer one (checks Claude added, say) is never written over.
      const answer = await api.update(qa.id, { data: { runs: JSON.stringify([...runs, run].slice(-50)), items: JSON.stringify(next) }, if_updated_at: qaSaves.stamp(qa.id) }, true);
      qaSaves.learn(qa.id, answer, ['runs', 'items']);
    } catch (x) {
      if (x instanceof ApiError && x.status === 409 && x.body?.changed && x.body.entity) {
        qaSaves.learn(qa.id, x.body.entity);
        return showFailure(x, `${what} This checklist was changed somewhere else (another tab, or Claude Code) first, and it now shows the newer version. Look it over, then press the button again.`);
      }
      return showFailure(x, failure(x, what, 'Fix that, then try again.', 'try again'));
    }
    // The screen is reset only now. What was typed, added or ticked while saving stays.
    const was = new Map(items.map((i) => [i.id, i.state]));
    const after = reset ? latest.current.map((i) => (i.state === was.get(i.id) ? { ...i, state: 'todo' as QaState } : i)) : latest.current;
    if (reset) setItems(after);
    // The checks on screen replace any waiting or refused ones, so an older list can never be sent after the run.
    // A name or notes still waiting stay waiting and are sent with them.
    if (latest.current !== items || qaSaves.state(qa.id) === 'error') save({ items: JSON.stringify(after) });
    toast(reset ? 'Run saved. The checklist is reset for the next run.' : 'Run saved.'); onChanged();
    return '';
  }
  // The list on screen shows the saved value, so after a failure it goes back by itself.
  async function choose(field: 'part_id' | 'feature_id', value: string) {
    setFailed('');
    try { qaSaves.learn(qa.id, await api.update(qa.id, { data: { [field]: value } }), [field]); }
    catch (x) { return showFailure(x, failure(x, `Could not change the ${field === 'part_id' ? 'component' : 'feature'}.`, 'Reload this page, then choose it again.', 'choose it again')); }
    onChanged();
  }
  async function remove() {
    setAskDelete(false); setFailed('');
    if (!(await qaSaves.finish(qa.id))) return unsentBlocks('The checklist was not deleted', 'Delete');
    try { await removeWithUndo(qa.id, qa.title); onChanged(); }
    catch (x) { setFailed(failure(x, 'The checklist was not deleted.', 'Fix that, then try again.', 'try again')); }
  }
  // What is on screen, with the check being typed, kept as a checklist of its own: the one it came from was deleted or
  // changed somewhere else, and is left as it is there.
  async function saveAsNew() {
    setFailed(''); setCopying(true);
    const typed = draft.split('\n').map((l) => l.trim()).filter(Boolean).map(newItem);
    try {
      const copy = await api.create({ kind: 'qa', project_id: project.id, data: { name: `${name.trim() || 'Untitled'} (my version)`, notes, items: JSON.stringify([...items, ...typed]), part_id: qa.data.part_id ?? '', feature_id: qa.data.feature_id ?? '', runs: qa.data.runs ?? '' } });
      setDraft('');
      qaSaves.discard(qa.id);
      toast(`Saved as a new checklist, “${copy.title}”.`);
      onCopied(copy.id);
    } catch (x) {
      setFailed(`Could not save a new checklist. ${(x as Error).message.replace(/([^.!?])$/, '$1.')} What you typed is still here. Press “Save as a new checklist” to try again.`);
    } finally { setCopying(false); }
  }
  async function reportIssue(i: QaItem) {
    const key = `${qa.id}/${i.id}`;
    if (sending.has(key)) return; // a second press can arrive before the button is drawn as disabled
    setSending(key, true);
    try {
      const e = await api.create({ kind: 'issue', project_id: project.id, data: { name: i.text.slice(0, 120), part_id: qa.data.part_id ?? '', feature_id: qa.data.feature_id ?? '', type: 'Bug', severity: 'Medium', problem: `Failed in the test checklist "${qa.title}": ${i.text}${i.note ? `\n\nNotes from the test: ${i.note}` : ''}`, found_in: `Test run ${new Date().toISOString().slice(0, 10)}` } });
      toast(`Created issue "${e.title}"`);
      try { await markReported(qa.id, i.id); }
      catch { toast(`The issue was created, but its check in “${qa.title}” could not be marked “Issue created”. Do not report it again: open the checklist and add that note to the check yourself.`, { tone: 'bad', ms: 15000 }); }
    } catch (x) { toast(actionFailure(x, 'The issue was not created.', 'press “Report issue” again. This check and its notes are still here'), { tone: 'bad', ms: 15000 }); }
    finally { setSending(key, false); }
  }

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Checklist name" className="min-w-48 flex-1 !text-base font-semibold" value={name} aria-invalid={nameMissing || undefined} aria-describedby={nameMissing ? 'qa-name-need' : undefined}
            onChange={(e) => { setName(e.target.value); if (e.target.value.trim()) save({ name: e.target.value }); else qaSaves.unsave(qa.id, 'name'); }} />
          <span role="status" className="text-xs text-muted">{nameMissing ? '' : saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved ✓' : ''}</span>
          <Button variant="danger" onClick={() => setAskDelete(true)}>Delete</Button>
        </div>
        {nameMissing && <p id="qa-name-need" className="mt-1 text-sm text-bad">Give the checklist a name. An empty name is not saved.</p>}
        {held && (
          <div role="alert" className="mt-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
            <p className="break-words">{qaChangedElsewhere(qa.title, deleted)}</p>
            <Button className="mt-2 min-h-11" disabled={copying} onClick={saveAsNew}>{copying ? 'Saving…' : 'Save as a new checklist'}</Button>
          </div>)}
        {saved === 'error' && (
          <div role="alert" className="mt-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
            <p className="break-words">{qaNotSaved(qa.title, qaSaves.error(qa.id))}</p>
            <Button className="mt-2 min-h-11" onClick={() => { setFailed(''); qaSaves.flush(qa.id); }}>Try again</Button>
          </div>)}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div><label htmlFor="qa-comp" className="mb-1 block text-sm text-muted">Component</label>
            <select id="qa-comp" value={qa.data.part_id ?? ''} onChange={(e) => choose('part_id', e.target.value)}><option value="">{NO_COMPONENT}</option>{parts.map((p) => ({ id: p.id, label: pathTo(parts, p.id).map((x) => x.title).join(' › ') })).sort((a, b) => a.label.localeCompare(b.label)).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div>
          <div><label htmlFor="qa-feat" className="mb-1 block text-sm text-muted">Feature (optional)</label>
            <select id="qa-feat" value={qa.data.feature_id ?? ''} onChange={(e) => choose('feature_id', e.target.value)}><option value="">None</option>{feats.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select></div>
        </div>
        <details className="mt-3"><summary className="cursor-pointer text-sm text-muted">Notes: how to set up the test{notes ? '' : ' (empty)'}</summary>
          <textarea aria-label="Notes" className="mt-2" value={notes} onChange={(e) => { setNotes(e.target.value); save({ notes: e.target.value }); }} /></details>
        <div className="mt-3"><Summary items={items} /></div>
        <div className="mt-3 flex flex-wrap gap-2"><Button onClick={() => finishRun(false)} disabled={!t.total || savingRun || savingNewRun}>{savingRun ? 'Saving…' : 'Save this run'}</Button><Button onClick={() => setAskReset(true)} disabled={!t.total || savingRun || savingNewRun}>{savingNewRun ? 'Saving…' : 'Save and start a new run'}</Button></div>
        {failed && <PageError className="mt-3 text-bad" text={failed} />}
      </Card>

      <Card className="!p-0">
        {waiting && <p role="status" className="border-b border-line px-3 py-2 text-sm text-muted">A new run is being saved. You can change the checks again once it is saved.</p>}
        <fieldset disabled={waiting} className={cx('min-w-0', waiting && 'opacity-60')}>
        <ul className="divide-y divide-line">
          {items.length === 0 && <li className="p-4 text-sm text-muted">No checks yet. Add the first one below, or paste several lines at once.</li>}
          {items.map((it, i) => (
            <li key={it.id} className="px-3 py-2">
              {/* The text comes first and takes the whole line when there is not room for it beside the buttons. */}
              <div className="flex flex-wrap items-center gap-2">
                {/* A box that grows with its text: the hidden copy behind it, wrapped the same way, gives it its height. */}
                <div className="grid min-w-0 grow basis-72 grid-cols-1">
                  <div aria-hidden="true" className="invisible col-start-1 row-start-1 whitespace-pre-wrap break-words border border-transparent px-2.5 py-[7px] pointer-coarse:text-[16px]">{it.text}</div>
                  <textarea aria-label="Check" className="col-start-1 row-start-1 self-stretch !resize-none overflow-hidden !min-h-[38px] pointer-coarse:!min-h-11 !border-transparent !bg-transparent hover:!border-field focus-visible:!border-field pointer-coarse:!border-field" rows={1} value={it.text} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} onChange={(e) => set(it.id, { text: e.target.value.replace(/[\r\n]+/g, ' ') })} />
                </div>
                <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                  {it.state === 'fail' && <Button disabled={busy.has(`${qa.id}/${it.id}`)} onClick={() => reportIssue(it)}>{busy.has(`${qa.id}/${it.id}`) ? 'Creating issue…' : 'Report issue'}</Button>}
                  <div className="flex shrink-0 overflow-hidden rounded-lg border border-line" role="radiogroup" aria-label={`Result of ${it.text}`}>
                    {QA_STATES.map((s) => <button key={s} role="radio" aria-checked={it.state === s} title={QA_LABEL[s]} aria-label={QA_LABEL[s]} tabIndex={it.state === s ? 0 : -1} onKeyDown={(e) => arrow(e, it.id, s)} onClick={() => set(it.id, { state: s })} className={cx('h-8 w-8 text-sm focus-visible:!-outline-offset-2 pointer-coarse:min-w-11', it.state === s ? TONE[s] + ' font-semibold' : 'text-muted hover:bg-sunken')}>{GLYPH[s]}</button>)}
                  </div>
                  {/* With a mouse these sit in the row itself. On touch they wrap together onto one line, each at least 44 px square, and Remove sits a gap apart from the arrows so a finger aimed at ↓ does not delete the check. */}
                  <div className="contents pointer-coarse:ml-auto pointer-coarse:flex pointer-coarse:gap-2">
                    <button className={cx('px-1 text-sm pointer-coarse:min-h-11 pointer-coarse:min-w-11', it.note ? 'text-accent' : 'text-muted')} aria-label="Note" title="Note" onClick={() => setOpen((s) => { const n = new Set(s); if (n.has(it.id)) n.delete(it.id); else n.add(it.id); return n; })}>💬</button>
                    {withHint(<button className="px-1 text-muted disabled:opacity-30 pointer-coarse:min-h-11 pointer-coarse:min-w-11" disabled={i === 0} aria-label="Move up" onClick={() => move(i, -1)}>↑</button>)}
                    {withHint(<button className="px-1 text-muted disabled:opacity-30 pointer-coarse:min-h-11 pointer-coarse:min-w-11" disabled={i === items.length - 1} aria-label="Move down" onClick={() => move(i, 1)}>↓</button>)}
                    {withHint(<button className="px-1 text-muted hover:text-bad pointer-coarse:ml-4 pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-label="Remove check" onClick={() => removeOne(it.id)}>×</button>)}
                  </div>
                </div>
              </div>
              {(open.has(it.id) || it.note) && <input aria-label="Note for this check" className="mt-1 text-sm" placeholder="What happened, what you saw…" value={it.note} onChange={(e) => set(it.id, { note: e.target.value })} />}
            </li>))}
        </ul>
        </fieldset>
        <form className="flex flex-wrap gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); addLines(draft); }}>
          <textarea aria-label="Add a check" rows={1} aria-describedby="qa-add-hint" className="!min-h-[38px] pointer-coarse:!min-h-11 min-w-0 flex-1" placeholder="Add a check…" value={draft} onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addLines(draft); } }} onPaste={(e) => { const txt = e.clipboardData.getData('text'); if (!holding.current && txt.includes('\n')) { e.preventDefault(); addLines(txt); } }} />
          <Button variant="primary" disabled={waiting || !draft.trim()}>Add</Button>
          <p id="qa-add-hint" className="w-full text-xs text-muted">Press Enter to add. Paste several lines to add several checks.</p>
        </form>
      </Card>

      {runs.length > 0 && (
        <Card><h3 className="mb-2 font-semibold">Past runs</h3>
          <ul className="space-y-1 text-sm">{[...runs].reverse().slice(0, 8).map((r) => <li key={r.at} className="flex justify-between gap-2"><span>{fmtDate(r.at)}</span><span className="text-right text-muted">{runWords(r)}</span></li>)}</ul></Card>)}

      {askDelete && <Confirm danger title={`Delete "${qa.title}"?`} confirmLabel="Delete" body="It moves to the trash and you can undo it." onConfirm={remove} onCancel={() => setAskDelete(false)} />}
      {askReset && <Confirm title="Save this run and reset?" confirmLabel="Save and reset" body="The result of every check goes back to Not tested. This run's totals are kept under Past runs." onConfirm={async () => { setAskReset(false); await finishRun(true); }} onCancel={() => setAskReset(false)} />}
    </div>
  );
}

export function QaPage() {
  const { project } = useProject();
  const scope = useScope();
  const reading = useRef(false);
  const all = useAsync(() => { reading.current = true; return api.list({ project: project.id, kind: 'qa' }).finally(() => { reading.current = false; }); }, [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const [sel, setSel] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const typing = useRef<Form | null>(null);
  useEffect(() => { qaSaves.forgetAnswers(); }, []); // answers from an earlier visit must not hide what is read now
  // Each list read says which versions are the newest: a checklist changed elsewhere then shows the newer one, or has it joined with what waits here.
  useEffect(() => { if (all.data) qaSaves.seen(project.id, all.data); }, [all.data, project.id]);
  // Changes made elsewhere (another tab, Claude Code) show up by themselves, and when you come back to this tab.
  useEffect(() => {
    const look = () => { if (!reading.current && document.visibilityState !== 'hidden') all.reload(); };
    const timer = setInterval(look, LOOK_EVERY_MS);
    window.addEventListener('focus', look); document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look); };
    // reload only sets state, so the first one keeps working
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const kept = useRef<Entity | null>(null); // the checklist last on screen, for when it is deleted elsewhere with text still typed
  const swap = (go: () => void) => (typing.current ? unsaved.leave({ by: 'replacing a form', form: typing.current }, go) : go());
  const startNew = () => { if (!creating) swap(() => setCreating(true)); };
  const P = parts.data ?? []; const F = feats.data ?? [];
  // Checklists as last changed here, even where the list was read before that.
  const list = (all.data ?? []).map((q) => qaSaves.current(q)).filter((q) => !scope.ids || scope.ids.has(q.data.part_id) || (!q.data.part_id && !!q.data.feature_id && scope.ids.has(F.find((f) => f.id === q.data.feature_id)?.data.part_id ?? '')));
  // A checklist deleted elsewhere stays on screen while something typed for it is not saved, so that text is not lost.
  const missing = (id: string) => !!all.data && !all.data.some((q) => q.id === id);
  const left = qaSaves.held(project.id).filter((h) => h.deleted && missing(h.id)).map((h) => qaSaves.known(h.id)).filter((q): q is Entity => !!q);
  if (sel && !creating && missing(sel) && kept.current?.id === sel && typing.current?.dirty && !left.some((q) => q.id === sel)) left.push(kept.current);
  const shown = [...left, ...list];
  const current = shown.find((q) => q.id === sel) ?? shown[0] ?? null;
  const goneNow = !!current && left.includes(current);
  if (current && !goneNow) kept.current = current;
  // The checklist on screen stays on screen, even if one made somewhere else comes first in a newer list.
  if (!sel && current) setSel(current.id);
  useSyncExternalStore(useCallback((f: () => void) => qaSaves.subscribe(f, current?.id), [current?.id]), qaSaves.version);
  useLinkedItem(all.data ? list : null, creating ? 'new' : current, (q) => { setSel(q.id); setCreating(false); }, all.reload);
  // Without the components and features the choice boxes would be empty, and a saved choice would look like "The whole project" or "None".
  // So the page waits for all three lists; a failed read of any of them says which, and what to do.
  const loadAll = () => { all.reload(); parts.reload(); feats.reload(); };
  if (!all.data) return <LoadState error={all.error} onRetry={loadAll} />;
  if (!parts.data || !feats.data) {
    const lost = [!parts.data && parts.error && 'components', !feats.data && feats.error && 'features'].filter(Boolean).join(' and ');
    return <LoadState error={lost ? `Could not load your ${lost}, so the test checklists are not shown. ${(!parts.data && parts.error) || feats.error}` : null} onRetry={loadAll} />;
  }
  const newChecklist = <NewChecklist parts={P} feats={F} typing={typing} onCreated={(id) => { setCreating(false); setSel(id); all.reload(); }} onCancel={() => setCreating(false)} />;
  return (
    <>
      <PageHeader title="Test checklists" help="Checklists for testing: one per feature, one per component, whatever fits. Tick each check as pass, fail or skip, and report a failure as an issue with one click."
        actions={<Button variant="primary" onClick={startNew}>New checklist</Button>} />
      {shown.length === 0 && !creating && <Empty><p className="mb-3">No checklists yet. Start one from a feature's acceptance criteria, from a design, or from scratch.</p><Button variant="primary" onClick={startNew}>New checklist</Button></Empty>}
      {(shown.length > 0 || creating) && (
        // The new checklist form keeps this one place, also when a first checklist appears: moving it would empty it.
        <div className={cx('grid gap-4', shown.length > 0 && 'lg:grid-cols-[260px_minmax(0,1fr)]')}>
          {shown.length > 0 && <ul className="space-y-2">
            {shown.map((q) => { const t = tally(safeItems(q.data.items)); const comp = P.find((p) => p.id === q.data.part_id)?.title; return (
              <li key={q.id}><button onClick={() => { if (q.id !== current?.id || creating) swap(() => { setSel(q.id); setCreating(false); }); }} className={cx('w-full rounded-xl border p-3 text-left', q.id === current?.id && !creating ? 'border-accent bg-accent-soft' : 'border-line bg-panel hover:border-accent')}>
                <div className="font-medium">{q.title || 'Untitled'}</div><div className="text-xs text-muted">{comp ?? NO_COMPONENT}</div>
                {left.includes(q) && <div className="text-xs text-bad">Deleted somewhere else, not saved</div>}
                <div className="mt-2"><Progress value={t.total ? Math.round(((t.pass + t.fail + t.skip) / t.total) * 100) : 0} /></div>
                <div className="mt-1 text-xs text-muted"><span className="text-ok">✓ {t.pass}</span> · <span className="text-bad">✕ {t.fail}</span> · ○ {t.todo}</div>
              </button></li>); })}
          </ul>}
          <div>{creating ? newChecklist : current ? <Detail key={current.id} qa={current} parts={P} feats={F} typing={typing} gone={goneNow} onChanged={() => all.reload()} onCopied={(id) => { setSel(id); all.reload(); }} /> : null}</div>
        </div>)}
    </>
  );
}

function NewChecklist({ parts, feats, typing, onCreated, onCancel }: { parts: Entity[]; feats: Entity[]; typing: Typing; onCreated: (id: string) => void; onCancel: () => void }) {
  const { project } = useProject();
  const scope = useScope();
  const [name, setName] = useState(''); const [part, setPart] = useState(scope.nodeId ?? ''); const [feature, setFeature] = useState('');
  const [template, setTemplate] = useState<'blank' | 'acceptance' | 'design' | 'retest'>('blank'); const [busy, setBusy] = useState(false);
  const form = useTyping(typing, name);
  const options = useMemo(() => parts.map((p) => ({ id: p.id, label: pathTo(parts, p.id).map((x) => x.title).join(' › ') })).sort((a, b) => a.label.localeCompare(b.label)), [parts]);
  async function create() {
    setBusy(true);
    try {
      let texts: string[] = [];
      const f = feats.find((x) => x.id === feature);
      if (template === 'acceptance') { if (!f) throw new Problem('Choose a feature first.'); texts = [...lines(f.data.acceptance), ...lines(f.data.requirements).map((r) => `Requirement: ${r}`)]; if (!texts.length) throw new Problem('That feature has no acceptance criteria or requirements yet.'); }
      if (template === 'design') {
        if (!part) throw new Problem('Choose a component first.');
        const pages = (await api.list({ project: project.id, kind: 'page' })).filter((p) => p.data.part_id === part);
        if (!pages.length) throw new Problem('That component has no design pages yet.');
        const nameOf = (v: string) => pages.find((x) => x.id === v)?.title ?? v;
        texts = pages.flatMap((p) => { try { return checksFromDesign(p.title, parseElements(p.data.elements), nameOf); } catch { return []; } });
      }
      if (template === 'retest') {
        const iss = (await api.list({ project: project.id, kind: 'issue' })).filter((i) => i.status === 'Fixed (needs retest)' && (!part || i.data.part_id === part));
        if (!iss.length) throw new Problem('No issues are waiting for a retest here.');
        texts = iss.map((i) => `Retest: ${i.title}`);
      }
      const q = await api.create({ kind: 'qa', project_id: project.id, data: { name: name.trim() || (f ? `Test checklist: ${f.title}` : options.find((o) => o.id === part)?.label.split(' › ').pop() ? `Test checklist: ${options.find((o) => o.id === part)!.label.split(' › ').pop()}` : 'Test checklist'), part_id: part || (f?.data.part_id ?? ''), feature_id: feature, items: JSON.stringify(texts.flatMap((t) => splitLongCheck(t)).map(newItem)) } });
      form.dirty = false; onCreated(q.id);
    } catch (x) {
      toast(x instanceof Problem ? x.message : actionFailure(x, 'The checklist was not created.', 'press “Create checklist” again. What you typed is still here'), { tone: 'bad', ms: x instanceof Problem ? undefined : 15000 });
    } finally { setBusy(false); }
  }
  return (
    <Card>
      <h2 className="mb-3 text-lg font-semibold">New checklist</h2>
      <div className="space-y-3">
        <div><label htmlFor="qa-name" className="mb-1 block text-sm font-medium">Name</label><input id="qa-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Leave empty to name it after the feature or component" /></div>
        <div className="grid gap-3 md:grid-cols-2">
          <div><label htmlFor="qn-comp" className="mb-1 block text-sm font-medium">Component</label><select id="qn-comp" value={part} onChange={(e) => setPart(e.target.value)}><option value="">{NO_COMPONENT}</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div>
          <div><label htmlFor="qn-feat" className="mb-1 block text-sm font-medium">Feature (optional)</label><select id="qn-feat" value={feature} onChange={(e) => setFeature(e.target.value)}><option value="">None</option>{feats.filter((f) => !part || f.data.part_id === part).map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select></div>
        </div>
        <fieldset><legend className="mb-1 text-sm font-medium">Start from</legend>
          {([['blank', 'Nothing: I will write the checks'], ['acceptance', 'The feature\'s acceptance criteria and requirements'], ['design', 'The design pages of the component (one check per control)'], ['retest', 'Issues marked "Fixed (needs retest)"']] as const).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 py-0.5 text-sm"><input type="radio" className="!w-auto" name="tpl" checked={template === k} onChange={() => setTemplate(k)} /> {l}</label>))}
        </fieldset>
        <div className="flex gap-2"><Button variant="primary" onClick={create} disabled={busy}>Create checklist</Button><Button variant="ghost" onClick={() => unsaved.leave({ by: 'replacing a form', form }, onCancel)}>Cancel</Button></div>
      </div>
    </Card>
  );
}
