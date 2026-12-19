import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS, kindDef, approvableKindsText, FEATURE_NEEDS_APPROVAL, ISSUE_RETEST, LINK_TYPES, isLinkType, needsApproval } from '../shared/schema.ts';
import type { Entity, Link } from '../shared/schema.ts';
import { parseElements, remapPageLinks } from '../shared/uikit.ts';
import { parseItems } from '../shared/qa.ts';
import { questionWaiting } from '../shared/chatView.ts';
import { statusHistoryLine, statusSentence } from '../shared/statusSentence.ts';
import { matchesSearch } from '../shared/search.ts';
import { featureProgress } from '../shared/progress.ts';
import type { ImportedPicture } from './pictures.ts';
import { buildOrderIsOn } from './build-order.ts';

export class HttpError extends Error {
  status: number;
  extra?: unknown;
  constructor(status: number, message: string, extra?: unknown) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const now = () => new Date().toISOString();
/** The deepest a tree of components may be nested. */
const MAX_DEPTH = 12;

export const IMPORT_NOT_AN_EXPORT = 'This is not a Kaiju Planner export file.';
export const IMPORT_DAMAGED = 'This export file is damaged, so nothing was imported. Export it again from the planner it came from and import the new file.';
export const IMPORT_NEWER_KIND = 'This file has a kind of record this planner does not know. It may come from a newer Kaiju Planner, so nothing was imported. Update this planner first, then try again.';

/** The rows an import keeps: every project with a text id, and every record with a text id that belongs to one of them. */
function importRows(entities: any[]) {
  const projectIds = new Set<string>(entities.filter((e: any) => e?.kind === 'project' && typeof e.id === 'string').map((e: any) => e.id));
  const keep = entities.filter((e: any) => typeof e?.id === 'string' && (e.kind === 'project' || projectIds.has(e.project_id)));
  return { projectIds, keep };
}

/**
 * Checks an export file before anything is touched (the safety copy included), so a wrong or damaged file is refused
 * in plain words instead of failing halfway in the database. Rows the import would skip anyway are not checked.
 * The file's pictures ("files") are checked by readPictures in server/pictures.ts, not here.
 * "by" is set for a token's import, which ignores the file's revisions and history, so those are not checked then.
 */
export function checkImportFile(file: any, by?: unknown) {
  if (!file || typeof file !== 'object' || file.format !== 'kaiju-planner-export' || file.version !== 1 || !Array.isArray(file.entities))
    throw new HttpError(400, IMPORT_NOT_AN_EXPORT);
  const { keep } = importRows(file.entities);
  // A kind this planner does not know first: a newer planner's file is not damaged, this planner is behind.
  if (keep.some((e: any) => !kindDef(e.kind))) throw new HttpError(400, IMPORT_NEWER_KIND);
  const text = (v: unknown) => typeof v === 'string';
  for (const e of keep)
    if (!text(e.status) || !text(e.created_at) || !e.created_at || !text(e.updated_at) || !e.updated_at || (e.kind !== 'project' && !text(e.title)))
      throw new HttpError(400, IMPORT_DAMAGED);
  // Field values are text. A number or a yes/no is turned into text on import; an object or a list cannot be, so the file is refused.
  for (const e of keep) for (const d of [e.data, e.approved]) {
    if (d === undefined || d === null) continue;
    if (typeof d !== 'object' || Array.isArray(d)) throw new HttpError(400, IMPORT_DAMAGED);
    for (const v of Object.values(d)) if (v !== null && v !== undefined && typeof v === 'object') throw new HttpError(400, IMPORT_DAMAGED);
    for (const v of Object.values(d)) if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') throw new HttpError(400, IMPORT_DAMAGED);
  }
  // Two kept records with one id would be written under one new id, which the database refuses halfway.
  if (new Set(keep.map((e: any) => e.id)).size !== keep.length) throw new HttpError(400, IMPORT_DAMAGED);
  // A value the database can store in a column: text or a number. "Optional" ones may also be left out or empty (null).
  const stored = (v: unknown) => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
  const optional = (v: unknown) => v === undefined || v === null || stored(v);
  for (const e of keep) {
    if (!optional(e.sort)) throw new HttpError(400, IMPORT_DAMAGED);
    if (!by && e.approved && !optional(e.approved_at)) throw new HttpError(400, IMPORT_DAMAGED);
  }
  // The lists after the records: absent is fine, present must be a list. A token's import ignores revisions and history.
  const list = (name: string) => {
    const v = file[name];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new HttpError(400, IMPORT_DAMAGED);
    return v;
  };
  const ids = new Set<string>(keep.map((e: any) => e.id));
  const projects = new Set<string>(keep.filter((e: any) => e.kind === 'project').map((e: any) => e.id));
  const row = (r: any) => { if (r === undefined || r === null) throw new HttpError(400, IMPORT_DAMAGED); return r; };
  const need = (...vs: unknown[]) => { if (!vs.every(stored)) throw new HttpError(400, IMPORT_DAMAGED); };
  const inProject = (id: unknown) => typeof id === 'string' && projects.has(id);
  const known = (id: unknown) => typeof id === 'string' && ids.has(id);
  // Rows the import skips (they name nothing it keeps) are not checked: only what it would write.
  if (!by) for (const r of list('revisions').map(row)) if (known(r.entity_id)) {
    need(r.approved_at);
    if (r.data === undefined) throw new HttpError(400, IMPORT_DAMAGED);
  }
  for (const l of list('links').map(row)) if (inProject(l.project_id) && known(l.from_id) && known(l.to_id) && isLinkType(l.type)) {
    if (!optional(l.note)) throw new HttpError(400, IMPORT_DAMAGED);
    need(l.created_at);
    if (!by) need(l.source);
  }
  for (const c of list('comments').map(row)) if (inProject(c.project_id) && known(c.entity_id)) {
    need(c.body, c.at);
    if (!by) need(c.author);
  }
  if (!by) for (const h of list('history').map(row)) if (inProject(h.project_id)) {
    need(h.action, h.summary, h.actor, h.at);
    if (h.kind === undefined || !optional(h.kind)) throw new HttpError(400, IMPORT_DAMAGED);
  }
}

/** A record's field values as text: numbers and booleans become their text, empty (null) values are left out. Run after checkImportFile. */
function fieldText(d: any) {
  if (d === undefined || d === null) return d;
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, typeof v === 'string' ? v : String(v)]));
}

export const PICTURES_NOT_SAVED = 'Your planner could not save the pictures from this file, so nothing was imported. Ask whoever set up your planner to check the free disk space and the "files" folder on the server, then try again.';

/**
 * Who is behind the current request when it came in with an access token. Set once by the app's auth middleware;
 * every history entry written while it is set carries the token's name and power level ("via"), and an entry that
 * would say "You" says who really did it. That way no route can forget to attribute a token's change.
 * `tokenId` is recorded on every comment the token adds, so that only that token may correct it later.
 */
export interface Attribution { actor: string; via: string; logged: number; tokenId?: string }
export const attribution = new AsyncLocalStorage<Attribution>();

/** Says which statuses a record can have, since a status that is not on the list is refused. */
const notAStatus = (def: { label: string; statuses?: string[] }, status: unknown) =>
  `"${String(status).slice(0, 40)}" is not a status for ${/^[aeiou]/i.test(def.label) ? 'an' : 'a'} ${def.label.toLowerCase()}.${def.statuses ? ` Use one of: ${def.statuses.join(', ')}.` : ''} Nothing was changed.`;
const J = (v: unknown) => JSON.stringify(v);

/** The answer for an id that is not there. `code: 'not_found'` lets the app and the connector tell it from other 404s without reading the words. */
export const LINK_ENDS_NEEDED = 'Say which two records to connect: "from_id" and "to_id" must each be a record\'s id, written as text. Nothing was saved.';
export const RECORD_NOT_FOUND = 'That record was not found. It may have been deleted. Check the id and try again.';
export const RELATIONSHIP_NOT_FOUND = 'That relationship was not found. It may have been deleted. Read the project\'s relationships again to find it.';
export const NOT_FOUND_EXTRA = { code: 'not_found' };
/** For a comment that is not there (any more). */
export const COMMENT_NOT_FOUND = 'That comment was not found. It may have been removed. Read the comments again to find it.';

/** How the history entry of a turned-down edit begins. turnedDown() finds those entries by it. */
export const TURNED_DOWN = 'Turned down the edit to';

/**
 * What a trash entry holds. `chat` is there for projects (not for ones deleted before it was kept) and for a cleared
 * Planning assistant conversation (kind "chat", whose entity_id is its project's id and which holds only `chat`).
 * A removed comment (kind "comment") holds just that comment, and a removed relationship (kind "link") just that link.
 * A record's `links` and `affected` can also hold connections that a restore could not make because this record was
 * still in the trash; they are made when it comes back.
 */
interface TrashPayload { entities: Row[]; comments: Row[]; revisions: Row[]; links: Row[]; affected: { id: string; key: string; value: string }[]; chat?: Row[] }

type Row = Record<string, any>;
function toEntity(r: Row): Entity {
  return {
    id: r.id, project_id: r.project_id, kind: r.kind, status: r.status, title: r.title,
    data: JSON.parse(r.data), prov: JSON.parse(r.prov), flags: JSON.parse(r.flags),
    approved: r.approved ? JSON.parse(r.approved) : null, approved_at: r.approved_at,
    created_at: r.created_at, updated_at: r.updated_at,
  };
}
/** A comment as saved. `token_id` is the access token that wrote it, or null for the owner's and for older ones. */
interface CommentRow { id: string; entity_id: string; project_id: string; author: string; body: string; at: string; token_id: string | null; edited_at: string | null }
/** A comment as the API shows it: never the token id, and `edited_at` only once it has been corrected. */
export type ShownComment = Omit<CommentRow, 'token_id' | 'edited_at'> & { edited_at?: string };
function shownComment({ token_id: _, edited_at, ...c }: CommentRow): ShownComment {
  return edited_at ? { ...c, edited_at } : c;
}
function toLink(r: Row): Link {
  return { ...(r as any), confirmed: !!r.confirmed };
}

/** One row of Needs you. */
const attentionRow = (e: Entity, why: string, extra: Record<string, unknown> = {}) => ({ id: e.id, kind: e.kind, title: e.title, status: e.status, why, part_id: e.data.part_id || (e.kind === 'part' ? e.id : ''), ...extra });
type AttentionRow = ReturnType<typeof attentionRow>;

/** Why a record waits for the owner's answer, in plain words. Empty when it does not. */
function decideWhy(e: Entity): string {
  if (questionWaiting(e)) return e.status === 'Proposed' ? 'A decision is proposed and waiting for your answer' : 'A decision has not been made';
  if (e.kind === 'feature' && (e.status === 'Needs clarification' || e.status === 'Under review')) return e.status === 'Under review' ? 'Under review by you' : 'Needs clarification';
  return Object.entries(e.flags).map(([k, v]) => `${KINDS[e.kind].fields.find((f) => f.key === k)?.label ?? k}: ${v === 'clarify' ? 'needs clarification' : 'not decided'}`).join('; ');
}

/** A decision turned down or replaced. Approving makes it Approved, so it is never offered or approved in bulk. */
const setAside = (e: Entity) => e.kind === 'decision' && (e.status === 'Rejected' || e.status === 'Superseded');

