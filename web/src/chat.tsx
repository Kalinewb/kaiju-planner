// The Chat page (an experimental setting): the questions your AI team asked, as cards you answer with one tap,
// and the messages between you and Claude Code. It is a view over decisions and comments (server/chat.ts).
// Everything Claude wrote is shown as plain text with its own line breaks: no Markdown, no HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from './api.ts';
import type { ChatEntry, ChatPageData, Receipt } from './api.ts';
import { QuestionCard as AnswerCard } from './question-card.tsx';
import type { AnswerFn, Question } from './question-card.tsx';
import { aboveBar, toast } from './toast.tsx';
import { Button, Card, LinkButton, LoadState, PageHeader, cx, fmtDate, useUnsaved } from './ui.tsx';
import { useProject } from './App.tsx';
import { MoreLinks, useAttention } from './place-links.tsx';
import { PLACE_LINKS, needsRow } from './places.ts';
import { timeAgo, timeOf } from '../../shared/teamSummary.ts';
import { chatBadge } from '../../shared/chatView.ts';

export const CHAT_INTRO = 'Messages between you and Claude Code. Claude reads them the next time it checks in. To brainstorm with the built-in assistant, use Planning assistant.';
export const NOT_SENT = 'Not sent. Check your connection, then press Send again.';
const REFRESH_MS = 60_000;

/** Entries in time order. A waiting question stays on the first page whatever its age, so merged pages are sorted (stable). */
export const byTime = <T extends { at: string }>(list: T[]): T[] => [...list].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
/** Where the next "earlier" page starts: the oldest message that is not a waiting question, which can be older than the messages. */
export const oldestAt = (list: { type: string; at: string }[]): string | undefined => (list.find((e) => e.type !== 'card') ?? list[0])?.at;

export type ChatView = ({ state: 'chat' } & ChatPageData) | { state: 'off' };

/**
 * Reads the conversation. `upTo` is the time of the oldest message on screen: older pages are read again too,
 * so that a conversation the person has scrolled back through does not lose its earlier part on a reload.
 * "Switched off" is an ordinary answer with its own screen; every other failure stays a failure.
 */
export async function loadChat(get: (before?: string) => Promise<ChatPageData>, upTo?: string): Promise<ChatView> {
  try {
    const first = await get();
    let entries = first.entries; let more = first.has_more;
    while (upTo && more && entries.length && oldestAt(entries)! > upTo) {
      const page = await get(oldestAt(entries));
      if (!page.entries.length) break;
      entries = byTime([...page.entries, ...entries]); more = page.has_more;
    }
    return { state: 'chat', ...first, entries, has_more: more };
  } catch (e) {
    if (e instanceof ApiError && e.body?.code === 'off') return { state: 'off' };
    throw e;
  }
}

// The number in the menu (questions waiting plus new messages) is shared/chatView.ts, so the menu does not need this page's script.
export { chatBadge };

/** The one line Needs you and the Dashboard show in place of the questions that moved to Chat. */
export function ChatWaitingLine({ pid, count }: { pid: string; count: number }) {
  if (count <= 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 rounded-lg bg-accent-soft px-3 py-1 text-sm">
      <span>{count === 1 ? '1 question is waiting in Chat' : `${count} questions are waiting in Chat`}</span>
      <Link className="tap-link font-medium text-accent" to={`/p/${pid}/chat`}>Open Chat</Link>
    </div>
  );
}

/** Text from Claude or from you, with its own line breaks. */
function Said({ text, className }: { text: string; className?: string }) {
  return <div className={cx('whitespace-pre-wrap [overflow-wrap:anywhere]', className)}>{text}</div>;
}

function When({ at }: { at: string }) {
  return <time dateTime={at} className="text-xs text-muted">{fmtDate(at)}</time>;
}

// A tick, an eye, a clock and a ticked circle: each mark has its own shape and its own words, never only a colour.
const MARKS = {
  sent: { icon: <path d="M5 12l5 5L19 7" />, words: 'Sent', says: () => 'Sent. Claude Code has not read this message yet.' },
  read: { icon: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>, words: 'Read by Claude Code', says: (when: string) => `Claude Code has read this message. It last read this chat on ${when}.` },
  working: { icon: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>, words: 'Claude Code is working on it', says: (when: string) => `Claude Code is working on it, marked on ${when}.` },
  done: { icon: <><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>, words: 'Done', says: (when: string) => `Claude Code marked this as done on ${when}.` },
};

