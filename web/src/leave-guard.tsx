import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useBlocker } from 'react-router-dom';
import { blocksPage, unsaved, warnBeforeUnload } from './unsaved.ts';
import { keepWhenLeft, pageSaves, qaSaves, restoreQa } from './page-saves.ts';
import type { Question } from './unsaved.ts';
import { Confirm } from './ui.tsx';
import { takeBack } from './layers.ts';

function LeaveQuestion({ question }: { question: Question }) {
  const { title, body, stay, leave } = question.words;
  // Above everything else when it opens, so that a dialog already open (Quick add, a picture) cannot cover the question. Once
  // it is open, layers.ts keeps this level in step with the dialogs opened after it, such as search, so Tab follows the eye.
  const level = useRef<HTMLDivElement>(null);
  return <div ref={level} className="relative z-[70]"><Confirm danger focusCancel raise={level} title={title} body={<p>{body}</p>} cancelLabel={stay} confirmLabel={leave}
    onConfirm={question.leave} onCancel={question.stay} /></div>;
}

/**
 * Rendered once. Holds back a move to another page or a closing tab while something is unsaved, and shows every question about
 * unsaved text. With search, a side panel or a question open, the Back button closes that instead of changing the page.
 */
export function LeaveGuard({ onAsk }: { onAsk?: () => void }) {
  const blocker = useBlocker(blocksPage);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    // A held Back press is dropped, not kept waiting, so the history is as it was before. Closing asks about unsaved text
    // itself, as the Close button does. With no earlier page in Kaiju, the browser leaves the app and nothing is held.
    const close = takeBack();
    if (close) { blocker.reset(); close(); return; }
    onAsk?.();
    unsaved.ask(() => { unsaved.closeEdited(); blocker.proceed(); }, blocker.reset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker]);
  useEffect(() => warnBeforeUnload(window), []);
  // Design pages and QA checklists save by themselves; closing the tab before that has worked asks too.
  useEffect(() => warnBeforeUnload(window, pageSaves), []);
  useEffect(() => warnBeforeUnload(window, qaSaves), []);
  // A phone or installed app can close without asking, and a save sent as it closes may never arrive: every QA change
  // not yet answered is held on this device until it is, and sent the next time Kaiju opens if it never arrived.
  useEffect(() => keepWhenLeft(window, document), []);
  useEffect(() => restoreQa(), []);
  // A question left open when the app goes away (a login that ran out) must not come back later.
  useEffect(() => () => unsaved.pending()?.stay(), []);
  const question = useSyncExternalStore(unsaved.subscribe, unsaved.pending);
  return question && <LeaveQuestion question={question} />;
}
