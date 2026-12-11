// Read first, for a decision: the side panel opens as a page to read. A question that waits for you opens with the
// same answer card as in Chat. Pure rules are in shared/readView.ts and shared/chatView.ts.
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cardFor, questionWaiting } from '../../shared/chatView.ts';
import { readSections } from '../../shared/readView.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { CommentRow, Yours } from './api.ts';
import { QuestionCard } from './question-card.tsx';
import type { Answer } from './question-card.tsx';
import { unsaved } from './unsaved.ts';
import { Button, Card, DeletedElsewhere, Drawer, StatusBadge, useAsync } from './ui.tsx';

/** 'form' is today's panel. The others are read pages: 'waiting' has the answer card, 'settled' links to Chat, 'plain' has no answer controls. */
export type DecisionMode = 'form' | 'waiting' | 'settled' | 'plain';

/** Which page a decision opens on. The answer card needs both switches: Read first and Chat. */
export function decisionMode(readFirst: boolean, chatOn: boolean, decision: Pick<Entity, 'kind' | 'status' | 'data'>): DecisionMode {
  if (!readFirst) return 'form';
  if (!chatOn) return 'plain';
  return questionWaiting(decision) ? 'waiting' : 'settled';
}

/** Whether the owner has answered, in Chat or on this page: the same "Chose: …" comment that Chat's answered card is made from. */
export function ownerAnswered(comments: Pick<CommentRow, 'author' | 'body'>[]): boolean {
  return comments.some((c) => c.author === 'You' && /^Chose:\s*/.test(c.body));
}

/** Plain text as written: line breaks kept, long words wrapped, nothing cut off. */
const TEXT = 'whitespace-pre-wrap break-words';
/** What the answer card already shows, so the page does not say it twice. A card with no buttons (too many or too long options) does not list the options, so the page keeps them. */
const onTheCard = (buttons: boolean) => ['The question', 'What was chosen', ...(buttons ? ['The options'] : [])];

/** A decision as text: the question, the options as a list, what was chosen and why. No buttons. */
export function DecisionReadView({ decision, onCard = false, cardButtons = true }: { decision: Entity; onCard?: boolean; cardButtons?: boolean }) {
  const view = readSections('decision', decision);
  const sections = view.sections.filter((s) => !(onCard && onTheCard(cardButtons).includes(s.title)));
  const empty = !sections.length && !view.details.length;
  return (
    <Card>
      {decision.status && <div className="mb-1"><StatusBadge status={decision.status} /></div>}
      {sections.map((s) => (
        <section key={s.title} className="mt-3 first:mt-0">
          <h3 className="mb-1 font-semibold">{s.title}</h3>
          {s.list ? <ul className="list-disc space-y-1 pl-5">{s.list.map((l, i) => <li key={i} className={TEXT}>{l}</li>)}</ul> : <p className={TEXT}>{s.text}</p>}
        </section>))}
      {empty && <p className="text-sm text-muted">{onCard ? 'Nothing more is written about this question yet.' : 'Nothing is written yet. Press Edit to add the question and the options.'}</p>}
      {view.details.length > 0 && (
        <div className="mt-3 space-y-3">{view.details.map((d) => <div key={d.key}><div className="text-sm font-medium">{d.label}</div><p className={TEXT}>{d.text}</p></div>)}</div>)}
    </Card>
  );
}

/** What the panel shows in place of the form. `onAnswered` runs after a saved answer, so the page can read the decision again. */
export function DecisionRead({ mode, decision, pid, owner, saved, quick, onAnswered, yours }: {
  yours?: Yours | null; mode: Exclude<DecisionMode, 'form'>; decision: Entity; pid: string; owner: boolean; saved?: string; quick?: boolean; onAnswered?: (a: Answer) => void;
}) {
  const card = mode === 'waiting' ? cardFor(decision) : null;
  return (
    <div className="space-y-3">
      {card && <QuestionCard card={card} pid={pid} showOpenLink={false} quick={quick} onAnswered={onAnswered} yours={yours} />}
      {saved && <p role="status" className="rounded-lg bg-accent-soft px-3 py-2">You chose: <strong className="[overflow-wrap:anywhere]">{saved}</strong></p>}
      <DecisionReadView decision={decision} onCard={!!card} cardButtons={card?.buttons ?? true} />
      {mode === 'settled' && owner && <Link className="tap-link block text-accent underline" to={`/p/${pid}/chat`}>Change my answer in Chat</Link>}
    </div>
  );
}

/** Edit replaces the answer card with the form, so what was typed in the card is asked about first, as Done and Close do. */
export function startEditing(open: () => void) { unsaved.leave({ by: 'leaving edit mode' }, open); }

/** The side panel of a decision when Read first is on. `editor` is today's form; Edit opens it and Done comes back. */
export function DecisionPanel({ decision, mode, pid, editor, deleted, quick, onClose, onAnswered }: {
  decision: Entity; mode: Exclude<DecisionMode, 'form'>; pid: string; editor: ReactNode; deleted?: boolean; quick?: boolean; onClose: () => void; onAnswered: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState('');
  // Only a settled decision can have an answer worth changing, so only then is it asked for.
  const comments = useAsync(() => (mode === 'settled' ? api.comments(decision.id) : Promise.resolve([])), [decision.id, decision.updated_at, mode]);
  // Only the answer card names who wrote the question.
  const record = useAsync(() => (mode === 'waiting' ? api.get(decision.id) : Promise.resolve(null)), [decision.id, decision.updated_at, mode]);
  // Done asks first when the form holds something not saved.
  const done = () => unsaved.leave({ by: 'leaving edit mode' }, () => setEditing(false));
  return (
    <Drawer key={decision.id} title={decision.title || 'Decision'} onClose={onClose}
      actions={editing ? <Button variant="primary" onClick={done}>Done</Button> : <Button variant="primary" onClick={() => startEditing(() => setEditing(true))}>Edit</Button>}>
      {deleted && <DeletedElsewhere what="decision" />}
      {editing ? editor : (
        <DecisionRead mode={mode} decision={decision} pid={pid} owner={ownerAnswered(comments.data ?? [])} saved={saved} quick={quick} yours={record.data ? record.data.yours : null}
          onAnswered={(a) => { if (a.choice) setSaved(a.choice); onAnswered(); }} />)}
    </Drawer>
  );
}
