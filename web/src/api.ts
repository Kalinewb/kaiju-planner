import type { ChatMark } from '../../shared/chatView.ts';
import type { Entity, Link } from '../../shared/schema.ts';
import type { TeamReport } from '../../shared/teamReport.ts';
import type { LoopUsage } from '../../shared/loopUsage.ts';
import { connection } from './connection.ts';

const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";
/** What an ApiError says when the reply carried no words of the planner's own. */
export const BAD_ANSWER = 'Your planner did not answer properly. Wait a moment, then try again.';

/** The message is shown to people as it is, so it is always plain words. */
export class ApiError extends Error {
  status: number; body: any;
  constructor(status: number, body: any) { super(typeof body?.error === 'string' && body.error ? body.error : BAD_ANSWER); this.status = status; this.body = body; }
}

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (f: () => void) => { onUnauthorized = f; };

/** Every successful change bumps this, so every list on screen reloads and nothing goes stale. */
export const mutations = { n: 0, subs: new Set<() => void>() };
let bumpTimer: ReturnType<typeof setTimeout> | undefined;
const bump = () => { mutations.n++; clearTimeout(bumpTimer); bumpTimer = setTimeout(() => mutations.subs.forEach((f) => f()), 60); };
/** After logging in again: every list on screen reads again, as what failed while logged out can be read now. */
export const readAgain = () => bump();

/** One request to the server. A dropped connection, or a reply that is not JSON (a proxy's error page), becomes an ApiError. */
async function send(url: string, init: RequestInit): Promise<{ res: Response; json: any }> {
  let res: Response, text: string;
  try { res = await fetch(url, init); text = await res.text(); } catch { connection.report(false); throw new ApiError(0, { error: OFFLINE }); }
  let json: any;
  try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
  // The planner always answers in JSON, and from 502 up it names its error. Anything else there (an empty gateway
  // error, a proxy's page), or a "success" without data (a Wi-Fi sign-in page), came from something in between.
  connection.report(res.status >= 502 ? typeof json?.error === 'string' : !res.ok || !!json);
  if (json === undefined) throw new ApiError(res.status, { error: BAD_ANSWER });
  return { res, json };
}

/** The export file, with how many pictures the planner had to leave out of it because it no longer has them. */
export type ExportBlob = Blob & { missingPictures?: number };

/** The export file byte for byte as the planner wrote it: its size is what importing it is measured by. Not parsed, as it can be large. */
async function exportFile(project?: string): Promise<ExportBlob> {
  let res: Response, file: Blob;
  const query = project ? `?${new URLSearchParams({ project })}` : '';
  try { res = await fetch(`/api/export${query}`); file = await res.blob(); } catch { connection.report(false); throw new ApiError(0, { error: OFFLINE }); }
  // A "success" that is not JSON, such as a Wi-Fi sign-in page, is not an export.
  if (res.ok && res.headers.get('content-type')?.includes('json')) {
    connection.report(true);
    const missing = Number(res.headers.get('x-kaiju-missing-pictures'));
    return Object.assign(file, { missingPictures: Number.isInteger(missing) && missing > 0 ? missing : 0 });
  }
  let json: any;
  try { json = JSON.parse(await file.text()); } catch { json = undefined; }
  connection.report(res.status >= 502 ? typeof json?.error === 'string' : !res.ok);
  if (res.status === 401) onUnauthorized();
  throw new ApiError(res.status, json);
}

/** Whether the browser will finish sending this even if the page closes meanwhile. It refuses above 64 KB. */
export const fitsKeepalive = (text: string) => text.length < 20_000;

export async function req<T>(method: string, path: string, body?: unknown, silent = false): Promise<T> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const { res, json } = await send('/api' + path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: text,
    // A quiet save may be sent while the tab is closing, so let it finish.
    keepalive: silent && !!text && fitsKeepalive(text),
  });
  if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();
  if (!res.ok) throw new ApiError(res.status, json);
  if (method !== 'GET' && !silent && !path.startsWith('/auth/')) bump();
  return json as T;
}