/** "14:02" for today, with the date for any other day. */
function shortTime(at: string, now: number): string {
  const d = new Date(at);
  return d.toDateString() === new Date(now).toDateString() ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : fmtDate(at);
}

/** The small line under one of your messages or answers. A mark that is missing or cannot be understood shows nothing. */
export function ReceiptLine({ entry, now = Date.now() }: { entry: Receipt; now?: number }) {
  const { mark, mark_at, mark_note } = entry;
  if (!mark || !Object.hasOwn(MARKS, mark) || typeof mark_at !== 'string' || Number.isNaN(timeOf(mark_at))) return null;
  const { icon, words, says } = MARKS[mark];
  const when = fmtDate(mark_at);
  return (
    <div className="mt-1 min-w-0 max-w-full text-xs text-muted [overflow-wrap:anywhere]">
      <div role="img" aria-label={says(when)} title={when} className="inline-flex max-w-full items-start gap-1">
        <svg className="mt-0.5 h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icon}</svg>
        <span className="min-w-0">{mark === 'sent' ? words : `${words} · ${shortTime(mark_at, now)}`}</span>
      </div>
      {mark === 'done' && typeof mark_note === 'string' && mark_note && <div className="whitespace-pre-wrap">Claude Code says: {mark_note}</div>}
    </div>
  );
}

/** The line at the top of the page: when Claude Code last read this chat. A time that cannot be understood shows nothing. */
export function LastRead({ at, now = Date.now() }: { at: string | null | undefined; now?: number }) {
  // The time is the planner's own, so one that looks like the future only means this device's clock is behind.
  const ago = typeof at === 'string' ? timeAgo(at, Math.max(now, timeOf(at))) : '';
  if (at !== null && !ago) return null;
  return (
    <p className="mb-4 text-sm text-muted">
      {at === null ? 'Claude Code has not read this chat since you turned on read marks' : <>Claude Code last read this chat <time dateTime={at} title={fmtDate(at)}>{ago}</time></>}
    </p>
  );
}

/** One question in Chat: the shared answer card, with its link to the full question. `onAnswer` says whether the answer was saved. */
export function QuestionCard({ entry, pid, busy = false, receipts = false, quick = false, onAsked, onAnswer, yours }: { yours?: ChatPageData['yours']; entry: Question; pid: string; busy?: boolean; receipts?: boolean; quick?: boolean; onAsked?: () => void; onAnswer: AnswerFn }) {
  const card = <AnswerCard card={entry} pid={pid} busy={busy} onAnswer={onAnswer} quick={quick} onAsked={onAsked} showOpenLink yours={{ question: yours?.questions.includes(entry.decision_id), suggestion: yours?.suggestions.includes(entry.decision_id) }} />;
  // An answer is yours, so it has a mark; a question still waiting does not.
  return entry.type === 'answered' ? <div>{card}{receipts && <ReceiptLine entry={entry} />}</div> : card;
}

