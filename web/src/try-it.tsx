// "Try it" (Settings → Experimental): what Claude Code finished, one card at a time, with "It works", "Something is
// wrong" and "Not now". Opened with ?try=1 on Needs you. It uses only the status, comment and create calls the app
// already has, and stores nothing of its own: leaving forgets what was skipped.
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { lines } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { builtLine, claudeSaid, closingSentence, issueName, keepOrder, readyToTry, tryList } from '../../shared/try-list.ts';
import { ApiError, api, newerRecord } from './api.ts';
import { useProject } from './App.tsx';
import { couldNot } from './could-not.ts';
import { openUrl } from './item-url.ts';
import { aboveBar, toast } from './toast.tsx';
import { Button, Card, Confirm, LinkButton, LoadState, PageHeader, useAsync, useUnsaved } from './ui.tsx';
import { completedQuestion, offerStatusUndo } from './undo.ts';
import { unsaved } from './unsaved.ts';

/** How a card was answered, and the version the record had just after, so that an Undo (a newer version back in the list) can be told apart. */
interface Answer { outcome: 'works' | 'back'; at: string }

/** Where the person is in the cards. Only for this visit. */
interface Deck {
  /** The order the cards were first shown in; items that are gone drop out, new ones and undone ones join at the end. */
  order: string[];
  answers: ReadonlyMap<string, Answer>;
  /** Answered or "Not now" in this round. */
  passed: ReadonlySet<string>;
  /** "Not now" in the first round: offered once more at the end. */
  skipped: string[];
  /** The skipped cards were offered again. */
  again: boolean;
  /** Cards moved past in this round, for "Card 2 of 5". */
  moves: number;
  /** Counts every move to another card, so the keyboard can follow it. */
  turn: number;
}
const START: Deck = { order: [], answers: new Map(), passed: new Set(), skipped: [], again: false, moves: 0, turn: 0 };

type Lists = [Entity[], Entity[]];

/** The lists were read again: keep the order, and put an answered item that is ready again (its answer was undone) back at the end. */
function syncDeck(d: Deck, ready: Entity[]): Deck {
  const now = new Map(ready.map((r) => [r.id, r]));
  const undone = [...d.answers].filter(([id, a]) => (now.get(id)?.updated_at ?? '') > a.at).map(([id]) => id);
  const order = keepOrder(d.order.filter((id) => !undone.includes(id)), ready).map((r) => r.id);
  if (!undone.length && order.length === d.order.length && order.every((id, i) => id === d.order[i])) return d;
  const answers = new Map(d.answers); const passed = new Set(d.passed);
  for (const id of undone) { answers.delete(id); passed.delete(id); }
  return { ...d, order, answers, passed };
}

const CHANGED = 'This was changed somewhere else. Read it again, then choose.';
const COMMENT_FAILED = 'It is open again, but your words were not sent. Press Send again.';

/**
 * Needs you, in "Fixes to retest": the way into the cards, with how many fixes and features are ready, and a line about the
 * built features. It reads the issues and features itself; if they cannot be read, it shows nothing and the section is as before.
 */
export function TryStart({ pid }: { pid: string }) {
  const lists = useAsync<Lists>(() => Promise.all([api.list({ project: pid, kind: 'issue' }), api.list({ project: pid, kind: 'feature' })]), [pid]);
  if (!lists.data) return null;
  const { ready, waiting } = tryList({ issues: lists.data[0], features: lists.data[1] });
  return (
    <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
      {ready.length > 0 && <LinkButton variant="primary" className="min-h-11 w-full sm:w-auto" to={{ search: '?try=1' }}>Try them one at a time ({ready.length})</LinkButton>}
      <p className="text-sm text-muted">{builtLine(ready.filter((r) => r.kind === 'feature').length, waiting.length)}</p>
    </div>
  );
}