export class Store {
  db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  // ---------- history ----------
  /** The name to record for a change: "You" becomes the token's actor when a token is making the request. */
  actorName(actor = 'You'): string {
    const ctx = attribution.getStore();
    return ctx && actor === 'You' ? ctx.actor : actor;
  }
  log(project_id: string | null, entity_id: string | null, kind: string | null, action: string, summary: string, actor = 'You', before?: unknown, after?: unknown) {
    const ctx = attribution.getStore();
    if (ctx) ctx.logged++;
    this.db.prepare('INSERT INTO history (id,project_id,entity_id,kind,action,summary,actor,at,before,after,via) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(), project_id, entity_id, kind, action, summary, this.actorName(actor), now(), before === undefined ? null : J(before), after === undefined ? null : J(after), ctx?.via ?? null);
  }
  /**
   * Runs `work` as one all-or-nothing step. It is a SAVEPOINT, so it also works inside a BEGIN of the caller
   * (approveMany, import): if `work` throws, only its own writes are undone and the error goes on.
   */
  private atomic<T>(work: () => T): T {
    const ctx = attribution.getStore(); const logged = ctx?.logged ?? 0;
    this.db.exec('SAVEPOINT atomic_write');
    try {
      const out = work();
      this.db.exec('RELEASE atomic_write');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK TO atomic_write'); this.db.exec('RELEASE atomic_write');
      if (ctx) ctx.logged = logged;
      throw err;
    }
  }
  /**
   * The newest `limit` history entries. With an `offset`, the entries after the first `offset` of them, so a screen
   * can page back; entries that share a time then keep the order they were written in, so none is lost between pages.
   * With `changes` false the old and new copies of the record (`before`, `after`) are not even read.
   * With `since` (an ISO time), only the entries written after it, the OLDEST first, so a reader can carry on from the last one.
   */
  history(project_id: string | null, limit = 200, offset?: number, changes = true, since?: string) {
    // Without an offset or `since` the query is exactly the one every caller has always had.
    const order = since !== undefined ? 'ORDER BY at, rowid' : offset === undefined ? 'ORDER BY at DESC' : 'ORDER BY at DESC, rowid DESC';
    const page = offset === undefined ? `${order} LIMIT ?` : `${order} LIMIT ? OFFSET ?`;
    const args = offset === undefined ? [limit] : [limit, offset];
    const columns = changes ? '*' : 'id, project_id, entity_id, kind, action, summary, actor, at, via';
    const where = [...(project_id ? ['project_id = ?'] : []), ...(since !== undefined ? ['at > ?'] : [])];
    const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT ${columns} FROM history ${filter} ${page}`).all(...(project_id ? [project_id] : []), ...(since !== undefined ? [since] : []), ...args);
    if (!changes) return rows.map((r: Row) => ({ ...r }));
    return rows.map((r: Row) => ({ ...r, before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null }));
  }

  // ---------- entities ----------
  get(id: string): Entity {
    const r = this.db.prepare('SELECT * FROM entities WHERE id = ?').get(id);
    if (!r) throw new HttpError(404, RECORD_NOT_FOUND, NOT_FOUND_EXTRA);
    return toEntity(r);
  }
  list(opts: { project_id?: string; kind?: string; q?: string }): Entity[] {
    const where: string[] = []; const args: string[] = [];
    if (opts.project_id) { where.push('project_id = ?'); args.push(opts.project_id); }
    if (opts.kind) { where.push('kind = ?'); args.push(opts.kind); }
    const sql = `SELECT * FROM entities ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sort, created_at`;
    const all = this.db.prepare(sql).all(...args).map(toEntity);
    return opts.q ? all.filter((e) => matchesSearch(e, opts.q!)) : all;
  }

  private cleanData(kind: string, input: Record<string, unknown>): Record<string, string> {
    const def = KINDS[kind];
    const out: Record<string, string> = {};
    for (const f of def.fields) {
      const v = input[f.key];
      if (v === undefined) continue;
      if (typeof v !== 'string') throw new HttpError(400, `"${f.label}" must be written as text. Nothing was saved. Send it again as text, or leave it out.`);
      // A word that is not on the list would look like "Not set" in the form.
      if ((kind === 'issue' || kind === 'debt') && f.key === 'priority' && v !== '' && !f.options!.includes(v))
        throw new HttpError(400, `"${v.slice(0, 40)}" is not a priority, so nothing was saved. Use one of: ${f.options!.join(', ')}.`);
      out[f.key] = v;
    }
    return out;
  }

  private checkRefs(project_id: string | null, kind: string, data: Record<string, string>) {
    for (const f of KINDS[kind].fields) {
      if (f.type !== 'ref') continue;
      const id = data[f.key];
      if (!id) continue;
      const target = this.db.prepare('SELECT * FROM entities WHERE id = ?').get(id) as Row | undefined;
      if (!target || target.kind !== f.refKind || target.project_id !== project_id)
        throw new HttpError(400, `"${f.label}" points to something that does not exist in this project`);
    }
  }

  private checkFile(data: Record<string, string>) {
    if (data.file && !this.db.prepare('SELECT 1 FROM files WHERE id = ?').get(data.file)) throw new HttpError(400, 'That picture was not uploaded, so nothing was saved. Add the picture again, then save.');
  }

  private checkItems(data: Record<string, string>) {
    if (data.items === undefined) return;
    try { parseItems(data.items); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }

  private checkElements(data: Record<string, string>) {
    if (data.elements === undefined) return;
    try { parseElements(data.elements); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }

  /** The component of an issue's feature, or '' when there is no feature or it has no component that is still here. */
  private componentOfFeature(project_id: string | null, feature_id: string | undefined): string {
    if (!feature_id) return '';
    const row = this.db.prepare(`SELECT p.id FROM entities f JOIN entities p ON p.id = json_extract(f.data, '$.part_id')
      WHERE f.id = ? AND f.kind = 'feature' AND f.project_id IS ? AND p.kind = 'part' AND p.project_id IS f.project_id`).get(feature_id, project_id) as { id: string } | undefined;
    return row?.id ?? '';
  }

  /** Whether the component this record had is in the Trash, so restoring it would give it back. */
  private componentWaiting(project_id: string, id: string): boolean {
    const rows = this.db.prepare("SELECT payload FROM trash WHERE project_id = ? AND kind = 'part' AND restored_at IS NULL AND instr(payload, ?) > 0").all(project_id, id) as { payload: string }[];
    return rows.some((t) => (JSON.parse(t.payload) as TrashPayload).affected.some((a) => a.id === id && a.key === 'part_id'));
  }

  /** The component this record lives in, if any. */
  private parentOf(id: string): string | undefined {
    const row = this.db.prepare('SELECT data FROM entities WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data).parent_id as string | undefined) || undefined : undefined;
  }

  /** Whether living inside "parent" would put the component "id" inside itself or inside something it contains. */
  private wouldLoop(id: string, parent: string): boolean {
    const seen = new Set<string>();
    for (let cur: string | undefined = parent; cur && !seen.has(cur); cur = this.parentOf(cur)) {
      if (cur === id) return true;
      seen.add(cur);
    }
    return false;
  }

  /** How many levels the component "id" and everything beneath it take up (1 for one with nothing inside). Loops in old data are ignored. */
  private subtreeHeight(project_id: string | null, id: string): number {
    const kids = new Map<string, string[]>();
    for (const r of this.db.prepare("SELECT id, data FROM entities WHERE kind = 'part' AND project_id IS ?").all(project_id) as { id: string; data: string }[]) {
      const p = (JSON.parse(r.data).parent_id as string | undefined) || '';
      if (p) kids.set(p, [...(kids.get(p) ?? []), r.id]);
    }
    const seen = new Set<string>([id]);
    let level = [id]; let height = 0;
    while (level.length) {
      height++;
      const next: string[] = [];
      for (const n of level) for (const k of kids.get(n) ?? []) if (!seen.has(k)) { seen.add(k); next.push(k); }
      level = next;
    }
    return height;
  }

  /**
   * A component cannot live inside itself or inside something it contains. The tree stays at most 12 levels deep, counting
   * everything inside the component being placed, but only when it is put somewhere new: a tree that is already deeper
   * (a restore from Trash may bring one back) can still be edited.
   * "countContents" is on for every change that comes in through the HTTP API (the app and Claude Code). Direct callers
   * leave it off, because test/restore-order.test.ts builds a deeper tree by moving a subtree through Store.update.
   */
  private checkParent(id: string | null, project_id: string | null, data: Record<string, string>, was?: string, countContents = false) {
    const parent = data.parent_id;
    if (!parent) return;
    if (id && parent === id) throw new HttpError(400, 'A component cannot live inside itself.');
    let depth = 1; let cur: string | undefined = parent;
    const seen = new Set<string>();
    while (cur) {
      if (id && cur === id) throw new HttpError(400, 'That would put it inside something it contains. Choose a different place.');
      if (seen.has(cur)) break;
      seen.add(cur);
      cur = this.parentOf(cur);
      depth++;
    }
    if (id && parent === (was || '')) return;
    const levels = depth + (id && countContents ? this.subtreeHeight(project_id, id) : 1) - 1;
    if (levels > MAX_DEPTH)
      throw new HttpError(400, `${id ? 'Moving it there' : 'Adding it there'} would nest components more than ${MAX_DEPTH} levels deep. Choose a place higher up in the structure.`);
  }

  create(input: { kind: string; project_id?: string | null; data?: Record<string, unknown>; status?: string; prov?: Record<string, 'user' | 'ai'>; flags?: Record<string, 'clarify' | 'undecided'>; actor?: string }): Entity {
    const def = kindDef(input.kind);
    if (!def) {
      const what = typeof input.kind === 'string' && input.kind ? `There is no record type called "${input.kind.slice(0, 40)}".` : 'No record type was given.';
      throw new HttpError(400, `${what} Use one of: ${Object.keys(KINDS).join(', ')}.`);
    }
    const project_id = input.kind === 'project' ? null : input.project_id ?? null;
    if (input.kind !== 'project') {
      if (!project_id) throw new HttpError(400, 'Nothing was created: it has no project. Send "project_id", the id of the project it belongs to (kaiju_list_projects shows the ids).');
      const p = this.db.prepare("SELECT id FROM entities WHERE id = ? AND kind = 'project'").get(project_id);
      if (!p) throw new HttpError(400, 'Nothing was created: that project was not found. It may have been deleted. Check "project_id" and try again.');
    }
    const data = this.cleanData(input.kind, input.data ?? {});
    this.checkRefs(project_id, input.kind, data);
    if (input.kind === 'part') this.checkParent(null, project_id, data);
    if (input.kind === 'page') this.checkElements(data);
    if (input.kind === 'qa') this.checkItems(data);
    if (input.kind === 'shot') this.checkFile(data);
    if (input.status !== undefined && input.status !== null && typeof input.status !== 'string')
      throw new HttpError(400, 'The status must be written as text, such as "Open". Nothing was created.');
    const status = input.status ?? def.statuses?.[0] ?? '';
    this.checkStatusAllowed(def.kind, status, false);
    const prov = { ...input.prov };
    // An issue given only a feature goes under that feature's component. Whoever wrote the feature wrote the component.
    if (input.kind === 'issue' && !data.part_id) {
      const part = this.componentOfFeature(project_id, data.feature_id);
      if (part) { data.part_id = part; if (prov.feature_id) prov.part_id = prov.feature_id; }
    }
    const id = randomUUID();
    const t = now();
    const title = data[def.titleField] ?? '';
    const sort = (this.db.prepare('SELECT COALESCE(MAX(sort),0)+1 AS n FROM entities WHERE project_id IS ? AND kind = ?').get(project_id, input.kind) as Row).n;
    // Keep the very first wording the user typed, separately from later edits
    if (input.kind === 'feature' && data.original_input === undefined && data.description) data.original_input = data.description;
    this.db.prepare('INSERT INTO entities (id,project_id,kind,status,title,data,prov,flags,approved,approved_at,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,NULL,NULL,?,?,?)')
      .run(id, project_id, input.kind, status, title, J(data), J(prov), J(input.flags ?? {}), sort, t, t);
    const e = this.get(id);
    this.log(project_id ?? id, id, input.kind, 'created', `Created ${def.label.toLowerCase()} "${title || 'Untitled'}"`, input.actor ?? 'You', undefined, e.data);
    return e;
  }

  update(id: string, patch: { data?: Record<string, unknown>; flags?: Record<string, 'clarify' | 'undecided' | null>; prov?: Record<string, 'user' | 'ai'>; actor?: string; ifUpdatedAt?: unknown; countContents?: boolean }): Entity {
    const e = this.get(id);
    // A screen that stayed open says which version it was changing, so it cannot write over a newer one unnoticed
    if (patch.ifUpdatedAt !== undefined && patch.ifUpdatedAt !== e.updated_at)
      throw new HttpError(409, 'This was changed somewhere else after you opened it, so nothing was saved. Reload the page, then make your change again.', { changed: true, entity: e });
    const def = KINDS[e.kind];
    const before = { ...e.data };
    const incoming = this.cleanData(e.kind, patch.data ?? {});
    // The user's original words are written once and never replaced
    if (e.kind === 'feature' && e.data.original_input) delete incoming.original_input;
    const data = { ...e.data, ...incoming };
    this.checkRefs(e.project_id, e.kind, data);
    if (e.kind === 'part') this.checkParent(e.id, e.project_id, data, e.data.parent_id, patch.countContents);
    if (e.kind === 'page') this.checkElements(data);
    if (e.kind === 'qa') this.checkItems(data);
    if (e.kind === 'shot') this.checkFile(data);
    // A caller may send a field back unchanged, so who wrote one changes only when its value does, or when the caller says so
    const prov = { ...e.prov };
    for (const k of Object.keys(incoming)) {
      const said = patch.prov?.[k];
      if (said) prov[k] = said;
      else if ((before[k] ?? '') !== data[k]) prov[k] = 'user';
    }
    // As on create. An edit of something else leaves the component empty while the one it had can still be restored.
    const edited = Object.keys(incoming);
    if (e.kind === 'issue' && !data.part_id) {
      const part = this.componentOfFeature(e.project_id, data.feature_id);
      if (part && (data.feature_id !== before.feature_id || !this.componentWaiting(e.project_id!, id))) {
        data.part_id = part;
        if (prov.feature_id) prov.part_id = prov.feature_id; else delete prov.part_id;
        if (!edited.includes('part_id')) edited.push('part_id');
      }
    }
    const flags = { ...e.flags };
    for (const [k, v] of Object.entries(patch.flags ?? {})) { if (v) flags[k] = v; else delete flags[k]; }
    const title = data[def.titleField] ?? '';
    // Later than the version it replaces, even within the same millisecond, so the two can be told apart
    const last = Date.parse(e.updated_at);
    const at = new Date(Math.max(Date.now(), Number.isFinite(last) ? last + 1 : 0)).toISOString();
    // The record, the Trash entries that stop waiting for an old value and the history line are saved together or not at all.
    this.atomic(() => {
      this.db.prepare('UPDATE entities SET data=?, prov=?, flags=?, title=?, updated_at=? WHERE id=?').run(J(data), J(prov), J(flags), title, at, id);
      const rechosen = def.fields.filter((f) => f.type === 'ref' && (before[f.key] ?? '') !== (data[f.key] ?? '')).map((f) => f.key);
      if (rechosen.length) this.stopWaiting(e.project_id!, id, rechosen);
      // Autosaving a design would flood the history, so the elements of a page are not logged one save at a time.
      const changed = edited.filter((k) => (before[k] ?? '') !== (data[k] ?? '') && !(e.kind === 'page' && (k === 'elements' || k === 'width' || k === 'height' || k === 'surface' || k === 'samples')) && !(e.kind === 'qa' && (k === 'items' || k === 'runs')));
      if (changed.length) {
        const labels = changed.map((k) => def.fields.find((f) => f.key === k)?.label ?? k).join(', ');
        const note = e.approved ? ' (approved version kept until you approve the change)' : '';
        this.log(e.project_id ?? id, id, e.kind, 'edited', `Edited ${def.label.toLowerCase()} "${title}": ${labels}${note}`, patch.actor ?? 'You', before, data);
      }
    });
    return this.get(id);
  }

  /**
   * The owner keeps one field Claude wrote as their own: only who wrote it changes, never the text. `ifUpdatedAt` is the
   * version the owner was reading, so text they have not seen cannot become theirs. Only the owner's route calls this.
   */
  keepAsMine(id: string, field: unknown, ifUpdatedAt: unknown): Entity {
    const e = this.get(id);
    if (ifUpdatedAt !== e.updated_at)
      throw new HttpError(409, 'This was changed somewhere else after you opened it, so nothing was changed. Reload the page, read the text again, then press Keep as mine.', { changed: true, entity: e });
    const def = KINDS[e.kind];
    const f = def.fields.find((x) => x.key === field && !x.hidden);
    if (!f || e.prov[f.key] !== 'ai' || !(e.data[f.key] ?? '').trim())
      throw new HttpError(409, 'There is no text written by Claude in that field, so nothing was changed. Reload the page to see how it is now.');
    const last = Date.parse(e.updated_at);
    const at = new Date(Math.max(Date.now(), Number.isFinite(last) ? last + 1 : 0)).toISOString();
    this.atomic(() => {
      this.db.prepare('UPDATE entities SET prov=?, updated_at=? WHERE id=?').run(J({ ...e.prov, [f.key]: 'user' }), at, id);
      this.log(e.project_id ?? id, id, e.kind, 'edited', `Kept Claude's text as your own in ${def.label.toLowerCase()} "${e.title || 'Untitled'}": ${f.label}`);
    });
    return this.get(id);
  }

  /** Claude Code may only fill empty fields or fields Claude wrote itself, and never touch approved records. */
  assertAiMayEdit(id: string, keys: string[]) {
    const e = this.get(id);
    if (e.approved) throw new HttpError(409, `"${e.title}" has been approved, so Claude cannot change it. Make the change in the app.`);
    // A field is Claude's if Claude wrote it, or if Claude created this record and nobody has edited the field since
    // (an edit by the owner always marks the field as theirs). That lets Claude fix its own placement mistakes.
    const creator = (this.db.prepare("SELECT actor FROM history WHERE entity_id = ? AND action = 'created' ORDER BY at LIMIT 1").get(id) as { actor: string } | undefined)?.actor ?? '';
    const claudeCreated = /^Claude/.test(creator);
    // The names come from the request, so only the record's own text counts: "constructor" or "toString" is just an unknown name.
    const hasText = (k: string) => Object.hasOwn(e.data, k) && typeof e.data[k] === 'string' && e.data[k].trim() !== '';
    const blocked = keys.filter((k) => hasText(k) && e.prov[k] !== 'ai' && !(claudeCreated && e.prov[k] === undefined));
    if (blocked.length) throw new HttpError(409, `These fields contain text you wrote, so Claude cannot overwrite them: ${blocked.map((k) => KINDS[e.kind].fields.find((f) => f.key === k)?.label ?? k).join(', ')}.`, { protectedFields: blocked });
  }

  /**
   * A "Needs clarification" or "Not decided" mark is the owner's own note, so drafts and manager tokens may add a mark
   * to an unmarked field but may not clear or change one that is there. Refused before anything is written.
   */
  assertAiMayFlag(id: string, flags: unknown) {
    if (flags === undefined || flags === null || typeof flags !== 'object') return;
    const e = this.get(id);
    const blocked = Object.entries(flags).filter(([k, v]) => Object.hasOwn(e.flags, k) && (v || null) !== e.flags[k]).map(([k]) => k);
    if (!blocked.length) return;
    const names = blocked.map((k) => `${KINDS[e.kind].fields.find((f) => f.key === k)?.label ?? k} (${e.flags[k] === 'clarify' ? 'Needs clarification' : 'Not decided'})`).join(', ');
    throw new HttpError(409, `Nothing was changed. These fields carry your "Needs clarification" or "Not decided" mark, and only you (or an "admin" or "full" token) can clear or change it, in the app: ${names}.`, { protectedFlags: blocked });
  }

  private checkStatusAllowed(kind: string, status: string, hasApproval: boolean) {
    const def = KINDS[kind];
    if (!def.statuses) return;
    if (!def.statuses.includes(status)) throw new HttpError(400, notAStatus(def, status));
    if (kind === 'feature' && FEATURE_NEEDS_APPROVAL.includes(status) && !hasApproval)
      throw new HttpError(409, `A feature cannot be "${status}" until it is approved.`);
    if (kind === 'decision' && status === 'Approved' && !hasApproval)
      throw new HttpError(409, 'Use "Approve" to approve a decision.');
    if (kind === 'brief' && status === 'Approved' && !hasApproval)
      throw new HttpError(409, 'Use "Approve" to approve a brief.');
  }

  /** Refuses to act on a record that changed after the version the caller read (`ifUpdatedAt`, optional). */
  private checkSeen(e: Entity, ifUpdatedAt: unknown) {
    if (ifUpdatedAt !== undefined && ifUpdatedAt !== e.updated_at)
      throw new HttpError(409, 'This was changed somewhere else after it was shown to you, so nothing was changed. Read the newer text, then try again.', { changed: true, entity: e });
  }

  /**
   * Build order: a feature that becomes Approved or Planned goes to the end of the list. One that already is either stays
   * where it is. Call it inside the atomic block that writes the new status, with `e` as it was before.
   */
  private joinBuildOrderEnd(e: Entity, newStatus: string) {
    const next = ['Approved', 'Planned'];
    if (!buildOrderIsOn(this.db) || e.kind !== 'feature' || next.includes(e.status) || !next.includes(newStatus)) return;
    this.db.prepare('UPDATE entities SET sort=(SELECT COALESCE(MAX(sort),0)+1 FROM entities WHERE project_id IS ? AND kind = ?) WHERE id=?').run(e.project_id, e.kind, e.id);
  }

  setStatus(id: string, status: string, confirmed = false, actor = 'You', note = '', ifUpdatedAt?: unknown): Entity {
    const e = this.get(id);
    this.checkSeen(e, ifUpdatedAt);
    const def = KINDS[e.kind];
    if (e.kind === 'feature' || e.kind === 'decision' || e.kind === 'brief') this.checkStatusAllowed(e.kind, status, !!e.approved);
    else if (!def.statuses?.includes(status)) throw new HttpError(400, notAStatus(def, status));
    if (status === 'Completed' && !confirmed)
      throw new HttpError(409, 'Marking something as Completed needs your confirmation, so nothing was changed. In the app, confirm when it asks. From Claude Code, send "confirmed": true, or a "note" that says what you saw.', { needsConfirmation: true });
    if (e.status === status) return e;
    // The new status, its history line and the reason comment are saved together or not at all.
    this.atomic(() => {
      this.db.prepare('UPDATE entities SET status=?, updated_at=? WHERE id=?').run(status, now(), id);
      this.joinBuildOrderEnd(e, status);
      this.log(e.project_id ?? id, id, e.kind, status === 'Completed' ? 'completed' : 'status', statusHistoryLine(def.label, e.title, e.status, status, note), actor);
      if (note) this.addComment(id, statusSentence(e.status, status, note), actor);
    });
    return this.get(id);
  }

  /**
   * The only way something becomes approved. Keeps the previous approved version. `ifUpdatedAt` is the version the owner
   * was reading, so text they have not seen cannot be approved.
   */
  approve(id: string, actor = 'You', ifUpdatedAt?: unknown): Entity {
    const e = this.get(id);
    if (ifUpdatedAt !== undefined && ifUpdatedAt !== e.updated_at)
      throw new HttpError(409, 'This was changed somewhere else after it was shown to you, so nothing was approved. Read the newer text, then press Approve again.', { changed: true, entity: e });
    const def = KINDS[e.kind];
    if (!def.approvable) throw new HttpError(400, `${def.label}s cannot be approved. ${def.label}s need no approval. Only ${approvableKindsText()} can be approved.`);
    if (!e.title.trim()) throw new HttpError(409, 'Give it a name before approving.');
    const t = now();
    let status = e.status;
    // A paused feature stays paused: approving says the text is right, not that the work should start again.
    if (e.kind === 'feature' && status !== 'On hold' && !FEATURE_NEEDS_APPROVAL.includes(status)) status = 'Approved';
    if ((e.kind === 'decision' || e.kind === 'brief')) status = 'Approved';
    const by = this.actorName(actor);
    // The earlier version, the approval and its history line are saved together or not at all.
    this.atomic(() => {
      if (e.approved) this.db.prepare('INSERT INTO revisions (id,entity_id,approved_at,data) VALUES (?,?,?,?)').run(randomUUID(), id, e.approved_at, J(e.approved));
      this.db.prepare('UPDATE entities SET approved=?, approved_at=?, status=?, updated_at=? WHERE id=?').run(J(e.data), t, status, t, id);
      this.joinBuildOrderEnd(e, status);
      this.log(e.project_id ?? id, id, e.kind, 'approved', `${by} approved ${def.label.toLowerCase()} "${e.title}"`, by, e.approved, e.data);
    });
    return this.get(id);
  }

  /**
   * Saying No to an edit of an approved record: its text goes back to the approved version. The status, the approval and
   * the earlier approved versions stay as they are. The turned-down text is kept in the history entry ("before"), where
   * turnedDown() finds it again. The text and its history entry are saved together or not at all.
   */
  turnDownEdit(id: string, actor = 'You', ifUpdatedAt?: unknown): { entity: Entity; turned_down: Record<string, string> } {
    const e = this.get(id);
    this.checkSeen(e, ifUpdatedAt);
    const def = KINDS[e.kind];
    if (!e.approved) throw new HttpError(409, 'This has never been approved, so there is no approved version to go back to. Nothing was changed.');
    const approved = e.approved;
    const changed = Object.keys({ ...e.data, ...approved }).filter((k) => (e.data[k] ?? '') !== (approved[k] ?? ''));
    if (!changed.length) throw new HttpError(409, 'Nothing was changed since it was approved, so there is no edit to turn down.');
    const data = { ...approved };
    const keptEdit = 'The approved version points to something that is no longer in this project, so the edit was kept. Open it, choose again, then approve or edit it.';
    try {
      this.checkRefs(e.project_id, e.kind, data);
      if (e.kind === 'shot') this.checkFile(data);
    } catch (err) { if (err instanceof HttpError) throw new HttpError(409, keptEdit); throw err; }
    if (e.kind === 'part' && data.parent_id && data.parent_id !== e.data.parent_id && this.wouldLoop(e.id, data.parent_id))
      throw new HttpError(409, 'The approved version puts this component inside something it now contains, so the edit was kept. Move it first, then try again.');
    const title = data[def.titleField] ?? '';
    const last = Date.parse(e.updated_at);
    const at = new Date(Math.max(Date.now(), Number.isFinite(last) ? last + 1 : 0)).toISOString();
    const labels = changed.map((k) => def.fields.find((f) => f.key === k)?.label ?? k).join(', ');
    this.atomic(() => {
      this.db.prepare('UPDATE entities SET data=?, title=?, updated_at=? WHERE id=?').run(J(data), title, at, id);
      const rechosen = def.fields.filter((f) => f.type === 'ref' && (e.data[f.key] ?? '') !== (data[f.key] ?? '')).map((f) => f.key);
      if (rechosen.length) this.stopWaiting(e.project_id!, id, rechosen);
      this.log(e.project_id ?? id, id, e.kind, 'edited', `${TURNED_DOWN} ${def.label.toLowerCase()} "${title || 'Untitled'}": ${labels}. The approved version is back, and the turned-down text is kept on its page.`, actor, e.data, data);
    });
    return { entity: this.get(id), turned_down: e.data };
  }

  /** The edits turned down with turnDownEdit, newest first: when, by whom, and the whole text that was turned down. */
  turnedDown(id: string): { id: string; at: string; actor: string; data: Record<string, string> }[] {
    this.get(id);
    const rows = this.db.prepare("SELECT id, at, actor, before FROM history WHERE entity_id = ? AND action = 'edited' AND substr(summary, 1, ?) = ? AND before IS NOT NULL ORDER BY at DESC, rowid DESC")
      .all(id, TURNED_DOWN.length, TURNED_DOWN) as { id: string; at: string; actor: string; before: string }[];
    return rows.map((r) => ({ id: r.id, at: r.at, actor: r.actor, data: JSON.parse(r.before) }));
  }

  revisions(id: string) {
    return this.db.prepare('SELECT * FROM revisions WHERE entity_id = ? ORDER BY approved_at DESC').all(id).map((r: Row) => ({ ...r, data: JSON.parse(r.data) }));
  }

  /** Records that point at this one, so deletion never leaves broken references. */
  referencedBy(id: string): { id: string; kind: string; title: string; field: string }[] {
    const e = this.get(id);
    const out: { id: string; kind: string; title: string; field: string }[] = [];
    for (const o of this.list({ project_id: e.kind === 'project' ? e.id : e.project_id ?? undefined })) {
      if (o.id === id) continue;
      for (const f of KINDS[o.kind].fields) if (f.type === 'ref' && o.data[f.key] === id) out.push({ id: o.id, kind: o.kind, title: o.title, field: f.label });
    }
    return out;
  }

  /** Deletes a record after saving a snapshot of it (and what it touched) to the trash. Returns the trash id. */
  remove(id: string, force: boolean, actor = 'You', reason = '', ifUpdatedAt?: unknown): string {
    const e = this.get(id);
    this.checkSeen(e, ifUpdatedAt);
    const refs = e.kind === 'project' ? [] : this.referencedBy(id);
    if (refs.length && !force)
      throw new HttpError(409, 'Other records point to this one, so it was not deleted. Look at the records listed, change or remove what points here, then delete it again.', { references: refs });
    const raw = (table: string, where: string, ...args: string[]) => this.db.prepare(`SELECT * FROM ${table} WHERE ${where}`).all(...args) as Row[];
    const payload: TrashPayload = { entities: [], comments: [], revisions: [], links: [], affected: [] };
    const trashId = randomUUID();
    const tx = this.db;
    tx.exec('BEGIN');
    try {
      if (e.kind === 'project') {
        const ids = [id, ...this.list({ project_id: id }).map((x) => x.id)];
        payload.entities = [...raw('entities', 'id = ?', id), ...raw('entities', 'project_id = ?', id)];
        payload.comments = raw('comments', 'project_id = ?', id);
        payload.links = raw('links', 'project_id = ?', id);
        payload.revisions = ids.flatMap((x) => raw('revisions', 'entity_id = ?', x));
        payload.chat = raw('ai_messages', 'project_id = ? ORDER BY at, rowid', id);
        for (const x of ids) tx.prepare('DELETE FROM revisions WHERE entity_id = ?').run(x);
        tx.prepare('DELETE FROM entities WHERE project_id = ?').run(id);
        tx.prepare('DELETE FROM links WHERE project_id = ?').run(id);
        tx.prepare('DELETE FROM ai_messages WHERE project_id = ?').run(id);
        tx.prepare('DELETE FROM chat_marks WHERE project_id = ?').run(id); // marks are not in the snapshot: a restored message shows Read or Sent
        tx.prepare('DELETE FROM comments WHERE project_id = ?').run(id);
        tx.prepare('DELETE FROM team_reports WHERE project_id = ?').run(id); // a copy the build loop sends again, so not in the snapshot
        tx.prepare('DELETE FROM loop_usage WHERE project_id = ?').run(id); // the same
        tx.prepare('DELETE FROM team_activity WHERE project_id = ?').run(id); // the same
      } else {
        payload.entities = raw('entities', 'id = ?', id);
        payload.comments = raw('comments', 'entity_id = ?', id);
        payload.revisions = raw('revisions', 'entity_id = ?', id);
        payload.links = raw('links', 'from_id = ? OR to_id = ?', id, id);
        for (const ref of refs) {
          const o = this.get(ref.id);
          const f = KINDS[o.kind].fields.find((x) => x.label === ref.field)!;
          payload.affected.push({ id: o.id, key: f.key, value: id });
          const data = { ...o.data, [f.key]: '' };
          tx.prepare('UPDATE entities SET data=?, updated_at=? WHERE id=?').run(J(data), now(), o.id);
        }
        tx.prepare('DELETE FROM links WHERE from_id = ? OR to_id = ?').run(id, id);
        tx.prepare('DELETE FROM revisions WHERE entity_id = ?').run(id);
        tx.prepare('DELETE FROM chat_marks WHERE comment_id IN (SELECT id FROM comments WHERE entity_id = ?)').run(id);
        tx.prepare('DELETE FROM comments WHERE entity_id = ?').run(id);
      }
      this.putInTrash(trashId, id, e.kind, e.title, e.kind === 'project' ? id : e.project_id, actor, reason, payload);
      tx.prepare('DELETE FROM entities WHERE id = ?').run(id);
      tx.exec('COMMIT');
    } catch (err) { tx.exec('ROLLBACK'); throw err; }
    this.log(e.project_id ?? id, null, e.kind, 'deleted', `Deleted ${KINDS[e.kind].label.toLowerCase()} "${e.title}"${reason ? ` (reason: ${reason})` : ''}. It can be restored from the trash.`, actor, e.data);
    return trashId;
  }

  // ---------- trash ----------
  private putInTrash(trashId: string, entityId: string, kind: string, title: string, projectId: string | null, actor: string, reason: string, payload: TrashPayload) {
    this.db.prepare('INSERT INTO trash (id,entity_id,kind,title,project_id,deleted_at,deleted_by,reason,payload) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(trashId, entityId, kind, title, projectId, now(), actor, reason, J(payload));
  }

  /** The name of a record as the trash shows it, for a removed comment or relationship that belonged to it. */
  private nameOf(id: string): string {
    const r = this.db.prepare('SELECT title FROM entities WHERE id = ?').get(id) as { title: string } | undefined;
    return `"${r?.title.trim() || 'Untitled'}"`;
  }

  /**
   * A restored comment or relationship must never point at nothing. Says, in plain words, why it cannot come back yet:
   * what it belonged to is in the trash (restore that first), or was deleted for good.
   */
  private needRecord(id: string, what: string) {
    if (this.db.prepare('SELECT 1 FROM entities WHERE id = ?').get(id)) return;
    const gone = this.db.prepare("SELECT kind, title FROM trash WHERE entity_id = ? AND kind NOT IN ('comment','link','chat') AND restored_at IS NULL ORDER BY deleted_at DESC LIMIT 1").get(id) as Row | undefined;
    if (gone) throw new HttpError(409, `The ${KINDS[gone.kind]?.label.toLowerCase() ?? 'record'} "${gone.title.trim() || 'Untitled'}" is in the trash. Restore it first, then this ${what}.`);
    throw new HttpError(409, `What this ${what} belonged to was deleted for good, so it cannot be restored. You can delete it from the trash.`);
  }

  trash(project_id?: string) {
    // A removed comment's whole text comes from its payload; nothing else needs the (possibly large) payload here.
    const cols = "id, entity_id, kind, title, project_id, deleted_at, deleted_by, reason, restored_at, CASE WHEN kind = 'comment' THEN payload END AS comment_payload";
    const rows = (project_id
      ? this.db.prepare(`SELECT ${cols} FROM trash WHERE project_id = ? ORDER BY deleted_at DESC`).all(project_id)
      : this.db.prepare(`SELECT ${cols} FROM trash ORDER BY deleted_at DESC`).all()) as Row[];
    for (const r of rows) {
      const raw = r.comment_payload as string | null;
      delete r.comment_payload;
      if (!raw) continue;
      try {
        const body = (JSON.parse(raw) as TrashPayload).comments?.[0]?.body;
        if (typeof body === 'string') r.full_text = body;
      } catch { /* an unreadable payload just has no extra text; the title still shows */ }
    }
    return rows.filter((r) => !r.restored_at);
  }

  /**
   * Keeps a connection that cannot be made yet in the trash entry of the record it is waiting for, so that restoring
   * that record makes it. If the record was deleted for good there is nothing to wait for, and the connection is dropped.
   */
  private waitFor(id: string, keep: (payload: TrashPayload) => void): boolean {
    const t = this.db.prepare("SELECT id, payload FROM trash WHERE entity_id = ? AND kind NOT IN ('comment','link','chat') AND restored_at IS NULL ORDER BY deleted_at DESC LIMIT 1").get(id) as { id: string; payload: string } | undefined;
    if (!t) return false;
    const payload = JSON.parse(t.payload) as TrashPayload;
    keep(payload);
    this.db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(J(payload), t.id);
    return true;
  }

  private waitForReference(missing: string, a: TrashPayload['affected'][number]): boolean {
    return this.waitFor(missing, (p) => { p.affected = [...p.affected.filter((x) => x.id !== a.id || x.key !== a.key), a]; });
  }

  /** A record as a person knows it, such as `task "Add login"`, whether it is here or in the trash. */
  private called(id: string): string {
    const r = (this.db.prepare('SELECT kind, title FROM entities WHERE id = ?').get(id)
      ?? this.db.prepare("SELECT kind, title FROM trash WHERE entity_id = ? AND kind NOT IN ('comment','link','chat') AND restored_at IS NULL ORDER BY deleted_at DESC LIMIT 1").get(id)) as Row | undefined;
    return `${KINDS[r?.kind]?.label.toLowerCase() ?? 'record'} "${r?.title?.trim() || 'Untitled'}"`;
  }

  /** What a field is called on the screen, for a sentence about a reference that is waiting. */
  private fieldName(kind: string | undefined, key: string): string {
    return KINDS[kind ?? '']?.fields.find((f) => f.key === key)?.label ?? key;
  }

  /** Forgets older values waiting to be put back into these references, because a newer value is known. */
  private stopWaiting(project_id: string, id: string, keys: string[]) {
    const rows = this.db.prepare("SELECT id, payload FROM trash WHERE project_id = ? AND kind NOT IN ('project','comment','link','chat') AND restored_at IS NULL AND instr(payload, ?) > 0").all(project_id, id) as { id: string; payload: string }[];
    for (const t of rows) {
      const payload = JSON.parse(t.payload) as TrashPayload;
      const still = payload.affected.filter((a) => a.id !== id || !keys.includes(a.key));
      if (still.length < payload.affected.length) this.db.prepare('UPDATE trash SET payload = ? WHERE id = ?').run(J({ ...payload, affected: still }), t.id);
    }
  }

  /**
   * Puts a deleted record back with its comments, revisions, relationships, the references that pointed at it and, for a
   * project, its assistant chat. A relationship or reference whose other record is still in the trash waits there, and
   * the returned record then has `waiting`: one plain sentence for each, naming the record that has to be restored.
   */
  restore(trashId: string, actor = 'You'): Entity & { waiting?: string[] } {
    const t = this.db.prepare('SELECT * FROM trash WHERE id = ?').get(trashId) as Row | undefined;
    if (!t) throw new HttpError(404, 'That item is not in the trash.');
    if (t.restored_at) throw new HttpError(409, 'That item was already restored.');
    const payload = JSON.parse(t.payload) as TrashPayload;
    if (t.kind === 'comment' || t.kind === 'link') return this.restoreOne(t, payload, actor);
    if (t.kind === 'chat') return this.restoreChat(t, payload, actor);
    if (this.db.prepare('SELECT 1 FROM entities WHERE id = ?').get(t.entity_id)) throw new HttpError(409, `The ${this.called(t.entity_id)} is already back, so there is nothing to restore. You can delete this entry from the trash.`);
    if (t.kind !== 'project' && t.project_id && !this.db.prepare("SELECT 1 FROM entities WHERE id = ? AND kind = 'project'").get(t.project_id))
      throw new HttpError(409, 'Its project was deleted too. Restore the project first.');
    const exists = (id: string) => !!this.db.prepare('SELECT 1 FROM entities WHERE id = ?').get(id);
    const waiting = new Set<string>();
    this.db.exec('BEGIN');
    try {
      // references saved on the restored records themselves that have to wait: newer than anything else waiting for that field
      const ownWaiting = new Set<string>();
      for (const r of payload.entities) {
        // references to things that are not here now are cleared, so the restored record never points at nothing
        const data = JSON.parse(r.data) as Record<string, string>;
        for (const f of KINDS[r.kind]?.fields ?? []) if (f.type === 'ref' && data[f.key] && data[f.key] !== r.id && !exists(data[f.key]) && !payload.entities.some((x) => x.id === data[f.key])) {
          this.stopWaiting(r.project_id, r.id, [f.key]);
          if (this.waitForReference(data[f.key], { id: r.id, key: f.key, value: data[f.key] }))
            waiting.add(`Its "${f.label}" is empty for now. It comes back once the ${this.called(data[f.key])} is restored.`);
          ownWaiting.add(`${r.id} ${f.key}`);
          data[f.key] = '';
        }
        this.db.prepare('INSERT INTO entities (id,project_id,kind,status,title,data,prov,flags,approved,approved_at,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(r.id, r.project_id, r.kind, r.status, r.title, J(data), r.prov, r.flags, r.approved, r.approved_at, r.sort, r.created_at, now());
      }
      for (const c of payload.comments) this.putCommentBack(c);
      for (const v of payload.revisions) this.db.prepare('INSERT INTO revisions (id,entity_id,approved_at,data) VALUES (?,?,?,?)').run(v.id, v.entity_id, v.approved_at, v.data);
      for (const l of payload.links) {
        const missing = [l.from_id, l.to_id].find((x) => !exists(x));
        if (missing) { if (this.waitFor(missing, (p) => { p.links.push(l); })) waiting.add(`Its relationship with the ${this.called(missing)} comes back once that is restored.`); }
        else this.db.prepare('INSERT OR IGNORE INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(l.id, l.project_id, l.from_id, l.to_id, l.type, l.confirmed, l.source, l.note, l.created_at);
      }
      for (const m of payload.chat ?? []) this.db.prepare('INSERT INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)').run(m.id, m.project_id, m.role, m.content, m.at);
      for (const a of payload.affected) {
        if (ownWaiting.has(`${a.id} ${a.key}`)) continue;
        const missing = [a.id, a.value].find((x) => !exists(x));
        if (missing) {
          if (this.waitForReference(missing, a)) waiting.add(`The "${this.fieldName(this.kindOf(a.id), a.key)}" link from the ${this.called(a.id)} to the ${this.called(a.value)} comes back once the ${this.called(missing)} is restored.`);
          continue;
        }
        const data = JSON.parse((this.db.prepare('SELECT data FROM entities WHERE id = ?').get(a.id) as { data: string }).data) as Record<string, string>;
        if (data[a.key]) continue; // something else was chosen since
        // components may have been moved since: never put one inside itself. The depth limit does not apply here, because
        // undoing a delete has to give back the tree as it was.
        if (a.key === 'parent_id' && this.wouldLoop(a.id, a.value)) continue;
        data[a.key] = a.value;
        this.db.prepare('UPDATE entities SET data=?, updated_at=? WHERE id=?').run(J(data), now(), a.id);
      }
      this.db.prepare('UPDATE trash SET restored_at = ? WHERE id = ?').run(now(), trashId);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    const back = this.get(t.entity_id);
    this.log(back.project_id ?? back.id, back.id, back.kind, 'restored', `Restored ${KINDS[back.kind].label.toLowerCase()} "${back.title}" from the trash`, actor);
    return waiting.size ? { ...back, waiting: [...waiting] } : back;
  }

  /** The kind of a record that is here or in the trash. */
  private kindOf(id: string): string | undefined {
    const r = (this.db.prepare('SELECT kind FROM entities WHERE id = ?').get(id)
      ?? this.db.prepare("SELECT kind FROM trash WHERE entity_id = ? AND kind NOT IN ('comment','link','chat') AND restored_at IS NULL ORDER BY deleted_at DESC LIMIT 1").get(id)) as Row | undefined;
    return r?.kind;
  }

  /** Puts back a single removed comment or relationship. Returns the record it belongs to (for a relationship, its first end). */
  private restoreOne(t: Row, payload: TrashPayload, actor: string): Entity {
    if (t.project_id && !this.db.prepare("SELECT 1 FROM entities WHERE id = ? AND kind = 'project'").get(t.project_id))
      throw new HttpError(409, 'Its project was deleted too. Restore the project first.');
    const comment = t.kind === 'comment';
    const row = comment ? payload.comments[0] : payload.links[0];
    if (!row) throw new HttpError(409, 'This entry in the trash is damaged, so it cannot be restored. You can delete it from the trash.');
    if (comment) {
      if (this.db.prepare('SELECT 1 FROM comments WHERE id = ?').get(row.id)) throw new HttpError(409, 'That comment is back already. Nothing was changed.');
      this.needRecord(row.entity_id, 'comment');
    } else {
      if (this.db.prepare('SELECT 1 FROM links WHERE id = ?').get(row.id)) throw new HttpError(409, 'That relationship is back already. Nothing was changed.');
      this.needRecord(row.from_id, 'relationship');
      this.needRecord(row.to_id, 'relationship');
      if (this.db.prepare('SELECT 1 FROM links WHERE from_id = ? AND to_id = ? AND type = ?').get(row.from_id, row.to_id, row.type))
        throw new HttpError(409, 'That relationship has been added again, so there is nothing to restore. You can delete this entry from the trash.');
    }
    this.db.exec('BEGIN');
    try {
      if (comment) this.putCommentBack(row);
      else this.db.prepare('INSERT INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(row.id, row.project_id, row.from_id, row.to_id, row.type, row.confirmed, row.source, row.note, row.created_at);
      this.db.prepare('UPDATE trash SET restored_at = ? WHERE id = ?').run(now(), t.id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    const back = this.get(comment ? row.entity_id : row.from_id);
    if (comment) this.log(row.project_id, back.id, back.kind, 'restored', `Restored a comment by ${row.author} on ${KINDS[back.kind].label.toLowerCase()} "${back.title}" from the trash`, actor);
    else this.log(row.project_id, row.id, 'link', 'restored', `Restored the relationship ${t.title} from the trash`, actor);
    return back;
  }

  // ---------- Planning assistant conversation ----------
  /**
   * Clears a project's Planning assistant conversation by moving all its messages into one trash entry, in one
   * transaction. Returns the trash id, or null when there was nothing to clear. The entry's title names no message:
   * tokens that may not read the conversation can read the trash list.
   */
  clearChat(project_id: string, actor = 'You'): string | null {
    const trashId = randomUUID();
    let n = 0;
    this.db.exec('BEGIN');
    try {
      const chat = this.db.prepare('SELECT * FROM ai_messages WHERE project_id = ? ORDER BY at, rowid').all(project_id) as Row[];
      n = chat.length;
      if (n) {
        this.putInTrash(trashId, project_id, 'chat', `Planning assistant conversation, ${n} message${n === 1 ? '' : 's'}`, project_id, this.actorName(actor), '', { entities: [], comments: [], revisions: [], links: [], affected: [], chat });
        this.db.prepare('DELETE FROM ai_messages WHERE project_id = ?').run(project_id);
      }
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    // Not written to the history here: a token's clearing gets its one plain line from app.ts, as before.
    return n ? trashId : null;
  }

  /** Puts a cleared conversation back. Its messages keep their times, so they sit in order among any newer ones. */
  private restoreChat(t: Row, payload: TrashPayload, actor: string): Entity {
    this.needRecord(t.project_id, 'conversation');
    const chat = payload.chat ?? [];
    this.db.exec('BEGIN');
    try {
      const ins = this.db.prepare('INSERT OR IGNORE INTO ai_messages (id,project_id,role,content,at) VALUES (?,?,?,?,?)');
      for (const m of chat) ins.run(m.id, t.project_id, m.role, m.content, m.at);
      this.db.prepare('UPDATE trash SET restored_at = ? WHERE id = ?').run(now(), t.id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    const back = this.get(t.project_id);
    this.log(back.id, null, null, 'restored', `Restored the Planning assistant conversation (${chat.length} message${chat.length === 1 ? '' : 's'}) from the trash`, actor);
    return back;
  }

  purgeTrash(trashId?: string) {
    if (trashId) this.db.prepare('DELETE FROM trash WHERE id = ?').run(trashId); else this.db.prepare('DELETE FROM trash').run();
  }

  // ---------- comments ----------
  /** A comment's text as it is saved: trimmed, not empty, at most 4000 characters. */
  private commentText(body: string): string {
    const text = body.trim();
    if (!text) throw new HttpError(400, 'Write something first.');
    if (text.length > 4000) throw new HttpError(400, 'Comments can be at most 4000 characters. Shorten it, or split it into two comments.');
    return text;
  }
  /** Writes a comment back as it was (from the trash), with the token that wrote it and when it was corrected. */
  private putCommentBack(c: Row) {
    this.db.prepare('INSERT INTO comments (id,entity_id,project_id,author,body,at,token_id,edited_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(c.id, c.entity_id, c.project_id, c.author, c.body, c.at, c.token_id ?? null, c.edited_at ?? null);
  }
  /** Adds a comment. When an access token makes the request, its id is kept on the comment (never shown). */
  addComment(entity_id: string, body: string, author = 'You') {
    const e = this.get(entity_id);
    const text = this.commentText(body);
    const pid = e.kind === 'project' ? e.id : e.project_id!;
    const id = randomUUID(); const at = now();
    this.db.prepare('INSERT INTO comments (id,entity_id,project_id,author,body,at,token_id) VALUES (?,?,?,?,?,?,?)').run(id, entity_id, pid, author, text, at, attribution.getStore()?.tokenId ?? null);
    this.log(pid, entity_id, e.kind, 'commented', `${author} commented on ${KINDS[e.kind].label.toLowerCase()} "${e.title}"`, author);
    return { id, entity_id, project_id: pid, author, body: text, at };
  }
  /** The comments on a record, oldest first. `edited_at` is there only on a corrected comment; the token id never is. */
  comments(entity_id: string): ShownComment[] {
    return (this.db.prepare('SELECT * FROM comments WHERE entity_id = ? ORDER BY at, rowid').all(entity_id) as unknown as CommentRow[]).map(shownComment);
  }
  /** One comment as saved, with the id of the token that wrote it (null for yours and for older ones), or undefined. */
  commentWithToken(id: string): CommentRow | undefined {
    const r = this.db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
    return r ? { ...(r as unknown as CommentRow) } : undefined;
  }
  /**
   * Replaces a comment's text and marks it as corrected. Whether the caller may do that is the route's decision.
   * The earlier text stays in the Change History: in the entry's sentence and as its "before".
   */
  editComment(id: string, body: string) {
    const r = this.commentWithToken(id);
    if (!r) throw new HttpError(404, COMMENT_NOT_FOUND);
    const text = this.commentText(body);
    if (text === r.body) return shownComment(r); // nothing to correct, so nothing is recorded
    const e = this.get(r.entity_id);
    const edited_at = now();
    return this.atomic(() => {
      this.db.prepare('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(text, edited_at, id);
      this.log(r.project_id, r.entity_id, e.kind, 'comment edited',
        `${this.actorName()} corrected its comment on ${KINDS[e.kind].label.toLowerCase()} "${e.title}". Earlier text: "${r.body}"`,
        'You', { comment_id: id, body: r.body }, { comment_id: id, body: text });
      return shownComment({ ...r, body: text, edited_at });
    });
  }
  /** Removes a comment after putting a copy of it in the trash. Returns the trash id. */
  removeComment(id: string, actor = 'You'): string {
    const r = this.db.prepare('SELECT * FROM comments WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, COMMENT_NOT_FOUND, NOT_FOUND_EXTRA);
    const text = String(r.body).replace(/\s+/g, ' ').trim();
    const short = text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text;
    const title = `"${short}" by ${r.author === 'You' ? 'you' : r.author} on ${this.nameOf(r.entity_id)}`;
    const trashId = randomUUID();
    this.db.exec('BEGIN');
    try {
      this.putInTrash(trashId, id, 'comment', title, r.project_id, this.actorName(actor), '', { entities: [], comments: [r], revisions: [], links: [], affected: [] });
      this.db.prepare('DELETE FROM chat_marks WHERE comment_id = ?').run(id);
      this.db.prepare('DELETE FROM comments WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    this.log(r.project_id, r.entity_id, null, 'comment removed', `Removed a comment by ${r.author}. It can be restored from the trash.`, actor);
    return trashId;
  }
  commentsFor(project_id: string) {
    const rows = this.db.prepare('SELECT entity_id, author, body, at FROM comments WHERE project_id = ? ORDER BY at, rowid').all(project_id) as { entity_id: string; author: string; body: string; at: string }[];
    const out: Record<string, { author: string; body: string; at: string }[]> = {};
    for (const r of rows) (out[r.entity_id] ??= []).push({ author: r.author, body: r.body, at: r.at });
    return out;
  }
  commentCounts(project_id: string): Record<string, number> {
    const rows = this.db.prepare('SELECT entity_id, COUNT(*) AS n FROM comments WHERE project_id = ? GROUP BY entity_id').all(project_id) as { entity_id: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.entity_id, r.n]));
  }

  // ---------- links ----------
  links(project_id: string): Link[] {
    return this.db.prepare('SELECT * FROM links WHERE project_id = ? ORDER BY created_at').all(project_id).map(toLink);
  }
  /**
   * The project's relationships as `links()` gives them, with `made_by_claude: true` added to the ones a token made (what the Dependencies page reads; the others are left exactly as `links()` gives them).
   * The author is not stored on the link, only in its first history line: a link counts as made by Claude only when a token saved it already confirmed ("Linked:"). A first line
   * of "Possible link:" never counts, even if the owner confirmed it later, and a link with no such line (an old one, or
   * an imported one) is never marked, because nothing says who made it.
   */
  linksWithAuthor(project_id: string): Link[] {
    const first = new Map<string, { summary: string; via: string | null }>();
    const rows = this.db.prepare("SELECT entity_id, summary, via FROM history WHERE project_id = ? AND kind = 'link' ORDER BY at, rowid").all(project_id) as { entity_id: string; summary: string; via: string | null }[];
    for (const h of rows) if (!first.has(h.entity_id)) first.set(h.entity_id, h);
    return this.links(project_id).map((l) => {
      const h = first.get(l.id);
      return h && h.via != null && h.summary.startsWith('Linked:') ? { ...l, made_by_claude: true } : l;
    });
  }
  addLink(input: { project_id: string; from_id: string; to_id: string; type: string; confirmed?: boolean; source?: 'user' | 'ai'; note?: string; actor?: string }): Link {
    // These three arrive straight from a request, so check them before anything is saved. 'phase_feature' is the app's own (roadmap).
    if (!isLinkType(input.type))
      throw new HttpError(400, `This relationship type is not known. Use "depends_on" (${LINK_TYPES.depends_on}) or "related" (${LINK_TYPES.related}).`);
    if (input.note != null && typeof input.note !== 'string')
      throw new HttpError(400, 'The note on a relationship must be text. Write it as text, or leave it out.');
    if (input.source != null && input.source !== 'user' && input.source !== 'ai')
      throw new HttpError(400, 'The source of a relationship must be "user" or "ai". Use one of those, or leave it out.');
    // Text such as "false" must never save a confirmed relationship by accident.
    if (input.confirmed != null && typeof input.confirmed !== 'boolean')
      throw new HttpError(400, 'Nothing was saved: "confirmed" must be true or false, without quotes. Send true if you are sure about this relationship, false to save it as a possible one, or leave it out (it is then saved as confirmed).');
    // A missing, empty or non-text id is a mistake in the request; only a well-formed id that names no record is a 404.
    for (const id of [input.from_id, input.to_id]) if (typeof id !== 'string' || !id.trim()) throw new HttpError(400, LINK_ENDS_NEEDED);
    const a = this.get(input.from_id); const b = this.get(input.to_id);
    if (a.project_id !== input.project_id || b.project_id !== input.project_id)
      throw new HttpError(400, 'Both records must be in the same project, so nothing was saved. Choose two records from this project.');
    if (input.from_id === input.to_id) throw new HttpError(400, 'Something cannot depend on itself, so nothing was saved. Choose two different records.');
    const dup = this.db.prepare('SELECT id FROM links WHERE from_id=? AND to_id=? AND type=?').get(input.from_id, input.to_id, input.type);
    if (dup) throw new HttpError(409, 'That relationship already exists, so nothing was saved. Open the existing one if you want to change it.');
    // Suggestions are never confirmed automatically
    const source = input.source ?? 'user';
    const confirmed = source === 'ai' ? false : input.confirmed ?? true;
    const id = randomUUID();
    this.db.prepare('INSERT INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, input.project_id, input.from_id, input.to_id, input.type, confirmed ? 1 : 0, source, input.note ?? '', now());
    this.log(input.project_id, id, 'link', 'link', `${confirmed ? 'Linked' : 'Possible link'}: "${a.title}" ↔ "${b.title}" (${input.type})`, input.actor ?? (source === 'ai' ? 'Claude (suggestion)' : 'You'));
    return toLink(this.db.prepare('SELECT * FROM links WHERE id=?').get(id) as Row);
  }
  confirmLink(id: string) {
    const r = this.db.prepare('SELECT * FROM links WHERE id=?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, RELATIONSHIP_NOT_FOUND, NOT_FOUND_EXTRA);
    this.db.prepare('UPDATE links SET confirmed=1 WHERE id=?').run(id);
    this.log(r.project_id, id, 'link', 'link', `${this.actorName()} confirmed a possible relationship`);
  }
  /** Removes a relationship after putting a copy of it in the trash. Returns the trash id. */
  removeLink(id: string, actor = 'You'): string {
    const r = this.db.prepare('SELECT * FROM links WHERE id=?').get(id) as Row | undefined;
    if (!r) throw new HttpError(404, RELATIONSHIP_NOT_FOUND, NOT_FOUND_EXTRA);
    const title = `${this.nameOf(r.from_id)} ${LINK_TYPES[r.type] ?? 'and'} ${this.nameOf(r.to_id)}`;
    const trashId = randomUUID();
    this.db.exec('BEGIN');
    try {
      this.putInTrash(trashId, id, 'link', title, r.project_id, this.actorName(actor), '', { entities: [], comments: [], revisions: [], links: [r], affected: [] });
      this.db.prepare('DELETE FROM links WHERE id=?').run(id);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    this.log(r.project_id, id, 'link', 'link', `Removed the relationship ${title}. It can be restored from the trash.`, actor);
    return trashId;
  }

  // ---------- ordering ----------
  /** All or nothing: if one of the ids is not a record any more, no position changes. */
  reorder(ids: string[]) {
    const st = this.db.prepare('UPDATE entities SET sort=? WHERE id=?');
    this.db.exec('BEGIN');
    try {
      ids.forEach((id, i) => {
        if (!st.run(i + 1, id).changes) throw new HttpError(400, 'Some of these items no longer exist. Reload the page and try again.');
      });
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }

  // ---------- what needs the owner ----------
  /** What waits for the owner's answer. The one rule behind Needs you (attention) and the Dashboard (summary). */
  private decisionsAndQuestions(records: Entity[]): AttentionRow[] {
    return records.flatMap((e) => {
      const why = e.kind === 'brief' ? '' : decideWhy(e);
      return why ? [attentionRow(e, why)] : [];
    });
  }

  /**
   * The rows of `decide` that Chat shows instead (questionWaiting), and the rest. With Chat off nothing moves,
   * so the caller's output stays exactly as it was.
   */
  private splitForChat(rows: AttentionRow[], records: Entity[], chat: boolean) {
    if (!chat) return { decide: rows };
    const asked = new Set(records.filter(questionWaiting).map((e) => e.id));
    return { decide: rows.filter((r) => !asked.has(r.id)), chat_waiting: rows.filter((r) => asked.has(r.id)) };
  }

  /**
   * Who wrote the records of a project, as History says. `record`: you created it yourself, signed in (a token or the
   * assistant is named otherwise). A record with no "created" line (it came in with a file) is yours when none of its
   * text is labelled as Claude's. `question` and `suggestion` say the same of a decision's question and filled-in answer.
   */
  authorship(project_id: string): (e: Entity) => { record: boolean; question: boolean; suggestion: boolean } {
    // Newest first, so that the first "created" line of a record is the one that stays in the map.
    const lines = this.db.prepare("SELECT entity_id, actor FROM history WHERE project_id = ? AND action = 'created' ORDER BY at DESC, rowid DESC").all(project_id) as { entity_id: string; actor: string }[];
    const creator = new Map(lines.map((l) => [l.entity_id, l.actor]));
    return (e) => {
      const actor = creator.get(e.id);
      const record = actor === undefined ? !Object.values(e.prov).includes('ai') : actor === 'You';
      return {
        record,
        question: record && e.prov.name !== 'ai' && e.prov.question !== 'ai',
        suggestion: e.prov.chosen === 'user' || (record && e.prov.chosen !== 'ai'),
      };
    };
  }

  /**
   * With { chat: true } (the Chat setting is on), questions for Chat move from `decide` to `chat_waiting` and leave
   * `count`, and `from_claude` says how many of the counted rows are records you did not create yourself.
   * With { ideaReplies: true } ("Answers to your ideas" is on), a feature on hold that was never approved is not a draft:
   * it was set aside, and the idea itself says why.
   */
  attention(project_id: string, opts: { chat?: boolean; ideaReplies?: boolean } = {}) {
    const all = [this.get(project_id), ...this.list({ project_id })];
    const asked = this.decisionsAndQuestions(all);
    const { decide, chat_waiting } = this.splitForChat(asked, all, !!opts.chat);
    const drafts: AttentionRow[] = [];
    const retest: AttentionRow[] = [];
    for (const e of all) {
      const def = KINDS[e.kind];
      if (e.kind === 'brief') continue;
      if (e.kind === 'issue' && ISSUE_RETEST.includes(e.status)) retest.push(attentionRow(e, 'Marked as fixed, not checked yet'));
      if (!def.approvable) continue;
      if (e.kind === 'feature' && e.status === 'Rejected') continue;
      if (opts.ideaReplies && e.kind === 'feature' && e.status === 'On hold' && !e.approved) continue;
      if (setAside(e)) continue;
      // `edited`: saying No to it turns down only the edit (turnDownEdit); it is not rejected or deleted.
      // `updated_at` is the version listed, so approving can refuse text that changed since (approveMany).
      if (needsApproval(e)) drafts.push(attentionRow(e, e.approved ? 'Edited since it was approved' : 'Not approved yet', { has_text: !!e.title.trim(), edited: !!e.approved, updated_at: e.updated_at }));
    }
    const dec = new Set(asked.map((d) => d.id));
    const shown = drafts.filter((d) => !(d.kind === 'decision' && dec.has(d.id)));
    const issues_open = all.filter((e) => e.kind === 'issue' && ['Open', 'Confirmed', 'In progress'].includes(e.status)).length;
    const counted = [...decide, ...shown, ...retest];
    let chat = {};
    if (chat_waiting) {
      const who = this.authorship(project_id);
      const byId = new Map(all.map((e) => [e.id, e]));
      chat = { chat_waiting, from_claude: counted.filter((r) => !who(byId.get(r.id)!).record).length };
    }
    return { decide, drafts: shown, retest, count: counted.length, issues_open, ...chat };
  }

  /**
   * Approve several things at once. Only on the owner's explicit say-so. Decisions without a chosen solution are never
   * approved this way. `ifUpdatedAt` holds the version the owner was shown, by id: one that changed since is skipped.
   */
  approveMany(project_id: string, ids: string[], ifUpdatedAt: Record<string, string> = {}) {
    const approved: string[] = []; const skipped: { id: string; title: string; reason: string }[] = [];
    this.db.exec('BEGIN');
    try {
      for (const id of ids) {
        let e: Entity;
        try { e = this.get(id); } catch { skipped.push({ id, title: '?', reason: 'not found' }); continue; }
        const pid = e.kind === 'project' ? e.id : e.project_id;
        if (pid !== project_id) { skipped.push({ id, title: e.title, reason: 'not in this project' }); continue; }
        if (Object.hasOwn(ifUpdatedAt, id) && ifUpdatedAt[id] !== e.updated_at) { skipped.push({ id, title: e.title, reason: 'was changed somewhere else after it was shown to you. Read the newer text, then press Approve again' }); continue; }
        if (!KINDS[e.kind].approvable) { skipped.push({ id, title: e.title, reason: `cannot be approved. ${KINDS[e.kind].label}s need no approval. Only ${approvableKindsText(true)} can be approved` }); continue; }
        if (e.kind === 'brief') { skipped.push({ id, title: e.title, reason: `cannot be approved together with others. Open the brief and approve it there. Approving several at once works for ${approvableKindsText(true)}` }); continue; }
        if (!e.title.trim()) { skipped.push({ id, title: e.title, reason: 'has no name' }); continue; }
        if (setAside(e)) { skipped.push({ id, title: e.title, reason: `is marked ${e.status}. If you want it after all, open the decision and approve it there` }); continue; }
        if (e.kind === 'decision' && !(e.data.chosen ?? '').trim()) { skipped.push({ id, title: e.title, reason: 'no chosen solution yet. Approve it by hand once you have decided' }); continue; }
        this.approve(id); approved.push(id);
      }
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    return { approved: approved.length, ids: approved, skipped };
  }

  // ---------- summaries ----------
  /**
   * With { chat: true }, the questions Chat shows leave `questions` and are listed in `chat_waiting`, as in attention().
   * With { changes: false }, `recent` leaves out `before` and `after`, as in history().
   */
  summary(project_id: string, opts: { chat?: boolean; changes?: boolean } = {}) {
    const all = this.list({ project_id });
    const asked = [...this.db.prepare("SELECT * FROM entities WHERE id = ? AND kind = 'project'").all(project_id).map(toEntity), ...all];
    const { decide: questions, chat_waiting } = this.splitForChat(this.decisionsAndQuestions(asked), asked, !!opts.chat);
    const by = (k: string) => all.filter((e) => e.kind === k);
    const features = by('feature').filter((f) => f.status !== 'Rejected');
    const tasks = by('task');
    const count = (arr: Entity[], ...st: string[]) => arr.filter((x) => st.includes(x.status)).length;
    const open: { id: string; kind: string; title: string; field: string; flag: string }[] = [];
    for (const e of all) for (const [field, flag] of Object.entries(e.flags))
      open.push({ id: e.id, kind: e.kind, title: e.title, field: KINDS[e.kind].fields.find((f) => f.key === field)?.label ?? field, flag });
    const done = featureProgress(features);
    return {
      features: done.features,
      featuresCompleted: done.featuresCompleted,
      featuresInDevelopment: count(features, 'In development', 'Testing'),
      featuresPlanned: count(features, 'Approved', 'Planned'),
      featuresIdeas: count(features, 'Idea', 'Proposed', 'Needs clarification', 'Under review'),
      featuresAwaitingApproval: features.filter((f) => !f.approved && f.status !== 'On hold').length,
      issuesOpen: count(by('issue'), 'Open', 'Confirmed', 'In progress'),
      tasksOpen: tasks.filter((t) => t.status !== 'Completed').length,
      tasksTotal: tasks.length,
      parts: by('part').length,
      progress: done.progress,
      openQuestions: open,
      // The same list as Needs you, which also counts the project definition itself.
      questions,
      recent: this.history(project_id, 8, undefined, opts.changes),
      ...(chat_waiting ? { chat_waiting } : {}),
    };
  }

  // ---------- export / import ----------
  export(project_id?: string) {
    const projects = project_id ? [this.get(project_id)] : this.list({ kind: 'project' });
    const ids = projects.map((p) => p.id);
    const entities = ids.flatMap((pid) => [this.get(pid), ...this.list({ project_id: pid })]);
    const eids = new Set(entities.map((e) => e.id));
    return {
      format: 'kaiju-planner-export', version: 1, exported_at: now(),
      entities: entities.map((e) => ({ ...e, sort: (this.db.prepare('SELECT sort FROM entities WHERE id=?').get(e.id) as Row).sort })),
      revisions: [...eids].flatMap((id) => this.revisions(id).map((r: any) => ({ ...r, entity_id: id }))),
      links: ids.flatMap((pid) => this.links(pid)),
      history: ids.flatMap((pid) => this.history(pid, 100000)),
      comments: ids.flatMap((pid) => this.db.prepare('SELECT entity_id, project_id, author, body, at FROM comments WHERE project_id = ?').all(pid)),
    };
  }

  /**
   * Imports as NEW projects with fresh ids. Never replaces or merges existing data: every row must belong to a project
   * in the file, and rows that point anywhere else (an existing project or record) are skipped, never attached.
   * With "by" (the request came with an access token) nothing in the file can claim to be yours: every author and
   * actor is the token, all text is labelled as AI-written, nothing arrives approved, statuses start as fresh drafts
   * and the file's history is not copied (the import itself is recorded under the token). Relationships follow the
   * same rule as every other suggestion: with "by" each one arrives unconfirmed (confirmed = 0) with source 'ai',
   * whatever the file says, and only you can confirm it; your own import keeps each link's confirmed value and source.
   * With "pictures" (the file's checked `files` list), each picture an imported screenshot shows is saved under a new
   * name made here, and the screenshot points at it; so is a picture only an imported screenshot's earlier version or
   * the screenshot history names (not for a token, which copies neither). Pictures nothing imported names are skipped.
   * Earlier versions and history entries point at the new records and pages, the same as the records do. All or nothing:
   * if anything fails, the records are rolled back and the pictures written so far are removed.
   * "opts.suffix" is added to each project's name, so the new one is told apart from the one it came from; by default
   * " (imported YYYY-MM-DD)".
   */
  import(file: any, by?: { actor: string; via: string }, pictures?: { dir: string; list: Map<string, ImportedPicture> }, opts?: { suffix?: string }) {
    checkImportFile(file, by);
    const { projectIds, keep } = importRows(file.entities);
    for (const e of keep) { if (e.data !== undefined) e.data = fieldText(e.data); if (e.approved !== undefined) e.approved = fieldText(e.approved); }
    const map = new Map<string, string>();
    for (const e of keep) map.set(e.id, randomUUID());
    const m = (id: unknown) => (typeof id === 'string' ? map.get(id) : undefined); // only ids created by this import
    const mp = (id: unknown) => (typeof id === 'string' && projectIds.has(id) ? map.get(id) : undefined);
    let skipped = file.entities.length - keep.length;
    const suffix = opts?.suffix ?? ` (imported ${new Date().toISOString().slice(0, 10)})`;
    const kinds = new Map<string, string>(keep.map((e: any) => [e.id, e.kind]));
    const shots = new Set<string>(keep.filter((e: any) => e.kind === 'shot').map((e: any) => e.id));
    // Where the file names a picture this import keeps: the screenshots, and (not for a token, which copies neither)
    // their earlier versions and the screenshot history of the imported projects, also of a screenshot deleted before the export.
    const named: any[] = keep.filter((e: any) => e.kind === 'shot').flatMap((e: any) => [e.data, e.approved]);
    if (!by && Array.isArray(file.revisions)) for (const r of file.revisions) if (shots.has(r?.entity_id)) named.push(r.data);
    if (!by && Array.isArray(file.history)) for (const h of file.history) if (h?.kind === 'shot' && mp(h.project_id)) named.push(h.before, h.after);
    // Old picture id in the file -> new id made here. Older files (no pictures) keep the screenshots' ids as they were.
    const pics = new Map<string, string>();
    if (pictures) for (const d of named)
      if (typeof d?.file === 'string' && pictures.list.has(d.file) && !pics.has(d.file)) pics.set(d.file, randomUUID());
    if (pictures) skipped += pictures.list.size - pics.size;
    // A screenshot's data pointed at the new id. An id this import did not restore is left as it is.
    const pic = (d: any) => (typeof d?.file === 'string' && pics.has(d.file) ? { ...d, file: pics.get(d.file) } : d);
    /**
     * A copy of a record's data (now, approved, an earlier version or a history entry) that points at what this import
     * made: chosen records (unknown ones become empty), the pages a page's buttons open, a screenshot's picture, and the
     * record a saved brief was made for.
     */
    const remap = (kind: unknown, d: any) => {
      const def = typeof kind === 'string' ? kindDef(kind) : undefined;
      if (!def || !d || typeof d !== 'object' || Array.isArray(d)) return d;
      const out = { ...d };
      for (const f of def.fields) if (f.type === 'ref' && out[f.key]) out[f.key] = map.get(out[f.key]) ?? '';
      // "When pressed, open page" links sit inside a page's elements, so they need the new ids too.
      if (kind === 'page' && typeof out.elements === 'string') out.elements = remapPageLinks(out.elements, map);
      // A saved brief names its feature or task in a text field. A source the file does not hold keeps its stored value.
      if (kind === 'brief') out.source_id = map.get(out.source_id) ?? out.source_id;
      return kind === 'shot' ? pic(out) : out;
    };
    const written: string[] = [];
    let madeDir = false, began = false, committed = false;
    try {
      if (pictures && pics.size) {
        try {
          madeDir = mkdirSync(pictures.dir, { recursive: true }) !== undefined;
          for (const [from, id] of pics) {
            const path = join(pictures.dir, id);
            // 'wx': never replaces a file. A half-written one is removed; one that was already there is not ours to remove.
            try { writeFileSync(path, pictures.list.get(from)!.bytes, { flag: 'wx' }); } catch (e) {
              if ((e as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(path, { force: true });
              throw e;
            }
            written.push(path);
          }
        } catch (e) { console.error(e); throw new HttpError(500, PICTURES_NOT_SAVED); }
      }
      this.db.exec('BEGIN'); began = true;
      let n = 0;
      for (const e of keep) {
        const def = kindDef(e.kind)!; // checkImportFile refused unknown kinds
        const data = remap(e.kind, { ...e.data });
        if (e.kind === 'project') data.name = (data.name || 'Untitled') + suffix;
        // The shown name is always the one in data (what Approve records). A file title is kept only when data has no name, so no text is lost.
        else if (!data[def.titleField] && typeof e.title === 'string' && e.title.trim()) data[def.titleField] = e.title;
        const title = e.kind === 'project' ? data.name : data[def.titleField] ?? '';
        let approved = e.approved ? remap(e.kind, { ...e.approved }) : null;
        if (e.kind === 'project' && approved) approved.name = (approved.name || 'Untitled') + suffix;
        let prov = e.prov ?? {};
        if (by) {
          approved = null;
          prov = Object.fromEntries(Object.entries(data).filter(([, v]) => typeof v === 'string' && v !== '').map(([k]) => [k, 'ai']));
          if (e.kind === 'feature') data.original_input = '';
        }
        const status = by ? def.statuses?.[0] ?? '' : e.status; // a token's import starts as a fresh draft
        this.db.prepare('INSERT INTO entities (id,project_id,kind,status,title,data,prov,flags,approved,approved_at,sort,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .run(m(e.id)!, e.kind === 'project' ? null : mp(e.project_id)!, e.kind, status, title, J(data), J(prov), J(e.flags ?? {}), approved ? J(approved) : null, approved ? e.approved_at ?? null : null, e.sort ?? 0, e.created_at, e.updated_at);
        n++;
      }
      if (!by) for (const r of file.revisions ?? []) {
        if (!m(r.entity_id)) { skipped++; continue; }
        this.db.prepare('INSERT INTO revisions (id,entity_id,approved_at,data) VALUES (?,?,?,?)').run(randomUUID(), m(r.entity_id)!, r.approved_at, J(remap(kinds.get(r.entity_id), r.data)));
      }
      const leftOut: string[] = [];
      for (const l of file.links ?? []) {
        if (!mp(l.project_id) || !m(l.from_id) || !m(l.to_id)) { skipped++; continue; }
        // Same check as a relationship added by hand. One with a type nobody knows would show as "undefined", so it is left out and said so.
        if (!isLinkType(l.type)) {
          skipped++;
          const name = (id: string) => { const e = keep.find((x: any) => x.id === id); const t = String((e && kindDef(e.kind) ? e.data?.[kindDef(e.kind)!.titleField] : '') || e?.title || 'a record'); return `"${t.length > 60 ? `${t.slice(0, 60)}…` : t}"`; };
          const type = typeof l.type === 'string' && l.type.trim() ? `its type ("${l.type.length > 40 ? `${l.type.slice(0, 40)}…` : l.type}") is not one this planner knows` : 'it has no type, or its type is not text';
          leftOut.push(`The relationship between ${name(l.from_id)} and ${name(l.to_id)} was left out because ${type}. Everything else was imported. If you still need it, add it again on the Dependencies page.`);
          continue;
        }
        this.db.prepare('INSERT INTO links (id,project_id,from_id,to_id,type,confirmed,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(randomUUID(), mp(l.project_id)!, m(l.from_id)!, m(l.to_id)!, l.type, by ? 0 : l.confirmed ? 1 : 0, by ? 'ai' : l.source, l.note ?? '', l.created_at);
      }
      for (const c of file.comments ?? []) {
        if (!mp(c.project_id) || !m(c.entity_id)) { skipped++; continue; }
        this.db.prepare('INSERT INTO comments (id,entity_id,project_id,author,body,at) VALUES (?,?,?,?,?,?)').run(randomUUID(), m(c.entity_id)!, mp(c.project_id)!, by ? by.actor : c.author, c.body, c.at);
      }
      // A token's import does not bring the file's history: its wording and authors could not be checked.
      // The import itself is recorded below, under the token.
      if (!by) for (const h of file.history ?? []) {
        if (!mp(h.project_id)) { skipped++; continue; }
        // a history row may name something that no longer exists (a deleted record, a relationship); it then points at nothing
        // by kind, so that the rows of a record deleted before the export are covered too
        const [before, after] = [remap(h.kind, h.before), remap(h.kind, h.after)];
        this.db.prepare('INSERT INTO history (id,project_id,entity_id,kind,action,summary,actor,at,before,after,via) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), mp(h.project_id)!, m(h.entity_id) ?? null, h.kind, h.action, h.summary, h.actor, h.at, before ? J(before) : null, after ? J(after) : null, typeof h.via === 'string' ? h.via : null);
      }
      for (const [from, id] of pics) {
        const p = pictures!.list.get(from)!;
        this.db.prepare('INSERT INTO files (id,mime,size,name,created_at) VALUES (?,?,?,?,?)').run(id, p.mime, p.bytes.length, p.name, now());
      }
      this.db.exec('COMMIT'); began = false; committed = true;
      const projects = keep.filter((e: any) => e.kind === 'project').map((e: any) => m(e.id)!);
      for (const p of projects) this.log(p, null, 'project', 'imported', 'Project imported from an export file', by ? by.actor : 'You');
      const warnings = leftOut.length > 5 ? [...leftOut.slice(0, 5), `${leftOut.length - 5} more relationships were left out for the same reason. Everything else was imported.`] : leftOut;
      return { imported: n, pictures: pics.size, projects, skipped, warnings };
    } catch (err) {
      if (committed) throw err; // the records and pictures are in; keep them together
      if (began) this.db.exec('ROLLBACK');
      for (const path of written) rmSync(path, { force: true });
      if (madeDir) try { rmdirSync(pictures!.dir); } catch { /* something else is in it now: leave it */ }
      throw err;
    }
  }
}
