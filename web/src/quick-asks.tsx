// "Not sure? Ask Claude Code": ready-made requests under a waiting question. Loaded only when the setting is on.
// A request is not an answer: the question keeps waiting, so nothing here counts or reports it as answered.
import { useEffect, useRef, useState } from 'react';
import { quickAsksFor } from '../../shared/quickAsks.ts';
import { api } from './api.ts';
import { OPTION_BUTTON } from './question-card.tsx';
import type { Question } from './question-card.tsx';
import { toast } from './toast.tsx';
import { Button } from './ui.tsx';

/** Sends a request as your message on the question, and says whether it was sent. */
export async function askClaude(id: string, text: string, deps: { send: (id: string, body: { text: string }) => Promise<unknown>; toast: typeof toast } = { send: api.answerQuestion, toast }): Promise<boolean> {
  try {
    await deps.send(id, { text });
    return true;
  } catch (e) {
    deps.toast(`Your request was not sent. ${(e as Error).message} Check your connection, then try again.`, { tone: 'bad' });
    return false;
  }
}

export function QuickAsks({ card, disabled, onSent }: { card: Question; disabled?: boolean; onSent?: () => void }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const done = useRef<HTMLParagraphElement>(null);
  // The tapped button is gone, so the keyboard continues from the line that replaced it.
  useEffect(() => { if (sent) done.current?.focus(); }, [sent]);
  const asks = quickAsksFor(card);
  if (!asks.length) return null;

  async function ask(text: string) {
    setSending(true);
    try {
      if (await askClaude(card.decision_id, text)) { setSent(true); onSent?.(); }
    } finally { setSending(false); }
  }

  return (
    <div className="mt-3 border-t border-line pt-3">
      <h3 className="text-sm text-muted">Not sure? Ask Claude Code</h3>
      {sent
        ? <p ref={done} tabIndex={-1} role="status" className="mt-2 text-sm">Sent. Claude Code answers here the next time it reads Chat.</p>
        : (
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {asks.map((a) => <Button key={a.label} className={OPTION_BUTTON} disabled={disabled || sending} onClick={() => ask(a.text)}>{a.label}</Button>)}
          </div>)}
    </div>
  );
}
