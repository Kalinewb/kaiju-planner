// "Answers to your ideas" (experimental): what the AI team said about an idea you wrote, as a line in a list, as a card on the
// idea's page, and the button that copies the request to Claude Code. Fetched only while the switch is on (idea-replies.tsx).
import { useId } from 'react';
import { Link } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { api, newerRecord } from './api.ts';
import type { IdeaRow } from './api.ts';
import type { IdeaAsk } from './idea-replies.tsx';
import { TOKEN_LEVELS } from './connect-claude.tsx';
import { CopyButton } from './copy-button.tsx';
import { couldNot } from './could-not.ts';
import { openUrl } from './item-url.ts';
import { toast } from './toast.tsx';
import { Button, Card, fmtDate } from './ui.tsx';

/** What the "Copy a request for Claude Code" button copies. */
export const IDEA_REQUEST = 'Please look at my new ideas in Kaiju. For each one, take it on, set it aside and say why, or ask me one question.';
export const NOT_SENT = 'Your idea is back in the list, but your words were not sent. Press Send again.';
/** The idea was approved or got another status while words were in the box. */
export const CHANGED = 'Your idea changed after you wrote this, and your words are not sent yet. Press Send my words to add them to it as a comment.';
const level = (scope: string) => TOKEN_LEVELS.find((l) => l.scope === scope)?.label ?? scope;

/** The words before the reason, or the whole line for the two states without one. */
function lead(row: IdeaRow, rejected: boolean): string {
  switch (row.state) {
    case 'waiting': return 'Waiting for your AI team.';
    case 'taken': return 'Taken on:';
    case 'aside': return rejected ? 'Set aside:' : 'Set aside for now:';
    case 'question': return 'Has a question for you';
  }
}
const hasReason = (row: IdeaRow) => row.state === 'taken' || row.state === 'aside';
const questionUrl = (row: IdeaRow) => openUrl({ id: row.decision_id ?? '', kind: 'decision', project_id: row.project_id, data: {} });

/**
 * The one line under an idea in a list: at most two lines of a reason, the whole text is on the idea's page. `linked` makes
 * "Has a question for you" a link to the question; leave it off inside a row that is a link already.
 */
export function IdeaLine({ row, rejected = false, linked = false }: { row: IdeaRow; rejected?: boolean; linked?: boolean }) {
  const words = hasReason(row) ? `${lead(row, rejected)} ${row.reason}` : lead(row, rejected);
  if (row.state === 'question' && linked && row.decision_id) return <Link className="tap-link text-sm text-accent underline" to={questionUrl(row)}>{words}</Link>;
  return <p className={row.state === 'waiting' ? 'line-clamp-2 text-sm text-muted wrap-anywhere' : 'line-clamp-2 text-sm wrap-anywhere'}>{words}</p>;
}

/**
 * "What your AI team said", above the idea's text: the whole reason with its date. A set-aside idea you never approved can be
 * put back in the team's list, with words if you like. The status comes first and the words after it; if only the words fail,
 * they stay in the box and pressing again sends only them. What is typed lives in `ask`, kept by the page: this card is drawn
 * anew when the view changes. The box stays until the words are sent or dropped, even if the idea is approved, gets another
 * status or cannot be read again meanwhile.
 */
export function IdeaCard({ entity, row, ask, onChanged }: { entity: Entity; row: IdeaRow | undefined; ask: IdeaAsk; onChanged: () => void }) {
  const box = useId();
  const { text, back, refused, failed, busy, once, patch, clear } = ask;
  const rejected = entity.status === 'Rejected';
  const setAside = !entity.approved && (rejected || entity.status === 'On hold');
  // Once put back from here, ask again only if the team has set it aside once more since.
  const canAsk = setAside && (back ? entity.updated_at !== back : row?.state === 'aside' || text !== null);
  const inList = !!back && !canAsk && !entity.approved && (setAside || entity.status === 'Idea');
  const open = canAsk || text !== null;
  if (!row && !open) return null;
  const words = (text ?? '').trim();
  const note = canAsk ? refused : failed ? (inList ? NOT_SENT : failed) : words && !inList ? CHANGED : '';
  const send = () => once(async () => {
    patch({ refused: '', failed: '' });
    if (canAsk) {
      try { await api.setStatus(entity.id, 'Idea', false, entity.updated_at); }
      catch (x) { if (newerRecord(x)) onChanged(); patch({ refused: (x as Error).message }); return; }
      patch({ back: entity.updated_at });
    }
    if (words) {
      try { await api.addComment(entity.id, words); }
      catch (x) { patch({ failed: couldNot('Your words were not sent.', x) }); return; }
    }
    clear();
    if (canAsk || inList) toast(words ? 'Your idea is back in the list, with your words. Your AI team will look at it again.' : 'Your idea is back in the list. Your AI team will look at it again.');
    else toast('Your words were added to this idea as a comment.');
  });
  return (
    <Card className="min-w-0">
      <h2 className="mb-1 font-semibold">{row ? 'What your AI team said' : 'Your words for your AI team'}</h2>
      {row && (
        <div className="break-words">
          {row.state === 'question'
            ? <>
              {row.decision_id ? <Link className="tap-link font-semibold text-accent underline" to={questionUrl(row)}>{lead(row, rejected)}</Link> : <p className="font-semibold">{lead(row, rejected)}</p>}
              {row.reason && <p className="whitespace-pre-wrap wrap-anywhere">{row.reason}</p>}
            </>
            : <p className={row.state === 'waiting' ? 'text-muted' : undefined}><strong>{lead(row, rejected)}</strong>{row.reason && <> <span className="whitespace-pre-wrap wrap-anywhere">{row.reason}</span></>}</p>}
          {row.state === 'taken' && !entity.approved && <p className="mt-2 text-sm text-warn">It still needs your approval before anything is built.</p>}
          <time dateTime={row.at} className="mt-1 block text-xs text-muted">{row.state === 'waiting' ? 'Waiting since ' : ''}{fmtDate(row.at)}</time>
        </div>)}
      {open && (
        <div className="mt-3">
          <label htmlFor={box} className="mb-1 block text-sm font-medium">Anything to add?</label>
          {/* Emptied, it counts as untouched only where the box is shown anyway, so it never goes away while someone types in it. */}
          <textarea id={box} className="min-h-24 w-full" value={text ?? ''} disabled={busy} onChange={(e) => patch({ text: e.target.value || (canAsk && row?.state === 'aside' ? null : '') })} />
          {note && <div role="alert" className="mt-2 break-words text-bad">{note}</div>}
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Button variant="primary" className="min-h-11 w-full sm:w-auto" disabled={busy || (!canAsk && !words)} onClick={send}>{canAsk ? 'Ask them to look again' : back || failed ? 'Send again' : 'Send my words'}</Button>
            {!canAsk && <Button variant="ghost" className="min-h-11 w-full sm:w-auto" disabled={busy} onClick={clear}>Do not send my words</Button>}
          </div>
        </div>)}
    </Card>
  );
}

/** The button for the Features page while an idea waits, and what must be true for Claude Code to answer. */
export function IdeaCopy() {
  return (
    <div className="mb-3">
      <CopyButton className="min-h-11" load={() => IDEA_REQUEST}>Copy a request for Claude Code</CopyButton>
      <p className="mt-1 text-sm text-muted">Claude Code must be connected first, with the level “{level('manager')}”. With “{level('drafts')}” it can only ask you a question. <Link className="tap-link text-accent underline" to="/settings">Open Settings</Link></p>
    </div>
  );
}
