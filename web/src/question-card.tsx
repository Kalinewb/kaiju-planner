// The answer card of a question from the AI team. Chat and the decision page show this one component, so a question
// has the same buttons, the same "Agree" and the same wording wherever you answer it.
import { useState } from 'react';
import { api } from './api.ts';
import type { ChatEntry, Yours } from './api.ts';
import { announceAttentionChanged } from './attention-events.ts';
import { CrashCatcher } from './error-screen.tsx';
import { openUrl } from './item-url.ts';
import { lazyPage } from './lazy-page.tsx';
import { toast } from './toast.tsx';
import { Button, Card, LinkButton, cx, fmtDate, useUnsaved } from './ui.tsx';

/** A question that waits (a card) or one that was answered. */
export type Question = Extract<ChatEntry, { type: 'card' | 'answered' }>;
export type Answer = { choice?: string; text?: string };
/** Says whether the answer was saved. */
export type AnswerFn = (id: string, answer: Answer) => Promise<boolean>;

/** Saves an answer and tells the owner, in plain words, when it did not work. The text they typed stays in the card. */
export const saveAnswer: AnswerFn = async (id, a) => {
  try {
    await api.answerQuestion(id, a);
    toast(a.choice ? `Saved: you chose “${a.choice}”.` : 'Sent your answer.');
    return true;
  } catch (e) {
    toast(`Your answer was not saved. ${(e as Error).message} Check your connection, then try again.`, { tone: 'bad' });
    return false;
  }
};

/** The submit step of the card: ask, and announce once when the answer was saved, never when it was not. */
export async function submitAnswer(answer: AnswerFn, announce: () => void, id: string, a: Answer): Promise<boolean> {
  const saved = await answer(id, a);
  if (saved) announce();
  return saved;
}

function When({ at }: { at: string }) {
  return <time dateTime={at} className="text-xs text-muted">{fmtDate(at)}</time>;
}

/** Text from Claude or from you, with its own line breaks. */
function Said({ text, className }: { text: string; className?: string }) {
  return <div className={cx('whitespace-pre-wrap [overflow-wrap:anywhere]', className)}>{text}</div>;
}

export const OPTION_BUTTON = 'min-h-11 w-full sm:w-auto';
/** The two ways out of the answer buttons ("write your answer", "open the full question") look pressable: a border and the link colour. */
const LINK_LOOK = 'text-accent';

const QuickAsks = lazyPage(() => import('./quick-asks.tsx'), 'QuickAsks', null);

/**
 * One question. `onAnswer` saves the answer and says whether it worked (it defaults to the planner's answer call);
 * `onAnswered` runs after a saved answer, with what was answered, for the page to read its data again. `showOpenLink` is false on the page
 * that is already the full question. `quick` adds the ready-made requests to Claude Code under a question that waits;
 * `onAsked` runs after one was sent. `yours` says what the owner wrote; null while that is not known, so that nobody
 * is named, and left out for Claude's.
 */
export function QuestionCard({ card, pid, busy = false, showOpenLink, onAnswer = saveAnswer, onAnswered, quick = false, onAsked, yours }: {
  card: Question; pid: string; busy?: boolean; showOpenLink: boolean; onAnswer?: AnswerFn; onAnswered?: (answer: Answer) => void;
  quick?: boolean; onAsked?: () => void; yours?: Partial<Yours> | null;
}) {
  const entry = card;
  const [writing, setWriting] = useState(false);
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  useUnsaved(!!text.trim());
  const answered = entry.type === 'answered';
  const suggested = entry.type !== 'answered' && entry.state === 'suggested' ? entry.chosen : '';
  const choosing = !answered || changing;
  // Too many or too long options cannot be buttons: then only the box is offered.
  const box = writing || (choosing && !entry.buttons);
  const others = entry.options.filter((o) => o !== suggested);
  const waiting = busy || sending;

  async function submit(a: Answer): Promise<boolean> {
    setSending(true);
    try {
      const saved = await submitAnswer(onAnswer, announceAttentionChanged, entry.decision_id, a);
      if (saved) onAnswered?.(a);
      return saved;
    } finally { setSending(false); }
  }
  async function pick(choice: string) { if (await submit({ choice })) setChanging(false); }
  async function sendText() {
    const t = text.trim(); if (!t) return;
    if (await submit({ text: t })) { setText(''); setWriting(false); setChanging(false); }
  }

  return (
    <Card className="min-w-0">
      <div className="mb-1 text-xs font-medium text-muted">{yours === null ? 'Question' : yours?.question ? 'Your question' : 'Question from Claude Code'}</div>
      <h2 className="break-words font-semibold">{entry.title}</h2>
      {entry.question && <Said text={entry.question} className="mt-1" />}
      {suggested && <div className="mt-2 [overflow-wrap:anywhere]">{yours === null ? 'Suggested' : yours?.suggestion ? 'Your suggestion' : 'Claude suggests'}: <strong>{suggested}</strong></div>}
      {entry.type === 'answered' && (
        <div className="mt-2">
          <div className="[overflow-wrap:anywhere]">You chose: <strong>{entry.chosen}</strong></div>
          <When at={entry.at} />
          {entry.note && <Said text={entry.note} className="mt-1 text-sm" />}
        </div>)}
      {choosing && entry.buttons && (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {suggested && <Button variant="primary" className={OPTION_BUTTON} disabled={waiting} onClick={() => pick(suggested)}>Agree</Button>}
          {others.map((o) => <Button key={o} className={cx(OPTION_BUTTON, 'text-left [overflow-wrap:anywhere]', entry.type === 'answered' && o === entry.chosen && 'border-accent')} disabled={waiting} onClick={() => pick(o)}>{o}</Button>)}
          {!box && <Button className={cx(OPTION_BUTTON, LINK_LOOK)} disabled={waiting} onClick={() => setWriting(true)}>{entry.options.length ? 'Or write your answer…' : 'Write your answer…'}</Button>}
        </div>)}
      {choosing && box && (
        <div className="mt-3">
          <label className="mb-1 block text-sm font-medium" htmlFor={`write-${entry.decision_id}`}>{entry.buttons ? 'Your answer' : 'Write your answer'}</label>
          <textarea id={`write-${entry.decision_id}`} className="min-h-24 w-full" value={text} onChange={(e) => setText(e.target.value)} disabled={waiting} />
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Button variant="primary" className={OPTION_BUTTON} disabled={waiting || !text.trim()} onClick={sendText}>Send my answer</Button>
            {writing && <Button variant="ghost" className={OPTION_BUTTON} onClick={() => { setWriting(false); setText(''); }}>Cancel</Button>}
          </div>
        </div>)}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {entry.type === 'answered' && entry.latest && !changing && <Button className="min-h-11" disabled={waiting} onClick={() => setChanging(true)}>Change my answer</Button>}
        {answered && changing && <Button variant="ghost" className="min-h-11" onClick={() => { setChanging(false); setWriting(false); setText(''); }}>Keep my answer</Button>}
        {showOpenLink && <LinkButton className={cx('min-h-11', LINK_LOOK)} to={openUrl({ id: entry.decision_id, kind: 'decision', project_id: pid, data: {} })}>Open the full question</LinkButton>}
      </div>
      {!answered && <div className="mt-1"><When at={entry.at} /></div>}
      {/* An extra: if its code cannot be fetched, show nothing rather than the crash screen. */}
      {quick && !answered && <CrashCatcher visit="" fallback={null}><QuickAsks card={entry} disabled={waiting} onSent={onAsked} /></CrashCatcher>}
    </Card>
  );
}
