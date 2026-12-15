// Chat: one conversation per project, made from decisions and comments that already exist. Nothing is stored for it
// except when the owner last looked (settings key chat_seen:<project id>) and, with Read and done marks on, when a
// token last read the latest page (chat_read:<project id>) and what Claude Code said about a message (chat_marks).
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';
import type { Store } from './store.ts';
import { chatIsOn, chatReceiptsOn, EXPERIMENTAL_KEYS } from './experimental.ts';
import { getS, setS } from './settings.ts';
import type { ChatCard, ChatMarkRow, ChatReceipt } from '../shared/chatView.ts';
import { cardFor, cardState, parseOptions, receiptFor } from '../shared/chatView.ts';

export const CHAT_PAGE = 50;
export const CHAT_OFF = 'Chat is turned off. Turn it on in Settings, Experimental.';
export const CHAT_OWNER_ONLY = "Only you can answer your AI team's questions, in the app.";
export const NOT_AN_OPTION = 'That is not one of the options. Pick one of the buttons, or write your answer.';
export const RECEIPTS_OFF = 'Read and done marks are turned off. Turn them on in Settings, Experimental.';
export const RECEIPTS_NEED_CHAT = 'Read and done marks are turned off because Chat is off. Turn Chat on in Settings, Experimental.';
export const MARK_OWNER_ONLY = 'Claude Code sets these marks; you do not need to.';
export const MARK_NOTE_MAX = 500;
export const MARK_HISTORY = 'Marked one of your Chat messages as being worked on or done';
/** How the comment of an answer picked in Chat begins. CHOSE reads it back. */
export const chosePrefix = 'Chose: ';
const CHOSE = /^Chose:\s*/;

type Card = ChatCard;
/** With Read and done marks on, the owner's messages and answers also carry their comment id and their mark. */
type Receipt = Partial<{ id: string } & ChatReceipt>;
type Answered = Receipt & { type: 'answered'; decision_id: string; title: string; question: string; options: string[]; buttons: boolean; state: 'answered'; chosen: string; note: string; latest: boolean; at: string };
/** `edited_at`: only on a message Claude Code corrected (experimental "Let assistants correct their own comments"). */
type Message = Receipt & { type: 'comment'; author: string; body: string; at: string; edited_at?: string; decision_id?: string; decision_title?: string };
export type ChatEntry = Card | Answered | Message;

const seenKey = (pid: string) => `chat_seen:${pid}`;
const readKey = (pid: string) => `chat_read:${pid}`;

/** The project with this id, or the plain 404 when it is not there. */
export function requireProject(store: Store, pid: string) {
  const p = store.get(pid);
  if (p.kind !== 'project') throw new HttpError(404, 'That project was not found. It may have been deleted. Check which project you chose.', { code: 'no_project' });
  return p;
}

/** Throws the plain 404 when Chat is off, and when the project is not there. */
function requireChat(store: Store, pid: string) {
  if (!chatIsOn(store.db)) throw new HttpError(404, CHAT_OFF, { code: 'off' });
  requireProject(store, pid);
}

/**
 * One page of the conversation. `agent`: an access token is reading. With Read and done marks on, a token reading
 * the latest page (no `before`) records that time as when Claude Code last read this chat; the owner's own reads
 * never do. Only then do the owner's messages carry their mark, and the feed `receipts: true` and `read_at`.
 * `who` (the app asks for it): also say which questions and filled-in answers are the owner's own writing.
 */
