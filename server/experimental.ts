// Experimental settings: features still being tried out. All are off until someone turns them on.
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';
import { getS, setS } from './settings.ts';
import { BUILD_ORDER_KEY } from './build-order.ts';

/** The known switches: the name in the API, and the settings key that stores it. */
export const EXPERIMENTAL_KEYS = { team_page: 'exp_team_page', chat: 'exp_chat', read_first: 'exp_read_first', four_places: 'exp_four_places', one_project_list: 'exp_one_project_list', chat_receipts: 'exp_chat_receipts', quick_answers: 'exp_quick_answers', team_live: 'exp_team_live', team_spend: 'exp_team_spend', keep_mine: 'exp_keep_mine', theme_choice: 'exp_theme_choice', offline_notes: 'exp_offline_notes', brief_page: 'exp_brief_page', next_step: 'exp_next_step', away_summary: 'exp_away_summary', print_plan: 'exp_print_plan', build_order: BUILD_ORDER_KEY, pages_from_code: 'exp_pages_from_code', paste_list: 'exp_paste_list', daily_copies: 'exp_daily_copies', what_changed: 'exp_what_changed', phone_link: 'exp_phone_link', comment_edit: 'exp_comment_edit', plan_copies: 'exp_plan_copies', idea_box: 'exp_idea_box', idea_replies: 'exp_idea_replies', issue_pictures: 'exp_issue_pictures', try_it: 'exp_try_it', planner_room: 'exp_planner_room', share_to: 'exp_share_to' } as const;
type Switch = keyof typeof EXPERIMENTAL_KEYS;
const SWITCHES = Object.keys(EXPERIMENTAL_KEYS) as Switch[];

export const experimentalSettings = (db: DatabaseSync) =>
  Object.fromEntries(SWITCHES.map((k) => [k, getS(db, EXPERIMENTAL_KEYS[k]) === '1'])) as Record<Switch, boolean>;

export const chatIsOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.chat) === '1';
/** Read and done marks in Chat: only in effect while Chat itself is on. */
export const chatReceiptsOn = (db: DatabaseSync) => chatIsOn(db) && getS(db, EXPERIMENTAL_KEYS.chat_receipts) === '1';
export const readFirstIsOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.read_first) === '1';

/** "Room on your planner": the free space and the old copies may be read, and the card and the Overview line may show. */
export const plannerRoomOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.planner_room) === '1';

export const keepMineIsOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.keep_mine) === '1';
/** "Let assistants correct their own comments": an access token may correct a comment it wrote itself. */
export const commentEditIsOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.comment_edit) === '1';
/** "Answers to your ideas": what the AI team said about each idea you wrote. */
export const ideaRepliesOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.idea_replies) === '1';
/** "Pictures on issues": a screenshot may belong to an issue, and briefs and Claude Code can use that. */
export const issuePicturesOn = (db: DatabaseSync) => getS(db, EXPERIMENTAL_KEYS.issue_pictures) === '1';

export function saveExperimentalSettings(db: DatabaseSync, b: Partial<Record<Switch, unknown>>) {
  const sent = SWITCHES.filter((k) => Object.hasOwn(b, k));
  if (!sent.length) throw new HttpError(400, 'Nothing was changed. Send "team_page", "chat", "read_first", "four_places" or "theme_choice" as true (on) or false (off).');
  // Check everything first, so one wrong value changes nothing.
  for (const k of sent)
    if (typeof b[k] !== 'boolean') throw new HttpError(400, `Nothing was changed. Send "${k}" as true (on) or false (off).`);
  // "AI team right now" and "AI team spend by day" are part of the AI team page. Both in one request is fine.
  if ((b.team_live === true || b.team_spend === true) && !(Object.hasOwn(b, 'team_page') ? b.team_page : experimentalSettings(db).team_page))
    throw new HttpError(409, 'Turn on the AI team page first, then this.');
  db.exec('BEGIN');
  try {
    for (const k of sent) setS(db, EXPERIMENTAL_KEYS[k], b[k] ? '1' : '0');
    if (b.team_page === false) { // off means nothing from the AI team is kept
      db.exec('DELETE FROM team_reports; DELETE FROM loop_usage');
      setS(db, EXPERIMENTAL_KEYS.team_live, '0');
      setS(db, EXPERIMENTAL_KEYS.team_spend, '0');
    }
    if (b.team_page === false || b.team_live === false) db.exec('DELETE FROM team_activity');
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return experimentalSettings(db);
}
