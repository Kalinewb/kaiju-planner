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

/** What the card of a waiting question shows. The Chat feed and the decision page both build it with `cardFor`. */
export interface ChatCard {
  type: 'card'; decision_id: string; title: string; question: string; options: string[]; buttons: boolean;
  state: 'waiting' | 'suggested'; chosen: string; at: string;
}
/** A decision as `cardFor` reads it. */
export interface CardRecord extends ChatRecord { id: string; title: string; created_at: string }

/** The answer card of a decision that waits for the owner, otherwise null. One builder, so Chat and the decision page never differ. */
export function cardFor(d: CardRecord): ChatCard | null {
  if (!questionWaiting(d)) return null;
  return { type: 'card', decision_id: d.id, title: d.title, question: d.data.question ?? '', ...parseOptions(d.data.options), state: cardState(d), chosen: d.data.chosen ?? '', at: d.created_at };
}

/** Where one of the owner's Chat messages stands, as Read and done marks show it. */
export type ChatMark = 'sent' | 'read' | 'working' | 'done';
/** A row of chat_marks: what Claude Code said about one message. */
export interface ChatMarkRow { state: string; note: string; at: string }
export interface ChatReceipt { mark: ChatMark; mark_at: string; mark_note: string }

/**
 * The mark of one owner message. A working or done mark from Claude Code wins (the latest one replaced any
 * earlier one); otherwise the message is 'read' when Claude Code read the chat at or after it was sent, else 'sent'.
 * `read_at` is when a token last read the latest page of the chat (null when it never did). A row with a state
 * these rules do not know is ignored, so a message never shows a wrong mark.
 */
export function receiptFor(entry: { at: string }, read_at: string | null | undefined, markRow?: ChatMarkRow | null): ChatReceipt {
  if (markRow && (markRow.state === 'working' || markRow.state === 'done'))
    return { mark: markRow.state, mark_at: markRow.at, mark_note: markRow.note ?? '' };
  if (read_at && entry.at <= read_at) return { mark: 'read', mark_at: read_at, mark_note: '' };
  return { mark: 'sent', mark_at: entry.at, mark_note: '' };
}

/** The number in the menu: questions waiting plus new messages. Nothing when it is 0 or did not load. */
export function chatBadge(c: { waiting: number; unread: number } | null | undefined): number | undefined {
  const n = c ? c.waiting + c.unread : 0;
  return n > 0 ? n : undefined;
}
