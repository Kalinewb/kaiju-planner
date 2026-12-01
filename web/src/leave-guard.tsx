import { useEffect, useSyncExternalStore } from 'react';
import { useBlocker } from 'react-router-dom';
import { blocksPage, unsaved, warnBeforeUnload } from './unsaved.ts';
import { pageSaves, qaSaves } from './page-saves.ts';
import type { Question } from './unsaved.ts';
import { Confirm } from './ui.tsx';

function LeaveQuestion({ question }: { question: Question }) {
  const { title, body, stay, leave } = question.words;
  // Above everything else, so that a dialog already open (Quick add, a picture) cannot cover the question.
  return <div className="relative z-[70]"><Confirm danger focusCancel title={title} body={<p>{body}</p>} cancelLabel={stay} confirmLabel={leave}
    onConfirm={question.leave} onCancel={question.stay} /></div>;
}

/** Rendered once. Holds back a move to another page or a closing tab while something is unsaved, and shows every question about unsaved text. */
export function LeaveGuard({ onAsk }: { onAsk?: () => void }) {
  const blocker = useBlocker(blocksPage);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    onAsk?.();
    unsaved.ask(() => { unsaved.closeEdited(); blocker.proceed(); }, blocker.reset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker]);
  useEffect(() => warnBeforeUnload(window), []);
  // Design pages and QA checklists save by themselves; closing the tab before that has worked asks too.
  useEffect(() => warnBeforeUnload(window, pageSaves), []);
  useEffect(() => warnBeforeUnload(window, qaSaves), []);
  // A question left open when the app goes away (a login that ran out) must not come back later.
  useEffect(() => () => unsaved.pending()?.stay(), []);
  const question = useSyncExternalStore(unsaved.subscribe, unsaved.pending);
  return question && <LeaveQuestion question={question} />;
}