/** A message: yours on the right, Claude Code's on the left, each marked with who wrote it. */
export function Bubble({ entry, receipts = false }: { entry: Extract<ChatEntry, { type: 'comment' }>; receipts?: boolean }) {
  const mine = entry.author === 'You';
  return (
    <div className={cx('flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div className={cx('min-w-0 max-w-[90%] rounded-2xl border px-4 py-2 sm:max-w-[75%]', mine ? 'border-accent/40 bg-accent-soft' : 'border-line bg-panel')}>
        <div className="text-xs font-semibold text-muted">{mine ? 'You' : 'Claude Code'}</div>
        {entry.decision_title && <div className="text-xs text-muted [overflow-wrap:anywhere]">About: {entry.decision_title}</div>}
        <Said text={entry.body} />
        <When at={entry.at} />
        {entry.edited_at && <span className="text-xs text-muted"> · edited {fmtDate(entry.edited_at)}. The earlier text is in the Change History.</span>}
      </div>
      {receipts && mine && <ReceiptLine entry={entry} />}
    </div>
  );
}

/** What the page says while Chat is off. */
export function ChatOff() {
  return (
    <Card>
      <p className="font-medium">Chat is turned off.</p>
      <p className="mt-1 text-muted">Turn it on in Settings, under Experimental. Then your AI team’s questions show up here, ready to answer with one tap.</p>
      <LinkButton variant="primary" className="mt-3 min-h-11" to="/settings">Open Settings</LinkButton>
    </Card>
  );
}

/**
 * Everything one project's conversation does: reading it (now, when the page shows again and every minute), marking it
 * seen, answering a question, sending a message and reading earlier ones. The Chat page and the Overview's chat both use it,
 * so a question is answered by the same code and under the same rules wherever it is answered.
 * `draft` keeps the unsent text outside, for a screen that shows one project at a time. `scrollBox` scrolls the list
 * itself to the newest message, not the whole page.
 */
export function useChat(pid: string, { draft, scrollBox = false }: { draft?: [string, (t: string) => void]; scrollBox?: boolean } = {}) {
  const [view, setView] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const own = useState('');
  const [text, setText] = draft ?? own;
  const [sending, setSending] = useState(false); const [notSent, setNotSent] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const oldest = useRef<string | undefined>(undefined);
  const latest = useRef(0);
  const opened = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const scroll = useRef(true);
  useUnsaved(!!text.trim());

  const load = useCallback(async () => {
    const n = ++latest.current;
    try {
      const v = await loadChat((before) => api.chat(pid, before), oldest.current);
      if (n !== latest.current) return; // a newer reading is on its way
      setView(v); setError(null);
      if (v.state === 'chat') {
        oldest.current = oldestAt(v.entries) ?? oldest.current;
        // Opening marks everything as seen; so does a message that arrives while it is open.
        if (!opened.current || v.unread > 0) { opened.current = true; api.chatSeen(pid).catch(() => {}); }
      }
    } catch (e) { if (n === latest.current) setError((e as Error).message); }
  }, [pid]);

  // On opening, when the page becomes visible again, and every minute while it is visible. There is no push.
  useEffect(() => {
    oldest.current = undefined; opened.current = false; scroll.current = true;
    load();
    const visible = () => document.visibilityState !== 'hidden';
    const onShow = () => { if (visible()) load(); };
    document.addEventListener('visibilitychange', onShow);
    const timer = setInterval(() => { if (visible()) load(); }, REFRESH_MS);
    return () => { document.removeEventListener('visibilitychange', onShow); clearInterval(timer); latest.current++; };
  }, [load]);

  const count = view?.state === 'chat' ? view.entries.length : 0;
  useEffect(() => {
    if (!scroll.current || !count) return;
    scroll.current = false;
    if (scrollBox && box.current) box.current.scrollTop = box.current.scrollHeight;
    else end.current?.scrollIntoView?.({ block: 'end' });
  }, [count, scrollBox]);

  async function answer(id: string, a: { choice?: string; text?: string }) {
    setWorking(id);
    try {
      await api.answerQuestion(id, a);
      toast(a.choice ? `Saved: you chose “${a.choice}”.` : 'Sent your answer.');
      scroll.current = true; await load();
      return true;
    } catch (e) {
      toast(`Your answer was not saved. ${(e as Error).message} Check your connection, then try again.`, { tone: 'bad' });
      return false;
    } finally { setWorking(null); }
  }

  async function send() {
    const t = text.trim(); if (!t || sending) return;
    setSending(true); setNotSent(null);
    try {
      await api.addComment(pid, t);
      setText(''); toast('Sent');
      scroll.current = true; await load();
    } catch (e) {
      // A refusal (4xx) has its own reason. Anything else means the planner was not reached or did not answer properly.
      const why = e instanceof ApiError && e.status >= 400 && e.status < 500 ? `Not sent. ${e.message}` : NOT_SENT;
      setNotSent(why); toast(why, { tone: 'bad' });
    }
    finally { setSending(false); }
  }

  async function showEarlier() {
    if (view?.state !== 'chat' || !view.entries.length) return;
    setOlder(true);
    try {
      const page = await api.chat(pid, oldestAt(view.entries));
      oldest.current = oldestAt(page.entries) ?? oldest.current;
      setView((v) => (v?.state === 'chat' ? { ...v, entries: byTime([...page.entries, ...v.entries]), has_more: page.has_more } : v));
    } catch (e) { toast(`Earlier messages could not be read. ${(e as Error).message} Try again in a moment.`, { tone: 'bad' }); }
    finally { setOlder(false); }
  }

  // The request you sent is a new message at the bottom, so go there.
  const asked = () => { scroll.current = true; load(); };
  return { pid, view, error, load, working, text, setText, sending, notSent, setNotSent, older, end, box, answer, send, showEarlier, asked };
}
export type ChatState = ReturnType<typeof useChat>;

/** The messages and questions of a conversation that has been read, with the line that says when it could not be read again. */
export function ChatLog({ c, view, quick = false, className }: { c: ChatState; view: Extract<ChatView, { state: 'chat' }>; quick?: boolean; className?: string }) {
  const { pid, working, asked, answer } = c;
  return (
    <>
      {c.error && <div role="alert" className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">The latest messages could not be read. {c.error} They load again in a minute, or <button type="button" className="underline" onClick={c.load}>try again now</button>.</div>}
      <div ref={c.box} className={cx(className, 'space-y-3')} aria-live="polite">
        {view.has_more && <div className="text-center"><Button className="min-h-11" disabled={c.older} onClick={c.showEarlier}>Show earlier messages</Button></div>}
        {view.entries.length === 0 && <Card><p className="text-muted">Nothing here yet. When Claude Code has a question, it shows up here. You can also write to it below.</p></Card>}
        {view.entries.map((e, i) => e.type === 'comment'
          ? <Bubble key={`${e.at}-${i}`} entry={e} receipts={view.receipts} />
          : <QuestionCard key={`${e.decision_id}-${e.type}-${e.at}`} entry={e} pid={pid} busy={working === e.decision_id} receipts={view.receipts} quick={quick} onAsked={asked} onAnswer={answer} yours={view.yours} />)}
        <div ref={c.end} />
      </div>
    </>
  );
}

/**
 * The box to write to Claude Code. On the Chat page (`page`) it stays at the bottom of the screen above the places bar;
 * `id` is the box's own, as the Overview can hold the box of any one project.
 */
export function ChatComposer({ c, id = 'chat-message', page = false }: { c: ChatState; id?: string; page?: boolean }) {
  const submit = (e: { preventDefault: () => void }) => { e.preventDefault(); c.send(); };
  const fields = (
    <>
      <label className="mb-1 block text-sm font-medium" htmlFor={id}>Message to Claude Code</label>
      <textarea id={id} className="min-h-20 w-full" value={c.text} onChange={(e) => { c.setText(e.target.value); c.setNotSent(null); }} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" className="min-h-11" disabled={c.sending || !c.text.trim()}>{c.sending ? 'Sending…' : 'Send'}</Button>
        {c.notSent && <span role="alert" className="min-w-0 text-sm text-bad [overflow-wrap:anywhere]">{c.notSent}</span>}
      </div>
    </>
  );
  return page
    ? <form className="sticky bottom-0 !bottom-[var(--places-bar,0px)] mt-4 border-t border-line bg-bg pb-2 pt-3" ref={aboveBar} onSubmit={submit}>{fields}</form>
    : <form className="mt-3 border-t border-line pt-3" onSubmit={submit}>{fields}</form>;
}

export function ChatPage() {
  const { project, expState } = useProject();
  const attn = useAttention();
  const pid = project.id;
  const c = useChat(pid);
  const { view, error, load } = c;
  const quick = typeof expState === 'object' && expState.chat === true && expState.quick_answers === true;

  // With Four places on, the way to Needs you is always here, whether or not the conversation or the numbers could be read.
  const needsLink = typeof expState === 'object' && expState.four_places === true && <div className="mb-4"><MoreLinks pid={pid} links={PLACE_LINKS.chat} badges={{ needs: needsRow(attn).badge }} /></div>;
  if (!view) return <><PageHeader title="Chat" help={CHAT_INTRO} />{needsLink}<LoadState error={error} onRetry={load} /></>;
  if (view.state === 'off') return <><PageHeader title="Chat" />{needsLink}<ChatOff /></>;
  return (
    // At least as tall as the room under the top bar, so the message box is at the bottom of a phone screen even in
    // an empty chat. The messages above the box (toast.tsx) are placed by its height and rely on that.
    <div className="flex min-h-[calc(100dvh-5rem-var(--places-bar,0px))] flex-col md:min-h-[calc(100dvh-8rem)] print:min-h-0">
      <PageHeader title="Chat" help={CHAT_INTRO} />
      {needsLink}
      {view.receipts && <LastRead at={view.read_at} />}
      <ChatLog c={c} view={view} quick={quick} className="grow" />
      <ChatComposer c={c} page />
    </div>
  );
}