/** Progress, above the groups: "5 things are ready to try", leading to the cards. Nothing when none are. */
export function ReadyToTry({ pid, issues, features }: { pid: string; issues: Entity[]; features: Entity[] }) {
  const n = tryList({ issues, features }).ready.length;
  return n > 0 ? <p className="mb-4"><Link className="tap-link font-medium text-accent" to={`/p/${pid}/needs?try=1`}>{readyToTry(n)}</Link></p> : null;
}

function BackLink() {
  const { pathname } = useLocation();
  return <Link className="tap-link text-accent" to={pathname}>Back to Needs you</Link>;
}

export function TryIt() {
  const { project } = useProject();
  const pid = project.id;
  // Read again about 60 ms after every change. The card on screen is held below, never looked up in these lists.
  const lists = useAsync<Lists>(() => Promise.all([api.list({ project: pid, kind: 'issue' }), api.list({ project: pid, kind: 'feature' })]), [pid]);
  const [deck, setDeck] = useState<Deck>(START);
  const [card, setCard] = useState<Entity | null>(null);
  const [synced, setSynced] = useState<Lists | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // After each card the keyboard and screen reader go to the next heading (or the closing one).
  useEffect(() => { if (deck.turn > 0) heading.current?.focus(); }, [deck.turn]);

  const listed = lists.data ? tryList({ issues: lists.data[0], features: lists.data[1] }) : null;
  const ready = new Map((listed?.ready ?? []).map((r) => [r.id, r]));
  const queue = deck.order.filter((id) => ready.has(id) && !deck.answers.has(id) && !deck.passed.has(id) && id !== card?.id);
  // Both are worked out while drawing, so the page never shows a moment of "nothing to try" between two cards.
  if (lists.data && lists.data !== synced) { setSynced(lists.data); setDeck((d) => syncDeck(d, listed!.ready)); }
  else if (lists.data && !card && queue.length) setCard(ready.get(queue[0])!);

  if (!lists.data) return (
    <>
      <PageHeader title="Try it" />
      <LoadState error={lists.error && `Could not load what is ready to try. ${lists.error}`} onRetry={lists.reload}><p className="mt-3"><BackLink /></p></LoadState>
    </>
  );

  const moveOn = (id: string, change: (d: Deck) => Partial<Deck>) => {
    setCard(null);
    setDeck((d) => ({ ...d, ...change(d), passed: new Set(d.passed).add(id), moves: d.moves + 1, turn: d.turn + 1 }));
  };
  const answered = (id: string, a: Answer) => moveOn(id, (d) => ({ answers: new Map(d.answers).set(id, a) }));
  const notNow = (id: string) => moveOn(id, (d) => ({ skipped: d.again || d.skipped.includes(id) ? d.skipped : [...d.skipped, id] }));
  const tryAnyway = (f: Entity) => unsaved.leave({ by: 'leaving edit mode' }, () => { unsaved.closeEdited(); setCard(f); setDeck((d) => ({ ...d, turn: d.turn + 1 })); });
  const skippedLeft = deck.skipped.filter((id) => ready.has(id) && !deck.answers.has(id));
  const lookAgain = () => setDeck((d) => ({ ...d, again: true, passed: new Set([...d.passed].filter((id) => !d.skipped.includes(id))), moves: 0, turn: d.turn + 1 }));
  const results = [...deck.answers.values()];
  const works = results.filter((a) => a.outcome === 'works').length;
  const back = results.length - works;
  const waiting = (listed?.waiting ?? []).filter((w) => w.feature.id !== card?.id);

  return (
    <>
      <PageHeader title="Try it" help="One thing at a time: try it, then say whether it works. Nothing changes until you press a button." actions={<BackLink />} />
      {lists.error && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
          <span className="min-w-0 break-words">Could not refresh the list, so what comes next may be out of date. Check your connection, then try again.</span>
          <Button type="button" className="min-h-11" onClick={lists.reload}>Try again</Button>
        </div>)}
      {card
        ? <TryCard key={`${card.id}:${deck.turn}`} entity={card} pid={pid} heading={heading} place={`Card ${deck.moves + 1} of ${deck.moves + 1 + queue.length}`}
          onAnswered={(a) => answered(card.id, a)} onNotNow={() => notNow(card.id)} onNewer={setCard} />
        : (
          <Card>
            <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">{deck.moves || results.length ? 'That was the last one' : 'Nothing is waiting to be tried'}</h2>
            {(deck.moves > 0 || results.length > 0) && <p className="mt-2">{closingSentence(works, back)}</p>}
            {back > 0 && <p className="mt-1 text-sm text-muted">What you sent back waits under Issues for Claude Code.</p>}
            {skippedLeft.length > 0 && !deck.again && (
              <div className="mt-4">
                <p>{skippedLeft.length === 1 ? 'You skipped 1. Look at it now?' : `You skipped ${skippedLeft.length}. Look at them now?`}</p>
                <Button variant="primary" className="mt-2 min-h-11 w-full sm:w-auto" onClick={lookAgain}>{skippedLeft.length === 1 ? 'Look at it now' : 'Look at them now'}</Button>
              </div>)}
            <p className="mt-4"><BackLink /></p>
          </Card>)}
      {waiting.length > 0 && (
        <details className="mt-6">
          <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">Waiting for a fix first ({waiting.length})</summary>
          <p className="mb-2 text-sm text-muted">These features are built, but an issue about them is still open or waits for a retest. You can try one anyway.</p>
          <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
            {waiting.map((w) => (
              <li key={w.feature.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 break-words"><span className="font-medium">{w.feature.title || 'Untitled'}</span>
                  <span className="block text-xs text-muted">{w.issues === 1 ? '1 issue is not fixed yet' : `${w.issues} issues are not fixed yet`}</span></span>
                <Button className="min-h-11 w-full shrink-0 sm:w-auto" aria-label={`Try “${w.feature.title || 'Untitled'}” anyway`} onClick={() => tryAnyway(w.feature)}>Try it anyway</Button>
              </li>))}
          </ul>
        </details>)}
    </>
  );
}

