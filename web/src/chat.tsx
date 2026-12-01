// The Chat page (an experimental setting): the questions your AI team asked, as cards you answer with one tap,
// and the messages between you and Claude Code. It is a view over decisions and comments (server/chat.ts).
// Everything Claude wrote is shown as plain text with its own line breaks: no Markdown, no HTML.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from './api.ts';
import type { ChatEntry, ChatPageData } from './api.ts';
import { openUrl } from './item-url.ts';
import { toast } from './toast.tsx';
import { Button, Card, LinkButton, LoadState, PageHeader, cx, fmtDate, useUnsaved } from './ui.tsx';
import { useProject } from './App.tsx';

export const CHAT_INTRO = 'Messages between you and Claude Code. Claude reads them the next time it checks in. To brainstorm with the built-in assistant, use Planning Assistant.';
export const NOT_SENT = 'Not sent. Check your connection, then press Send again.';
const REFRESH_MS = 60_000;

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
    while (upTo && more && entries.length && entries[0].at > upTo) {
      const page = await get(entries[0].at);
      if (!page.entries.length) break;
      entries = [...page.entries, ...entries]; more = page.has_more;
    }
    return { state: 'chat', ...first, entries, has_more: more };
  } catch (e) {
    if (e instanceof ApiError && e.body?.code === 'off') return { state: 'off' };
    throw e;
  }
}

/** The number in the menu: questions waiting plus new messages. Nothing when it is 0 or did not load. */
export function chatBadge(c: Pick<ChatPageData, 'waiting' | 'unread'> | null | undefined): number | undefined {
  const n = c ? c.waiting + c.unread : 0;
  return n > 0 ? n : undefined;
}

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

const OPTION_BUTTON = 'min-h-11 w-full sm:w-auto';

type Question = Extract<ChatEntry, { type: 'card' | 'answered' }>;

/** One question. `onAnswer` says whether the answer was saved. */
export function QuestionCard({ entry, pid, busy = false, onAnswer }: { entry: Question; pid: string; busy?: boolean; onAnswer: (id: string, answer: { choice?: string; text?: string }) => Promise<boolean> }) {
  const [writing, setWriting] = useState(false);
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  useUnsaved(!!text.trim());
  const answered = entry.type === 'answered';
  const suggested = entry.type === 'card' && entry.state === 'suggested' ? entry.chosen : '';
  const choosing = !answered || changing;
  // Too many or too long options cannot be buttons: then only the box is offered.
  const box = writing || (choosing && !entry.buttons);
  const others = entry.options.filter((o) => o !== suggested);

  async function pick(choice: string) { if (await onAnswer(entry.decision_id, { choice })) setChanging(false); }
  async function sendText() {
    const t = text.trim(); if (!t) return;
    if (await onAnswer(entry.decision_id, { text: t })) { setText(''); setWriting(false); setChanging(false); }
  }

  return (
    <Card className="min-w-0">
      <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">Question from Claude Code</div>
      <h2 className="break-words font-semibold">{entry.title}</h2>
      {entry.question && <Said text={entry.question} className="mt-1" />}
      {suggested && <div className="mt-2 [overflow-wrap:anywhere]">Claude suggests: <strong>{suggested}</strong></div>}
      {answered && (
        <div className="mt-2">
          <div className="[overflow-wrap:anywhere]">You chose: <strong>{entry.chosen}</strong></div>
          <When at={entry.at} />
          {entry.note && <Said text={entry.note} className="mt-1 text-sm" />}
        </div>)}
      {choosing && entry.buttons && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {suggested && <Button variant="primary" className={OPTION_BUTTON} disabled={busy} onClick={() => pick(suggested)}>Agree</Button>}
          {others.map((o) => <Button key={o} className={cx(OPTION_BUTTON, 'text-left [overflow-wrap:anywhere]', answered && o === entry.chosen && 'border-accent')} disabled={busy} onClick={() => pick(o)}>{o}</Button>)}
          {!box && <Button variant="ghost" className={OPTION_BUTTON} disabled={busy} onClick={() => setWriting(true)}>Or write your answer…</Button>}
        </div>)}
      {choosing && box && (
        <div className="mt-3">
          <label className="mb-1 block text-sm font-medium" htmlFor={`write-${entry.decision_id}`}>{entry.buttons ? 'Your answer' : 'Write your answer'}</label>
          <textarea id={`write-${entry.decision_id}`} className="min-h-24 w-full" value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Button variant="primary" className={OPTION_BUTTON} disabled={busy || !text.trim()} onClick={sendText}>Send my answer</Button>
            {writing && <Button variant="ghost" className={OPTION_BUTTON} onClick={() => { setWriting(false); setText(''); }}>Cancel</Button>}
          </div>
        </div>)}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {answered && entry.latest && !changing && <Button className="min-h-11" disabled={busy} onClick={() => setChanging(true)}>Change my answer</Button>}
        {answered && changing && <Button variant="ghost" className="min-h-11" onClick={() => { setChanging(false); setWriting(false); setText(''); }}>Keep my answer</Button>}
        <LinkButton variant="ghost" className="min-h-11" to={openUrl({ id: entry.decision_id, kind: 'decision', project_id: pid, data: {} })}>Open the full question</LinkButton>
      </div>
      {!answered && <div className="mt-1"><When at={entry.at} /></div>}
    </Card>
  );
}

