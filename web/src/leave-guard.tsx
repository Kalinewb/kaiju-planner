import { useEffect, useState, useSyncExternalStore } from 'react';
import { useBlocker } from 'react-router-dom';
import { blocksPage, unsaved, warnBeforeUnload } from './unsaved.ts';
import { pageSaves } from './page-saves.ts';
import type { Question } from './unsaved.ts';
import { Confirm } from './ui.tsx';

function LeaveQuestion({ question }: { question: Question }) {
  // Read before the question takes the keyboard, so that "Keep editing" can give it back.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  const { title, body, stay, leave } = question.words;
  return <Confirm danger focusCancel title={title} body={<p>{body}</p>} cancelLabel={stay} confirmLabel={leave}
    onConfirm={question.leave} onCancel={() => { question.stay(); before?.focus(); }} />;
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
  // Design pages save by themselves; closing the tab before that has worked asks too.
  useEffect(() => warnBeforeUnload(window, pageSaves), []);
  // A question left open when the app goes away (a login that ran out) must not come back later.
  useEffect(() => () => unsaved.pending()?.stay(), []);
  const question = useSyncExternalStore(unsaved.subscribe, unsaved.pending);
  return question && <LeaveQuestion question={question} />;
}
