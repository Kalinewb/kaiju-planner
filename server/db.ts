import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The folder that holds server/ and shared/. */
const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** In the data folder: the copies kept before a newer Kaiju first opens older data. */
export const UPDATE_COPIES = 'pre-update-copies';
/** In the data folder: the fingerprint of the code that last had a copy made for it, or that created the data. */
const FINGERPRINT = 'code-fingerprint';

/** How long a write waits for another program that has the data, before it gives up. */
export const BUSY_MS = 5000;
/** For someone whose save or start was refused because another program had the data too long. */
export const BUSY_WORDS = 'The planner is busy saving. Wait a moment and try again. If it keeps happening, close any other program that is using your data (such as a password command or a copy of the data folder).';

/** True for SQLite's "busy" (5) and "locked" (6): another program had the data for longer than we waited. */
export function isBusy(e: unknown): boolean {
  const code = (e as { errcode?: number } | null)?.errcode;
  return typeof code === 'number' && [5, 6].includes(code & 0xff);
}

/** Changes whenever the code that reads the data does. A ZIP download has no git, and the version number stays. */
export function codeFingerprint(root: string = APP_ROOT): string {
  const hash = createHash('sha256');
  const add = (folder: string) => {
    const path = join(root, folder);
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = `${folder}/${entry.name}`;
      if (entry.isDirectory()) add(name);
      else if (entry.isFile()) {
        const content = readFileSync(join(root, name));
        hash.update(`${name}\0${content.length}\0`).update(content);
      }
    }
  };
  add('server');
  add('shared');
  return hash.digest('hex');
}

export function saveFingerprint(dataDir: string, fingerprint: string): void {
  // If it cannot be saved, the next start only makes one more copy.
  try { writeFileSync(join(dataDir, FINGERPRINT), `${fingerprint}\n`); } catch { /* nothing is lost */ }
}

function savedFingerprint(dataDir: string): string | undefined {
  try { return readFileSync(join(dataDir, FINGERPRINT), 'utf8').trim(); } catch { return undefined; }
}

/** The data was left as it was and not opened: it could not be read ('open'), or no copy could be made ('copy'). */
export class UpdateCopyError extends Error {
  readonly reason: 'open' | 'copy';
  readonly file: string;
  readonly folder: string;
  constructor(reason: 'open' | 'copy', file: string, folder: string, cause: unknown) {
    super(reason === 'open' ? `Could not open ${file}` : `Could not make a copy in ${folder}`, { cause });
    this.reason = reason; this.file = file; this.folder = folder;
  }
}

/** Every table, index and column in a database. */
function layout(db: DatabaseSync): Set<string> {
  const out = new Set<string>();
  for (const { type, name } of db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all() as { type: string; name: string }[]) {
    out.add(`${type} ${name}`);
    if (type === 'table') for (const c of db.prepare('SELECT name FROM pragma_table_info(?)').all(name) as { name: string }[]) out.add(`column ${name}.${c.name}`);
  }
  return out;
}

/** True when openDb would add something to this data: older data placed in a folder this code already used. */
function olderThanCode(db: DatabaseSync): boolean {
  const fresh = openDb(':memory:');
  try {
    const have = layout(db);
    return [...layout(fresh)].some((part) => !have.has(part));
  } finally { fresh.close(); }
}

export const copyMade = (copy: string) =>
  `Kaiju saved a safety copy of your data in ${copy} before opening it, so keep that file until you have seen that your projects are all there.`;

/**
 * Before code that has not seen this data opens it (and may change it), writes `pre-update-copies/kaiju-<time>.db`
 * and returns its path. Never overwrites an earlier copy. Without the copy it throws UpdateCopyError, and the data
 * stays as it was. Returns undefined when no copy is needed: no data yet, or this code already had one made.
 */