export function chatFeed(store: Store, pid: string, before?: string, opts: { agent?: boolean; who?: boolean } = {}) {
  requireChat(store, pid);
  if (before !== undefined && Number.isNaN(Date.parse(before)))
    throw new HttpError(400, 'That time is not valid. Reload the page to see the latest messages.');
  const receipts = chatReceiptsOn(store.db);
  if (receipts && opts.agent && before === undefined) setS(store.db, readKey(pid), new Date().toISOString());
  const read_at = receipts ? getS(store.db, readKey(pid)) ?? null : null;
  const marks = new Map<string, ChatMarkRow>();
  if (receipts)
    for (const m of store.db.prepare('SELECT comment_id, state, note, at FROM chat_marks WHERE project_id = ?').all(pid) as { comment_id: string; state: string; note: string; at: string }[])
      marks.set(m.comment_id, { state: m.state, note: m.note, at: m.at });
  const receipt = (r: { id: string; at: string }) => (receipts ? { id: r.id, ...receiptFor(r, read_at, marks.get(r.id)) } : {});
  const decisions = store.list({ project_id: pid, kind: 'decision' });
  // Sent beside the entries, for every decision, so it also covers the earlier pages.
  let yours: { questions: string[]; suggestions: string[] } | undefined;
  if (opts.who) {
    const wrote = store.authorship(pid);
    yours = { questions: decisions.filter((d) => wrote(d).question).map((d) => d.id), suggestions: decisions.filter((d) => wrote(d).suggestion).map((d) => d.id) };
  }
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const entries: ChatEntry[] = [];
  const view = (d: (typeof decisions)[number]) => ({ decision_id: d.id, title: d.title, question: d.data.question ?? '', ...parseOptions(d.data.options) });
  let waiting = 0;
  for (const d of decisions) {
    const card = cardFor(d);
    if (!card) continue;
    waiting++;
    entries.push(card);
  }
  const rows = store.db.prepare('SELECT id, entity_id, author, body, at, edited_at FROM comments WHERE project_id = ? ORDER BY at, rowid').all(pid) as { id: string; entity_id: string; author: string; body: string; at: string; edited_at: string | null }[];
  const lastAnswer = new Map<string, string>();
  for (const r of rows) if (r.author === 'You' && byId.has(r.entity_id) && CHOSE.test(r.body)) lastAnswer.set(r.entity_id, r.at + r.body);
  const seen = getS(store.db, seenKey(pid)) ?? '';
  let unread = 0;
  for (const r of rows) {
    const d = byId.get(r.entity_id);
    if (r.entity_id !== pid && !d) continue; // comments on other records are not part of the conversation
    if (d && r.author === 'You' && CHOSE.test(r.body)) {
      const [first, ...rest] = r.body.replace(CHOSE, '').split('\n');
      entries.push({ type: 'answered', ...view(d), state: 'answered', chosen: first.trim(), note: rest.join('\n').trim(), latest: lastAnswer.get(d.id) === r.at + r.body, at: r.at, ...receipt(r) });
      continue;
    }
    entries.push({ type: 'comment', author: r.author, body: r.body, at: r.at, ...(r.edited_at ? { edited_at: r.edited_at } : {}), ...(d ? { decision_id: d.id, decision_title: d.title } : {}), ...(r.author === 'You' ? receipt(r) : {}) });
    // A message corrected after the owner last looked counts as unread again, so a changed question is noticed.
    if (r.author !== 'You' && (r.at > seen || (r.edited_at ?? '') > seen)) unread++;
  }
  const byTime = (x: ChatEntry, y: ChatEntry) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0);
  // A question still waiting or suggested is on the first page whatever its age, and only there, so it is never
  // cut off and never shown twice. Everything else is paged by time, CHAT_PAGE at a time.
  const pinned = entries.filter((e) => e.type === 'card');
  const older = entries.filter((e) => e.type !== 'card' && (before === undefined || e.at < before)).sort(byTime);
  // The next page starts at "before" = the oldest shown time and keeps only strictly older entries, so entries
  // that share that time must all be on this page. Extend it back over them (the page may exceed CHAT_PAGE).
  let start = Math.max(0, older.length - CHAT_PAGE);
  while (start > 0 && older[start - 1].at === older[start].at) start--;
  const shown = older.slice(start);
  const page = before === undefined ? [...pinned, ...shown].sort(byTime) : shown;
  return { entries: page, has_more: older.length > shown.length, waiting, unread, ...(yours ? { yours } : {}), ...(receipts ? { receipts: true as const, read_at } : {}) };
}

/**
 * Claude Code marks one of the owner's Chat messages (a message on the project or one of its decisions, or an
 * answer) as 'working' or 'done', with an optional short note. A later mark replaces the earlier one. The caller
 * has already refused the owner's own session. Each refusal changes nothing.
 */