export interface Summary {
  features: number; featuresCompleted: number; featuresInDevelopment: number; featuresPlanned: number; featuresIdeas: number; featuresAwaitingApproval: number; issuesOpen: number;
  tasksOpen: number; tasksTotal: number; parts: number; progress: number;
  openQuestions: { id: string; kind: string; title: string; field: string; flag: string }[];
  /** What waits for the owner's answer: the same rows as `Attention.decide`. */
  questions: AttentionItem[];
  recent: HistoryItem[];
  /** Only while Chat is on: the questions Chat shows, left out of `questions`. */
  chat_waiting?: AttentionItem[];
}
export interface HistoryItem { id: string; project_id: string; entity_id: string; kind: string; action: string; summary: string; actor: string; via?: string | null; at: string }
export interface Brief { markdown: string; complete: boolean; questions: string[] }

export interface Experimental { team_page: boolean; chat: boolean; read_first: boolean; four_places: boolean; one_project_list: boolean; chat_receipts: boolean; quick_answers: boolean; team_live: boolean; team_spend: boolean; keep_mine: boolean; theme_choice: boolean; offline_notes: boolean; brief_page: boolean; next_step: boolean; away_summary: boolean; print_plan: boolean; build_order: boolean; pages_from_code: boolean; paste_list: boolean; daily_copies: boolean; what_changed: boolean; phone_link: boolean; comment_edit: boolean; plan_copies: boolean; idea_box: boolean; idea_replies: boolean; issue_pictures: boolean; try_it: boolean; planner_room: boolean; share_to: boolean }
export interface AiStatus { hasKey: boolean; keyHint: string; enabled: boolean; model: string; models: string[] }
export interface Proposal { kind: 'feature'; data: Record<string, string>; part_id: string; user_said: string; unclear_fields: string[]; open_questions: string[]; my_suggestions: string[] }
export interface LinkSuggestion { from_id: string; to_id: string; type: string; reason: string }

export interface TrashRow { id: string; entity_id: string; kind: string; title: string; project_id: string | null; deleted_at: string; deleted_by: string; reason: string; /** The whole text of a removed comment (the title is cut short). */ full_text?: string }
export interface TokenInfo { id: string; name: string; scope: string; created_at: string; last_used: string | null }
export interface OldConnectors { expected: number; old: { id: string; name: string; last_used: string; version: number | null }[] }
export interface CommentRow { id: string; entity_id: string; author: string; body: string; at: string; /** Only on a comment Claude Code corrected. */ edited_at?: string }

/** `edited`: a draft row that was approved before and edited since. Saying No to it turns down only the edit. */
export interface AttentionItem { id: string; kind: string; title: string; status: string; why: string; part_id: string; edited?: boolean; updated_at?: string }
/** An edit that was turned down: the whole text it had, kept so it can be used again. */
export interface TurnedDown { id: string; at: string; actor: string; data: Record<string, string> }
export interface Attention {
  decide: AttentionItem[]; drafts: AttentionItem[]; retest: AttentionItem[]; count: number; issues_open: number;
  /** Only while Chat is on: the questions Chat shows. They are left out of `decide` and `count`. */
  chat_waiting?: AttentionItem[];
  /** Only while Chat is on: how many of the rows in `count` are records you did not create yourself. */
  from_claude?: number;
}
/** Whether a decision's question and filled-in answer are the owner's own writing. */
export interface Yours { question: boolean; suggestion: boolean }
/** With Read and done marks on, where one of the owner's messages stands (server/chat.ts). */
export type Receipt = { id?: string; mark?: ChatMark; mark_at?: string; mark_note?: string };
/** One line of the Chat conversation, as the planner sends it (server/chat.ts). */
export type ChatEntry =
  | { type: 'card'; decision_id: string; title: string; question: string; options: string[]; buttons: boolean; state: 'waiting' | 'suggested'; chosen: string; at: string }
  | { type: 'answered'; decision_id: string; title: string; question: string; options: string[]; buttons: boolean; state: 'answered'; chosen: string; note: string; latest: boolean; at: string } & Receipt
  | { type: 'comment'; author: string; body: string; at: string; /** Only on a message Claude Code corrected. */ edited_at?: string; decision_id?: string; decision_title?: string } & Receipt;
export interface ChatPageData { entries: ChatEntry[]; has_more: boolean; waiting: number; unread: number;
  /** Only with Read and done marks on. `read_at` is when Claude Code last read this chat, null when it has not. */
  receipts?: boolean; read_at?: string | null;
  /** The decisions whose question, or filled-in answer, you wrote yourself. */
  yours?: { questions: string[]; suggestions: string[] } }
