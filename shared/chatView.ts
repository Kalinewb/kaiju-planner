// Chat is a view over decisions and comments. These are the rules both the server and the page use,
// so a question is "waiting" by one rule only.

/** What these rules read of a record. */
export interface ChatRecord { kind: string; status: string; data: Record<string, string> }

const MAX_BUTTONS = 8;
const MAX_OPTION_LENGTH = 120;

/**
 * A decision that waits for the owner's answer: Proposed, or Not decided with nothing chosen yet.
 * This is the one rule behind Needs you, the Dashboard and Chat.
 */
export function questionWaiting(e: ChatRecord): boolean {
  return e.kind === 'decision' && (e.status === 'Proposed' || (e.status === 'Not decided' && !(e.data.chosen ?? '').trim()));
}

/** 'suggested' when Claude has already filled in an answer (Agree comes first), otherwise 'waiting'. */
export function cardState(e: ChatRecord): 'suggested' | 'waiting' {
  return e.status === 'Proposed' && !!(e.data.chosen ?? '').trim() ? 'suggested' : 'waiting';
}

/**
 * The options of a decision, one per line. A leading '-', '*', '•', '1.' or '1)' is removed;
 * blank and repeated lines are dropped. `buttons` is false when there are too many options or one is too long.
 */
export function parseOptions(text: string | undefined | null): { options: string[]; buttons: boolean } {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const option = line.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim();
    if (!option || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
  }
  return { options, buttons: options.length <= MAX_BUTTONS && options.every((o) => o.length <= MAX_OPTION_LENGTH) };
}
