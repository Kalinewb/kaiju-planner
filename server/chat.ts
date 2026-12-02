// Chat: one conversation per project, made from decisions and comments that already exist. Nothing is stored for it
// except when the owner last looked (settings key chat_seen:<project id>).
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';
import type { Store } from './store.ts';
import { chatIsOn } from './experimental.ts';
import { getS, setS } from './settings.ts';
import type { ChatCard } from '../shared/chatView.ts';
import { cardFor, cardState, parseOptions } from '../shared/chatView.ts';

export const CHAT_PAGE = 50;
export const CHAT_OFF = 'Chat is turned off. Turn it on in Settings, Experimental.';
export const CHAT_OWNER_ONLY = "Only you can answer your AI team's questions, in the app.";
export const NOT_AN_OPTION = 'That is not one of the options. Pick one of the buttons, or write your answer.';
const CHOSE = /^Chose:\s*/;

type Card = ChatCard;
type Answered = { type: 'answered'; decision_id: string; title: string; question: string; options: string[]; buttons: boolean; state: 'answered'; chosen: string; note: string; latest: boolean; at: string };
type Message = { type: 'comment'; author: string; body: string; at: string; decision_id?: string; decision_title?: string };
export type ChatEntry = Card | Answered | Message;

const seenKey = (pid: string) => `chat_seen:${pid}`;

/** Throws the plain 404 when Chat is off, and when the project is not there. */
function requireChat(store: Store, pid: string) {
  if (!chatIsOn(store.db)) throw new HttpError(404, CHAT_OFF, { code: 'off' });
  if (store.get(pid).kind !== 'project') throw new HttpError(404, 'Not found');
}

export function chatFeed(store: Store, pid: string, before?: string) {
  requireChat(store, pid);
  if (before !== undefined && Number.isNaN(Date.parse(before)))
    throw new HttpError(400, 'That time is not valid. Reload the page to see the latest messages.');
  const decisions = store.list({ project_id: pid, kind: 'decision' });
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
  const rows = store.db.prepare('SELECT entity_id, author, body, at FROM comments WHERE project_id = ? ORDER BY at, rowid').all(pid) as { entity_id: string; author: string; body: string; at: string }[];
  const lastAnswer = new Map<string, string>();
  for (const r of rows) if (r.author === 'You' && byId.has(r.entity_id) && CHOSE.test(r.body)) lastAnswer.set(r.entity_id, r.at + r.body);
  const seen = getS(store.db, seenKey(pid)) ?? '';
  let unread = 0;
  for (const r of rows) {
    const d = byId.get(r.entity_id);
    if (r.entity_id !== pid && !d) continue; // comments on other records are not part of the conversation
    if (d && r.author === 'You' && CHOSE.test(r.body)) {
      const [first, ...rest] = r.body.replace(CHOSE, '').split('\n');
      entries.push({ type: 'answered', ...view(d), state: 'answered', chosen: first.trim(), note: rest.join('\n').trim(), latest: lastAnswer.get(d.id) === r.at + r.body, at: r.at });
      continue;
    }
    entries.push({ type: 'comment', author: r.author, body: r.body, at: r.at, ...(d ? { decision_id: d.id, decision_title: d.title } : {}) });
    if (r.author !== 'You' && r.at > seen) unread++;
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
  return { entries: page, has_more: older.length > shown.length, waiting, unread };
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
    const comment = store.addComment(id, choice ? `Chose: ${choice}${text ? `\n${text}` : ''}` : text, 'You');
    store.db.exec('RELEASE answer');
    return { decision: store.get(id), comment };
  } catch (err) {
    store.db.exec('ROLLBACK TO answer'); store.db.exec('RELEASE answer');
    throw err;
  }
}