/** One idea you wrote and what your AI team said about it (server/ideas.ts). Only asked for while "Answers to your ideas" is on. */
export interface IdeaRow { id: string; project_id: string; title: string; state: 'waiting' | 'question' | 'aside' | 'taken'; reason: string; at: string; decision_id: string | null }
export interface IssueRow { issue: Entity; where: string; comment_count: number }

/** The record as it is now, when a request was refused because it had changed since it was read. */
export const newerRecord = (x: unknown): Entity | undefined => x instanceof ApiError && x.status === 409 && x.body?.changed ? x.body.entity : undefined;

export const api = {
  reorder: (ids: string[]) => req('POST', '/reorder', { ids }),
  issues: (pid: string, q: Record<string, string> = {}) => req<IssueRow[]>('GET', `/projects/${pid}/issues?` + new URLSearchParams(q)),
  issuesBrief: (pid: string, q: Record<string, string> = {}) => req<{ count: number; markdown: string }>('GET', `/projects/${pid}/issues-brief?` + new URLSearchParams(q)),
  issueBrief: (id: string) => req<{ count: number; markdown: string }>('GET', `/entities/${id}/issue-brief`),
  ideas: (pid: string) => req<{ ideas: IdeaRow[] }>('GET', `/ideas?project=${pid}`),
  attention: (pid: string) => req<Attention>('GET', `/projects/${pid}/attention`),
  /** `if_updated_at` is the version of each item that was on screen: one changed since is skipped, not approved. */
  approveMany: (pid: string, ids: string[], if_updated_at?: Record<string, string>) => req<{ approved: number; ids: string[]; skipped: { id: string; title: string; reason: string }[] }>('POST', `/projects/${pid}/approve-many`, { ids, if_updated_at }),
  tokens: () => req<TokenInfo[]>('GET', '/tokens'),
  oldConnectors: () => req<OldConnectors>('GET', '/tokens/connector'),
  createToken: (name: string, scope = 'drafts') => req<{ id: string; token: string; scope: string }>('POST', '/tokens', { name, scope }),
  comments: (id: string) => req<CommentRow[]>('GET', `/entities/${id}/comments`),
  addComment: (id: string, body: string) => req<CommentRow>('POST', `/entities/${id}/comments`, { body }),
  removeComment: (id: string) => req<{ ok: true; trash_id: string }>('DELETE', `/comments/${id}`),
  revokeToken: (id: string) => req('DELETE', `/tokens/${id}`),
  team: (pid: string) => req<{ received_at: string; report: TeamReport }>('GET', `/projects/${pid}/team`),
  loopUsage: (pid: string) => req<{ received_at: string; usage: LoopUsage }>('GET', `/projects/${pid}/loop-usage`),
  experimental: () => req<Experimental>('GET', '/experimental'),
  setExperimental: (b: Partial<Experimental>) => req<Experimental>('POST', '/experimental', b),
  aiStatus: () => req<AiStatus>('GET', '/ai/status'),
  aiSettings: (b: { apiKey?: string; enabled?: boolean; model?: string }) => req<AiStatus>('POST', '/ai/settings', b),
  chat: (pid: string, before?: string) => req<ChatPageData>('GET', `/projects/${pid}/chat?who=1${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  chatSeen: (pid: string) => req<{ ok: true }>('POST', `/projects/${pid}/chat/seen`),
  answerQuestion: (id: string, body: { choice?: string; text?: string }) => req<unknown>('POST', `/entities/${id}/answer`, body),
  aiHistory: (pid: string) => req<{ id: string; role: 'user' | 'assistant'; content: string; at: string }[]>('GET', `/ai/chat/${pid}`),
  /** trash_id is null when there was nothing to clear. */
  aiClear: (pid: string) => req<{ ok: true; trash_id: string | null }>('DELETE', `/ai/chat/${pid}`),
  aiChat: (project_id: string, message: string) => req<{ reply: string; proposals: Proposal[]; user_id: string; reply_id: string }>('POST', '/ai/chat', { project_id, message }),
  aiSuggestLinks: (project_id: string) => req<{ suggestions: LinkSuggestion[]; note: string }>('POST', '/ai/suggest-links', { project_id }),
  aiAccept: (project_id: string, p: Proposal) => req<Entity>('POST', '/ai/accept-feature', { project_id, data: p.data, part_id: p.part_id, unclear_fields: p.unclear_fields }),
  addAiLink: (b: { project_id: string; from_id: string; to_id: string; type: string; note: string }) => req<Link>('POST', '/links', { ...b, source: 'ai', confirmed: false }),
  authStatus: () => req<{ passwordSet: boolean; loggedIn: boolean; minPassword: number }>('GET', '/auth/status'),
  login: (password: string) => req<{ ok: true }>('POST', '/auth/login', { password }),
  logout: () => req('POST', '/auth/logout', {}),
  changePassword: (current: string, next: string) => req('POST', '/auth/change-password', { current, next }),
  list: (p: { project?: string; kind?: string; q?: string }) => req<Entity[]>('GET', '/entities?' + new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][])),
  get: (id: string) => req<{ entity: Entity; revisions: { id: string; approved_at: string; data: Record<string, string> }[]; referencedBy: { id: string; kind: string; title: string; field: string }[]; yours?: Yours }>('GET', `/entities/${id}`),
  create: (b: { kind: string; project_id?: string; data?: Record<string, string>; status?: string; flags?: Record<string, string> }) => req<Entity>('POST', '/entities', b),
  /** `if_updated_at` names the version being changed: a newer one on the server is then refused, not written over. */
  update: (id: string, b: { data?: Record<string, string>; flags?: Record<string, string | null>; if_updated_at?: string; keep_mine?: string }, silent = false) => req<Entity>('PATCH', `/entities/${id}`, b, silent),
  setStatus: (id: string, status: string, confirmed = false, if_updated_at?: string) => req<Entity>('POST', `/entities/${id}/status`, { status, confirmed, if_updated_at }),
  /** `if_updated_at` is the version that was on screen: a newer one on the server is then refused, not approved. */
  approve: (id: string, if_updated_at?: string) => req<Entity>('POST', `/entities/${id}/approve`, { if_updated_at }),
  /** Puts an approved record's text back to its approved version. `turned_down` is the text it had. */
  turnDownEdit: (id: string, if_updated_at?: string) => req<{ entity: Entity; turned_down: Record<string, string> }>('POST', `/entities/${id}/turn-down-edit`, { if_updated_at }),
  turnedDown: (id: string) => req<TurnedDown[]>('GET', `/entities/${id}/turned-down`),
  remove: (id: string, force = false, reason = '', if_updated_at?: string) => req<{ ok: true; trash_id: string }>('DELETE', `/entities/${id}?${new URLSearchParams({ ...(force ? { force: '1' } : {}), ...(reason ? { reason } : {}) })}`, if_updated_at === undefined ? undefined : { if_updated_at }),
  trash: (project?: string) => req<TrashRow[]>('GET', `/trash${project ? `?project=${project}` : ''}`),
  restore: (trashId: string) => req<Entity & { waiting?: string[] }>('POST', `/trash/${trashId}/restore`, {}),
  purge: (trashId: string) => req('DELETE', `/trash/${trashId}`),
  emptyTrash: () => req('POST', '/trash/empty', {}),
  upload: async (file: File | Blob, name = '') => {
    // A header cannot carry every character (macOS puts a narrow space in screenshot names), and fetch throws on those.
    const filename = (name || (file as File).name || '').replace(/[^\x20-\x7e\xa0-\xff]/g, '_');
    const { res, json } = await send('/api/files', { method: 'POST', headers: { 'x-filename': filename }, body: file });
    if (!res.ok || !json) throw new ApiError(res.status, json);
    return json as { id: string; url: string };
  },
  overview: () => req<{ project: Entity; summary: Summary }[]>('GET', '/overview?changes=0'),
  summary: (pid: string) => req<Summary>('GET', `/projects/${pid}/summary?changes=0`),
  links: (pid: string) => req<Link[]>('GET', `/projects/${pid}/links`),
  addLink: (b: { project_id: string; from_id: string; to_id: string; type: string; confirmed?: boolean }) => req<Link>('POST', '/links', b),
  confirmLink: (id: string) => req('POST', `/links/${id}/confirm`, {}),
  removeLink: (id: string) => req<{ ok: true; trash_id: string }>('DELETE', `/links/${id}`),
  history: (pid: string) => req<HistoryItem[]>('GET', `/projects/${pid}/history?changes=0`),
  brief: (id: string) => req<Brief>('GET', `/entities/${id}/brief`),
  exportFile,
  importFile: (file: unknown) => req<{ imported: number; pictures?: number; without_picture?: number; projects: string[]; warnings?: string[]; safetyCopy: string | null }>('POST', '/import', file),
};