export function markChatMessage(store: Store, id: string, body: { state?: unknown; note?: unknown }) {
  const c = store.db.prepare('SELECT id, entity_id, project_id, author FROM comments WHERE id = ?').get(id) as { id: string; entity_id: string; project_id: string; author: string } | undefined;
  if (!c) throw new HttpError(404, 'That message is not there. It may have been deleted. Read the chat again and use the id of one of its messages.');
  if (c.author !== 'You') throw new HttpError(400, "Only the owner's own messages and answers can be marked. Read the chat again and pick one of theirs.");
  const on = store.db.prepare('SELECT kind, project_id FROM entities WHERE id = ?').get(c.entity_id) as { kind: string; project_id: string | null } | undefined;
  const inChat = on && (on.kind === 'project' ? c.entity_id === c.project_id : on.kind === 'decision' && on.project_id === c.project_id);
  if (!inChat) throw new HttpError(400, "This message is not in a project's Chat, so it cannot be marked. Only messages on the project itself or on one of its questions are in Chat.");
  // Marks work only while Chat is on too. With the marks switched on but Chat off, say which switch to turn on.
  if (!chatReceiptsOn(store.db))
    throw new HttpError(409, !chatIsOn(store.db) && getS(store.db, EXPERIMENTAL_KEYS.chat_receipts) === '1' ? RECEIPTS_NEED_CHAT : RECEIPTS_OFF, { code: 'off' });
  if (body.state !== 'working' && body.state !== 'done')
    throw new HttpError(400, 'Nothing was marked. Send "state" as "working" (you are on it) or "done" (it is finished).');
  if (body.note != null && typeof body.note !== 'string') throw new HttpError(400, 'Nothing was marked. Send "note" as text, or leave it out.');
  const note = String(body.note ?? '').trim();
  if (note.length > MARK_NOTE_MAX) throw new HttpError(400, `Nothing was marked. Keep "note" to ${MARK_NOTE_MAX} characters or fewer: one short sentence. Write anything longer as a comment.`);
  const at = new Date().toISOString();
  store.db.prepare(`INSERT INTO chat_marks (comment_id, project_id, state, note, at) VALUES (?,?,?,?,?)
    ON CONFLICT(comment_id) DO UPDATE SET project_id = excluded.project_id, state = excluded.state, note = excluded.note, at = excluded.at`)
    .run(c.id, c.project_id, body.state, note, at);
  return { id: c.id, mark: body.state, mark_at: at, mark_note: note };
}

/** Marks everything in the conversation as seen, as of now. */
export function markChatSeen(store: Store, pid: string) {
  requireChat(store, pid);
  setS(store.db, seenKey(pid), new Date().toISOString());
  return { ok: true, unread: 0 };
}

/**
 * The owner answers a question: `choice` (one of the buttons, or Agree with what Claude suggested) and/or `text`.
 * A choice fills in the chosen solution and the date as the owner's own text, approves the decision (the earlier
 * approved version stays in its revisions) and adds the comment "Chose: <choice>", with the text on the next line.
 * Text alone only adds a comment. All of it is saved, or nothing is. "Change my answer" is the same call again.
 */
export function answerQuestion(store: Store, id: string, body: { choice?: unknown; text?: unknown }) {
  if (!chatIsOn(store.db)) throw new HttpError(404, CHAT_OFF, { code: 'off' });
  const d = store.get(id);
  if (d.kind !== 'decision') throw new HttpError(400, 'Only a question from your AI team can be answered here. Open it from Chat and try again.');
  if (body.choice != null && typeof body.choice !== 'string') throw new HttpError(400, NOT_AN_OPTION);
  if (body.text != null && typeof body.text !== 'string') throw new HttpError(400, 'Write your answer as text, then send it again.');
  const choice = (body.choice ?? '').trim();
  const text = (body.text ?? '').trim();
  if (!choice && !text) throw new HttpError(400, 'Nothing was sent. Pick one of the buttons, or write your answer.');
  if (choice) {
    const { options, buttons } = parseOptions(d.data.options);
    const agree = cardState(d) === 'suggested' && choice === (d.data.chosen ?? '').trim();
    if (!(buttons && options.includes(choice)) && !agree) throw new HttpError(400, NOT_AN_OPTION);
  }
  // One savepoint, so it also holds inside a transaction that is already open.
  store.db.exec('SAVEPOINT answer');
  try {
    if (choice) {
      const today = new Date().toISOString().slice(0, 10);
      store.update(id, { data: { chosen: choice, decided_on: today }, prov: { chosen: 'user', decided_on: 'user' }, actor: 'You' });
      store.approve(id, 'You');
    }
    const comment = store.addComment(id, choice ? `${chosePrefix}${choice}${text ? `\n${text}` : ''}` : text, 'You');
    store.db.exec('RELEASE answer');
    return { decision: store.get(id), comment };
  } catch (err) {
    store.db.exec('ROLLBACK TO answer'); store.db.exec('RELEASE answer');
    throw err;
  }
}
