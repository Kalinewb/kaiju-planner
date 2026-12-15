// The two sentences saved when a status changes: the comment with the reason, and the line in the Change History.
// They are written (Store.setStatus) and read back (shared/ideaReply.ts) here only, so the two can never drift apart.

/** The comment that keeps the reason of a status change. */
export const statusSentence = (from: string, to: string, reason: string) => `Status ${from || '(none)'} → ${to}. Reason: ${reason}`;

/** What such a comment says, or null when the text is not that sentence from its start to its end. The reason may have several lines. */
export function readStatusSentence(body: string): { from: string; to: string; reason: string } | null {
  const m = /^Status (.+?) → (.+?)\. Reason: ([\s\S]*\S[\s\S]*)$/.exec(body);
  return m && { from: m[1], to: m[2], reason: m[3].trim() };
}

/** The Change History line of a status change. */
export const statusHistoryLine = (label: string, title: string, from: string, to: string, reason = '') =>
  `${label} "${title}": ${from || '(none)'} → ${to}${reason ? ` (reason: ${reason})` : ''}`;

/** Whether such a History line says the record got this status. An arrow inside a title or a reason does not count. */
export const historyLineEndsIn = (line: string, status: string) =>
  line.endsWith(` → ${status}`) || /": [^"→]+ → (.+?) \(reason: /.exec(line)?.[1] === status;