/** One part of a card: a heading and its words, or its lines as a list. */
interface Part { label: string; text?: string; items?: string[]; numbered?: boolean }

/** What a card says. A fix: what was wrong and how to see it. A feature: its approved text, because that is what was built. */
function partsOf(e: Entity): { title: string; parts: Part[] } {
  if (e.kind === 'issue') return { title: e.title, parts: [
    { label: 'What was wrong', text: e.data.problem },
    { label: 'How to see it', items: lines(e.data.steps), numbered: true },
    { label: 'What should happen', text: e.data.expected },
  ] };
  const a = e.approved ?? e.data;
  return { title: a.name || e.title, parts: [
    { label: 'What it should do', text: a.expected_result || a.behavior || a.description },
    { label: 'How you know it works', items: lines(a.acceptance) },
    { label: 'How to test it', text: a.testing_plan },
  ] };
}

function TryCard({ entity, pid, heading, place, onAnswered, onNotNow, onNewer }: {
  entity: Entity; pid: string; heading: RefObject<HTMLHeadingElement | null>; place: string;
  onAnswered: (a: Answer) => void; onNotNow: () => void; onNewer: (e: Entity) => void;
}) {
  const isFix = entity.kind === 'issue';
  const { title, parts } = partsOf(entity);
  const name = title || 'Untitled';
  const shown = parts.filter((p) => (p.items ? p.items.length > 0 : !!p.text?.trim()));
  const [words, setWords] = useState('');
  const [box, setBox] = useState(false);
  // A fix set to Open whose words could not be sent: pressing again sends only the words.
  const [opened, setOpened] = useState<Entity | null>(null);
  const [msg, setMsg] = useState<{ text: string; gone?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false); // also outside the state: a second press can come before the screen is drawn again
  const [ask, setAsk] = useState(false);
  const [said, setSaid] = useState<{ text: string | null; failed?: boolean } | undefined>();
  const area = useRef<HTMLTextAreaElement>(null);
  const [focusBox, setFocusBox] = useState(0);
  const form = useUnsaved(words.trim() !== '', () => setWords(''));

  useEffect(() => {
    let live = true;
    api.comments(entity.id).then((cs) => { if (live) setSaid({ text: claudeSaid(cs) }); }, () => { if (live) setSaid({ text: null, failed: true }); });
    return () => { live = false; };
  }, [entity.id]);
  useEffect(() => { if (focusBox) area.current?.focus(); }, [focusBox]);

  /** Runs one request at a time: the buttons are off meanwhile, so a double press sends once. */
  async function run(work: () => Promise<void>) {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(true); setMsg(null);
    try { await work(); } finally { busyNow.current = false; setBusy(false); }
  }
  /** A refused change shows the newer text and saves nothing; anything else says what happened and what to do. */
  function failed(what: string, x: unknown) {
    const newer = newerRecord(x);
    if (newer) { onNewer(newer); setMsg({ text: CHANGED }); }
    else setMsg({ text: couldNot(what, x), gone: x instanceof ApiError && x.status === 404 });
  }
  /** Typed words are never lost without asking. */
  const leaveWords = (go: () => void) => {
    if (busyNow.current) return;
    unsaved.leave({ by: 'replacing a form', form }, () => { form.dirty = false; setWords(''); go(); });
  };
  // The version on screen. After Open was saved it is that one, so a change of mind is not refused as someone else's.
  const held = opened ?? entity;

  const itWorks = () => leaveWords(() => {
    if (!isFix) { setAsk(true); return; }
    void run(async () => {
      try { const changed = await api.setStatus(entity.id, 'Verified', false, held.updated_at); offerStatusUndo(held, 'Verified'); onAnswered({ outcome: 'works', at: changed.updated_at }); }
      catch (x) { failed(`“${name}” was not marked as working.`, x); }
    });
  });
  const complete = () => { setAsk(false); void run(async () => {
    try { const changed = await api.setStatus(entity.id, 'Completed', true, held.updated_at); offerStatusUndo(held, 'Completed'); onAnswered({ outcome: 'works', at: changed.updated_at }); }
    catch (x) { failed(`Could not mark "${name}" as completed.`, x); }
  }); };
  const somethingWrong = () => { if (!busyNow.current) { setBox(true); setFocusBox((n) => n + 1); } };
  const notNow = () => leaveWords(() => (opened ? onAnswered({ outcome: 'back', at: opened.updated_at }) : onNotNow()));

  async function sendBack() {
    const text = words.trim();
    if (!text) { setMsg({ text: 'Write what you see first, then press Send it back.' }); setFocusBox((n) => n + 1); return; }
    await run(async () => {
      if (isFix) {
        let now = opened;
        if (!now) {
          try { now = await api.setStatus(entity.id, 'Open', false, entity.updated_at); setOpened(now); }
          catch (x) { failed(`“${name}” was not sent back.`, x); return; }
        }
        try { await api.addComment(entity.id, text); }
        catch { setMsg({ text: COMMENT_FAILED }); return; }
        form.dirty = false; setWords('');
        offerStatusUndo(entity, 'Open');
        onAnswered({ outcome: 'back', at: now.updated_at });
        return;
      }
      // A feature keeps its status: one new issue linked to it says what is wrong, so no second write can fail halfway.
      let made: Entity;
      try { made = await api.create({ kind: 'issue', project_id: pid, data: { name: issueName(text), problem: text, feature_id: entity.id, type: 'Bug' } }); }
      catch (x) { failed(`Your words about “${name}” were not sent.`, x); return; }
      form.dirty = false; setWords('');
      toast(`Sent back: “${made.title || 'Untitled'}” waits under Issues for Claude Code.`);
      onAnswered({ outcome: 'back', at: entity.updated_at });
    });
  }

  const off = 'aria-disabled:opacity-50';
  return (
    <>
      <Card>
        <p className="text-sm text-muted">{place} · {isFix ? 'A fix' : 'A feature'}</p>
        <h2 ref={heading} tabIndex={-1} className="mt-1 break-words text-lg font-semibold">{name}</h2>
        {shown.length > 0
          ? <dl className="mt-3 space-y-3">{shown.map((p) => (
            <div key={p.label}><dt className="font-medium">{p.label}</dt>
              <dd className="mt-0.5 break-words">{p.items
                ? (p.numbered ? <ol className="list-decimal space-y-0.5 pl-5">{p.items.map((l, i) => <li key={i}>{l}</li>)}</ol> : <ul className="list-disc space-y-0.5 pl-5">{p.items.map((l, i) => <li key={i}>{l}</li>)}</ul>)
                : <span className="whitespace-pre-wrap">{p.text}</span>}</dd></div>))}</dl>
          : <p className="mt-3 text-muted">There is no description of how to try this.</p>}
        {said === undefined && <p className="mt-3 text-sm text-muted">Loading what Claude Code says it changed…</p>}
        {said?.failed && <p className="mt-3 text-sm text-muted">Could not load what Claude Code says it changed. The rest of this card is complete.</p>}
        {said?.text && <div className="mt-3"><h3 className="font-medium">What Claude Code says it changed</h3><p className="mt-0.5 whitespace-pre-wrap break-words">{said.text}</p></div>}
        <p className="mt-3"><Link className="tap-link text-accent" to={openUrl(entity)}>Open the whole page</Link></p>
        {box && (
          <div className="mt-4">
            <label htmlFor="try-what-you-see" className="font-medium">What do you see?</label>
            <p id="try-what-you-see-help" className="text-sm text-muted">{isFix ? 'Say what still goes wrong. The fix is opened again and your words go with it to Claude Code.' : 'Say what goes wrong. It becomes a new issue about this feature, which waits under Issues for Claude Code.'}</p>
            <textarea id="try-what-you-see" ref={area} rows={4} className="mt-1 w-full" aria-describedby="try-what-you-see-help" value={words} onChange={(e) => setWords(e.target.value)} />
            <Button variant="primary" className={`mt-2 min-h-11 w-full sm:w-auto ${off}`} aria-disabled={busy} onClick={() => void sendBack()}>{opened ? 'Send again' : 'Send it back'}</Button>
          </div>)}
        {msg && (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
            <span className="min-w-0 break-words">{msg.text}</span>
            {msg.gone && <Button type="button" className="min-h-11" onClick={notNow}>Next card</Button>}
          </div>)}
      </Card>
      {/* Pinned above the Four places bar, and given to aboveBar so an Undo message never covers the buttons on a phone. */}
      <div ref={aboveBar} className="sticky bottom-3 !bottom-[calc(0.75rem+var(--places-bar,0px))] mt-4 grid gap-2 rounded-xl border border-line bg-panel p-3 shadow-lg sm:grid-cols-3">
        <span role="status" className="sr-only">{busy ? 'Saving…' : ''}</span>
        <Button variant="primary" className={`min-h-11 w-full ${off}`} aria-disabled={busy} onClick={itWorks}>It works</Button>
        <Button className={`min-h-11 w-full ${off}`} aria-disabled={busy} aria-expanded={box} onClick={somethingWrong}>Something is wrong</Button>
        <Button variant="ghost" className={`min-h-11 w-full ${off}`} aria-disabled={busy} onClick={notNow}>Not now</Button>
      </div>
      {ask && <Confirm {...completedQuestion(name)} onConfirm={complete} onCancel={() => setAsk(false)} />}
    </>
  );
}