/** A message: yours on the right, Claude Code's on the left, each marked with who wrote it. */
export function Bubble({ entry }: { entry: Extract<ChatEntry, { type: 'comment' }> }) {
  const mine = entry.author === 'You';
  return (
    <div className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
      <div className={cx('min-w-0 max-w-[90%] rounded-2xl border px-4 py-2 sm:max-w-[75%]', mine ? 'border-accent/40 bg-accent-soft' : 'border-line bg-panel')}>
        <div className="text-xs font-semibold text-muted">{mine ? 'You' : 'Claude Code'}</div>
        {entry.decision_title && <div className="text-xs text-muted [overflow-wrap:anywhere]">About: {entry.decision_title}</div>}
        <Said text={entry.body} />
        <When at={entry.at} />
      </div>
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

export function ChatPage() {
  const { project } = useProject();
  const pid = project.id;
  const [view, setView] = useState<ChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [text, setText] = useState(''); const [sending, setSending] = useState(false); const [notSent, setNotSent] = useState(false);
  const [older, setOlder] = useState(false);
  const oldest = useRef<string | undefined>(undefined);
  const latest = useRef(0);
  const opened = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const scroll = useRef(true);
  useUnsaved(!!text.trim());

  const load = useCallback(async () => {
    const n = ++latest.current;
    try {
      const v = await loadChat((before) => api.chat(pid, before), oldest.current);
      if (n !== latest.current) return; // a newer reading is on its way
      setView(v); setError(null);
      if (v.state === 'chat') {
        oldest.current = v.entries[0]?.at ?? oldest.current;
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
  useEffect(() => { if (scroll.current && count) { scroll.current = false; end.current?.scrollIntoView?.({ block: 'end' }); } }, [count]);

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
    setSending(true); setNotSent(false);
    try {
      await api.addComment(pid, t);
      setText(''); toast('Sent');
      scroll.current = true; await load();
    } catch { setNotSent(true); toast(NOT_SENT, { tone: 'bad' }); }
    finally { setSending(false); }
  }

  async function showEarlier() {
    if (view?.state !== 'chat' || !view.entries.length) return;
    setOlder(true);
    try {
      const page = await api.chat(pid, view.entries[0].at);
      oldest.current = page.entries[0]?.at ?? oldest.current;
      setView((v) => (v?.state === 'chat' ? { ...v, entries: [...page.entries, ...v.entries], has_more: page.has_more } : v));
    } catch (e) { toast(`Earlier messages could not be read. ${(e as Error).message} Try again in a moment.`, { tone: 'bad' }); }
    finally { setOlder(false); }
  }

  if (!view) return <><PageHeader title="Chat" help={CHAT_INTRO} /><LoadState error={error} onRetry={load} /></>;
  if (view.state === 'off') return <><PageHeader title="Chat" /><ChatOff /></>;
  return (
    <>
      <PageHeader title="Chat" help={CHAT_INTRO} />
      {error && <div role="alert" className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">The latest messages could not be read. {error} They load again in a minute, or <button type="button" className="underline" onClick={load}>try again now</button>.</div>}
      <div className="space-y-3" aria-live="polite">
        {view.has_more && <div className="text-center"><Button className="min-h-11" disabled={older} onClick={showEarlier}>Show earlier messages</Button></div>}
        {view.entries.length === 0 && <Card><p className="text-muted">Nothing here yet. When Claude Code has a question, it shows up here. You can also write to it below.</p></Card>}
        {view.entries.map((e, i) => e.type === 'comment'
          ? <Bubble key={`${e.at}-${i}`} entry={e} />
          : <QuestionCard key={`${e.decision_id}-${e.type}-${e.at}`} entry={e} pid={pid} busy={working === e.decision_id} onAnswer={answer} />)}
        <div ref={end} />
      </div>
      <form className="sticky bottom-0 mt-4 border-t border-line bg-bg pb-2 pt-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <label className="mb-1 block text-sm font-medium" htmlFor="chat-message">Message to Claude Code</label>
        <textarea id="chat-message" className="min-h-20 w-full" value={text} onChange={(e) => { setText(e.target.value); setNotSent(false); }} />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" className="min-h-11" disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send'}</Button>
          {notSent && <span role="alert" className="text-sm text-bad">{NOT_SENT}</span>}
        </div>
      </form>
    </>
  );
}