export function keepCopyBeforeUpdate(dataDir: string, fingerprint: string = codeFingerprint()): string | undefined {
  const file = join(dataDir, 'kaiju.db');
  const folder = join(dataDir, UPDATE_COPIES);
  if (!existsSync(file)) return undefined;
  const seen = savedFingerprint(dataDir) === fingerprint;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file); // not openDb, which changes older data
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    db.prepare('SELECT count(*) FROM sqlite_master').get();
    if (seen && !olderThanCode(db)) { db.close(); return undefined; }
  } catch (e) {
    db?.close();
    throw new UpdateCopyError('open', file, folder, e);
  }
  let partial: string | undefined;
  try {
    mkdirSync(folder, { recursive: true });
    const base = join(folder, `kaiju-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    // lstat, so that a link counts as taken even when it points nowhere.
    const taken = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    let copy = `${base}.db`;
    for (let i = 2; taken(copy) || taken(`${copy}.incomplete`); i++) copy = `${base}-${i}.db`;
    partial = `${copy}.incomplete`;
    db.prepare('VACUUM INTO ?').run(partial);
    renameSync(partial, copy);
    saveFingerprint(dataDir, fingerprint);
    return copy;
  } catch (e) {
    // Only what this attempt made; it also gives its disk space back.
    if (partial) for (const left of [partial, `${partial}-journal`]) try { rmSync(left, { force: true }); } catch { /* the error below still helps */ }
    // 11 and 26 are SQLite's "damaged" and "not a database".
    throw new UpdateCopyError([11, 26].includes(((e as { errcode?: number }).errcode ?? 0) & 0xff) ? 'open' : 'copy', file, folder, e);
  } finally {
    db.close();
  }
}

/**
 * Opens the data in `dataDir` the way every start does (the server, set-password, Docker): first keeps a copy if
 * this code has not seen the data, then brings it up to date. Data this code creates needs no copy later.
 * The notice goes to the error output, which logs keep, so a command's own output stays as it was.
 */
export function openData(dataDir: string, say: (text: string) => void = console.error,fingerprint: string = codeFingerprint()): DatabaseSync {
  const file = join(dataDir, 'kaiju.db');
  const isNew = !existsSync(file);
  const copy = keepCopyBeforeUpdate(dataDir, fingerprint);
  if (copy) say(copyMade(copy));
  const db = openDb(file);
  if (isNew) saveFingerprint(dataDir, fingerprint);
  return db;
}

/** What to tell someone whose data was not opened, and what to do next. `stopped` says what did not happen. */
export function updateCopyProblem(e: UpdateCopyError, stopped: string, again: string): string {
  return e.reason === 'open'
    ? `${stopped}: Kaiju could not open its data file ${e.file}. Nothing was changed. Do not delete that file. If it is damaged, put back your latest backup copy of it. Otherwise check that the disk is not full and that Kaiju may read and change ${dirname(e.file)}, then ${again}.`
    : `${stopped} and nothing was changed, because Kaiju could not make a safety copy of your data first: free up disk space, check that ${e.folder} is a folder (not a file) that Kaiju may change, then ${again}.`;
}

/** The first line of an error, for the person helping: never a stack trace. */
export const details = (e: unknown): string => {
  const { code, message } = (e ?? {}) as { code?: string; message?: string };
  const text = String(message ?? e).split('\n')[0];
  return `Details: ${code && !text.includes(code) ? `${code}: ` : ''}${text}`;
};

/** Why opening the data failed, when it is not about the safety copy. */
function openProblem(e: unknown, dataDir: string, stopped: string, again: string): string {
  if (isBusy(e)) return `${stopped}. ${BUSY_WORDS} Then ${again}.`;
  const { code, errcode } = (e ?? {}) as { code?: string; errcode?: number };
  const sqlite = (errcode ?? 0) & 0xff;
  // SQLite's "damaged" and "not a database".
  if (sqlite === 11 || sqlite === 26) return updateCopyProblem(new UpdateCopyError('open', join(dataDir, 'kaiju.db'), '', e), stopped, again);
  // File system errors, and SQLite's "no permission", "read only", "disk error", "disk full" and "cannot open".
  if (['EACCES', 'EPERM', 'EEXIST', 'ENOTDIR', 'ENOENT', 'EROFS', 'ENOSPC', 'EIO'].includes(code ?? '') || [3, 8, 10, 13, 14].includes(sqlite))
    return `${stopped}: Kaiju could not use its data folder ${dataDir}. Check that the folder exists, is not a file and can be written to, and that the disk is not full, then ${again}.`;
  return `${stopped} because something unexpected went wrong. Try to ${again}; if it happens again, give the line below to whoever helps you.`;
}

/** For the server and its commands: opens the data, or says in plain words why not and ends the program. */
export function openDataOrStop(dataDir: string, stopped: string, again: string): DatabaseSync {
  try {
    return openData(dataDir);
  } catch (e) {
    const copy = e instanceof UpdateCopyError ? e : undefined;
    const cause = copy ? copy.cause : e;
    console.error(copy && !isBusy(cause) ? updateCopyProblem(copy, stopped, again) : openProblem(cause, dataDir, stopped, again));
    // Busy is understood and the sentence says it all.
    if (!isBusy(cause)) console.error(details(cause));
    process.exit(1);
  }
}

/** `busyMs` is how long to wait for another program that has the data (tests make it short). */
export function openDb(path: string, busyMs: number = BUSY_MS): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Before any other statement, so that none of them fails at once when the data is in use.
  db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyMs))}`);
  db.exec(`
    PRAGMA journal_mode = DELETE;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      data TEXT NOT NULL DEFAULT '{}',
      prov TEXT NOT NULL DEFAULT '{}',
      flags TEXT NOT NULL DEFAULT '{}',
      approved TEXT,
      approved_at TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entities_project ON entities(project_id, kind);
    CREATE TABLE IF NOT EXISTS revisions (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_revisions_entity ON revisions(entity_id);
    CREATE TABLE IF NOT EXISTS links (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      from_id TEXT NOT NULL,
      to_id TEXT NOT NULL,
      type TEXT NOT NULL,
      confirmed INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'user',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_links_project ON links(project_id);
    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      entity_id TEXT,
      kind TEXT,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      actor TEXT NOT NULL,
      at TEXT NOT NULL,
      before TEXT,
      after TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_history_project ON history(project_id, at);
    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_messages_project ON ai_messages(project_id, at);
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used TEXT
    );
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_id, at);
    CREATE TABLE IF NOT EXISTS trash (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      project_id TEXT,
      deleted_at TEXT NOT NULL,
      deleted_by TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL,
      restored_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trash_project ON trash(project_id, deleted_at);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_reports (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS loop_usage (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS team_activity (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);
    -- What Claude Code said about one of the owner's Chat messages (working on it, or done). Not exported, like team_reports.
    CREATE TABLE IF NOT EXISTS chat_marks (comment_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('working','done')), note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);
  `);
  // Older databases: tokens gain a power level. Existing tokens stay draft-only.
  const cols = db.prepare('PRAGMA table_info(api_tokens)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'scope')) db.exec("ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'drafts'");
  // Older databases: history records which access token (name and power level) made a change.
  const hcols = db.prepare('PRAGMA table_info(history)').all() as { name: string }[];
  if (!hcols.some((c) => c.name === 'via')) db.exec('ALTER TABLE history ADD COLUMN via TEXT');
  // Older databases: a comment records which access token wrote it (empty for yours and for older ones), so that
  // token alone may correct it, and when it was last corrected.
  const ccols = db.prepare('PRAGMA table_info(comments)').all() as { name: string }[];
  if (!ccols.some((c) => c.name === 'token_id')) db.exec('ALTER TABLE comments ADD COLUMN token_id TEXT');
  if (!ccols.some((c) => c.name === 'edited_at')) db.exec('ALTER TABLE comments ADD COLUMN edited_at TEXT');
  return db;
}
