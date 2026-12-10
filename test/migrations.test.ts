// Every database schema Kaiju has had must open with today's code without losing anything.
// Each fixture is the SQL of server/db.ts at the named commit, copied here as text: do not edit it to match new
// code. Each version only added to the one before, so a fixture is put together from the pieces it had.
// When server/db.ts changes again, add the schema it replaces as a new fixture.
// The "current schema fingerprint" test enforces that rule: it fails on any schema change until the fingerprint is updated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, tokenMay } from '../server/auth.ts';
import { chatHistory } from '../server/ai.ts';

// ---------- schema fixtures ----------
const CORE = `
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
`;
const AI_MESSAGES = `
    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_messages_project ON ai_messages(project_id, at);
`;
const API_TOKENS = `
    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used TEXT
    );
`;
const COMMENTS = `
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_id, at);
`;
const TRASH_AND_FILES = `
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
`;
const SETTINGS_AND_SESSIONS = `
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
`;
// From e6583e8 on, db.ts ran this right after creating the tables.
const ADD_SCOPE = "ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'drafts';";

const TEAM_REPORTS = 'CREATE TABLE IF NOT EXISTS team_reports (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);';
const LOOP_USAGE = 'CREATE TABLE IF NOT EXISTS loop_usage (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);';

// ---------- the owner's data, as the old code stored it ----------
const PASSWORD = 'old planner password';
const SESSION = 'fixture-session-token';
const DRAFTS_TOKEN = 'kpt_fixture_drafts_token_000000';
const MANAGER_TOKEN = 'kpt_fixture_manager_token_00000';

const CORE_ROWS = `
  INSERT INTO entities VALUES ('p1', NULL, 'project', 'Planning', 'Recipe box',
    '{"name":"Recipe box","description":"Keep family recipes — æøå 🍲"}', '{"name":"user"}', '{}',
    '{"name":"Recipe box"}', '2026-01-02T10:00:00.000Z', 1, '2026-01-01T10:00:00.000Z', '2026-01-02T10:00:00.000Z');
  INSERT INTO entities VALUES ('f1', 'p1', 'feature', 'Approved', 'Search recipes',
    '{"name":"Search recipes","original_input":"I want to find things","description":"Search by name"}',
    '{"name":"user","description":"ai"}', '{"users":"undecided"}',
    '{"name":"Search recipes","description":"Search"}', '2026-01-03T10:00:00.000Z', 1,
    '2026-01-01T11:00:00.000Z', '2026-01-04T10:00:00.000Z');
  INSERT INTO entities VALUES ('f2', 'p1', 'feature', 'Idea', 'Share a recipe',
    '{"name":"Share a recipe"}', '{}', '{}', NULL, NULL, 2, '2026-01-01T12:00:00.000Z', '2026-01-01T12:00:00.000Z');
  INSERT INTO revisions VALUES ('r1', 'f1', '2026-01-02T12:00:00.000Z', '{"name":"Search"}');
  INSERT INTO links VALUES ('l1', 'p1', 'f2', 'f1', 'depends on', 1, 'user', 'needs search first', '2026-01-05T10:00:00.000Z');
  INSERT INTO history VALUES ('h1', 'p1', 'f1', 'feature', 'created', 'Created feature "Search recipes"', 'You',
    '2026-01-01T11:00:00.000Z', NULL, '{"name":"Search recipes"}');
  INSERT INTO settings VALUES ('password',
    'scrypt$00112233445566778899aabbccddeeff$62a5521c73a1b207500b2b955ce43e2a335c215dfe0f0002d4e8b377b152ffb0698bd4805820545d9ca8b543bcfe420dc16376a0170bf6b266e8a6b416b613be');
  INSERT INTO sessions VALUES ('5928f3dca5ff74231149a06da42fcfbeccae61bb24330377b3b19d4e5f19b792', 4102444800000);
`;
const AI_ROWS = `
  INSERT INTO ai_messages VALUES ('m1', 'p1', 'user', 'What is missing?', '2026-01-06T10:00:00.000Z');
  INSERT INTO ai_messages VALUES ('m2', 'p1', 'assistant', 'A way to add recipes.', '2026-01-06T10:00:05.000Z');
`;
// Columns are named because these two rows are written before any scope column exists.
const DRAFTS_TOKEN_ROW = `
  INSERT INTO api_tokens (id, name, token_hash, created_at, last_used) VALUES ('t1', 'Laptop',
    '83297056cfce94681b2f9b7cb6c28644cd76ab958532b39c8e5f24b1c0ea24ea', '2026-01-07T10:00:00.000Z', NULL);
`;
const SCOPED_TOKEN_ROWS = `${DRAFTS_TOKEN_ROW}
  INSERT INTO api_tokens (id, name, token_hash, created_at, last_used, scope) VALUES ('t2', 'Desktop',
    'f731265427ecca5c77acc216d9122db5c4680b3636f893245dad7b6e7a68c24d', '2026-01-08T10:00:00.000Z',
    '2026-01-09T10:00:00.000Z', 'manager');
`;
const COMMENT_ROWS = `
  INSERT INTO comments VALUES ('c1', 'f1', 'p1', 'You', 'Search should forgive typos.', '2026-01-10T10:00:00.000Z');
`;
// A deleted feature with its comment. Entries from this version have no "chat" key.
const DELETED_PAYLOAD = JSON.stringify({
  entities: [{
    id: 'f3', project_id: 'p1', kind: 'feature', status: 'Idea', title: 'Print a recipe', data: '{"name":"Print a recipe"}',
    prov: '{}', flags: '{}', approved: null, approved_at: null, sort: 3,
    created_at: '2026-01-11T10:00:00.000Z', updated_at: '2026-01-11T10:00:00.000Z',
  }],
  comments: [{ id: 'c2', entity_id: 'f3', project_id: 'p1', author: 'You', body: 'Maybe later.', at: '2026-01-11T11:00:00.000Z' }],
  revisions: [], links: [], affected: [],
});
const TRASH_AND_FILE_ROWS = `
  INSERT INTO trash VALUES ('x1', 'f3', 'feature', 'Print a recipe', 'p1', '2026-01-12T10:00:00.000Z', 'You', 'not now',
    '${DELETED_PAYLOAD}', NULL);
  INSERT INTO files VALUES ('file1', 'image/png', 68, 'sketch.png', '2026-01-13T10:00:00.000Z');
`;

const TEAM_REPORT_ROWS = `
  INSERT INTO team_reports VALUES ('p1', '2026-01-14T10:00:00.000Z', '{"generated_at":"2026-01-14T10:00:00Z"}');
`;
const LOOP_USAGE_ROWS = `
  INSERT INTO loop_usage VALUES ('p1', '2026-01-15T10:00:00.000Z', '{"generated_at":"2026-01-15T10:00:00Z","entries":[]}');
`;

interface Fixture {
  commit: string; what: string; sql: string[];
  /** Access tokens in this database: the secret, and the power level it must still have afterwards. */
  tokens: { secret: string; id: string; name: string; scope: 'drafts' | 'manager' }[];
  chat?: boolean; comments?: boolean; trash?: boolean;
}
const laptop = { secret: DRAFTS_TOKEN, id: 't1', name: 'Laptop', scope: 'drafts' } as const;
const desktop = { secret: MANAGER_TOKEN, id: 't2', name: 'Desktop', scope: 'manager' } as const;

const FIXTURES: Fixture[] = [
  {
    commit: '43b43e3', what: 'the first release', tokens: [],
    sql: [CORE, SETTINGS_AND_SESSIONS, CORE_ROWS],
  },
  {
    commit: '89282ef', what: 'with the planning assistant chat', tokens: [], chat: true,
    sql: [CORE, AI_MESSAGES, SETTINGS_AND_SESSIONS, CORE_ROWS, AI_ROWS],
  },
  {
    commit: 'd972b14', what: 'with access tokens that had no power level', tokens: [laptop], chat: true,
    sql: [CORE, AI_MESSAGES, API_TOKENS, SETTINGS_AND_SESSIONS, CORE_ROWS, AI_ROWS, DRAFTS_TOKEN_ROW],
  },
  {
    commit: 'e6583e8', what: 'with comments and manager tokens', tokens: [laptop, desktop], chat: true, comments: true,
    sql: [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, SETTINGS_AND_SESSIONS, ADD_SCOPE,
      CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS],
  },
  {
    commit: 'd9b5412', what: 'with the trash and uploaded pictures', tokens: [laptop, desktop], chat: true, comments: true, trash: true,
    sql: [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, ADD_SCOPE,
      CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS],
  },
  {
    commit: '885b51a', what: 'with token names in the history, before team reports', tokens: [laptop, desktop], chat: true, comments: true, trash: true,
    // From this commit on, db.ts also added history.via. It is added after the rows here because it stays empty for your own changes.
    sql: [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, ADD_SCOPE,
      CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, 'ALTER TABLE history ADD COLUMN via TEXT;'],
  },
  {
    commit: '11de91c', what: 'with AI team reports, before loop usage', tokens: [laptop, desktop], chat: true, comments: true, trash: true,
    sql: [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, TEAM_REPORTS, ADD_SCOPE,
      CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, 'ALTER TABLE history ADD COLUMN via TEXT;', TEAM_REPORT_ROWS],
  },
  {
    commit: '8315a0f', what: 'with loop usage, before read and done marks in Chat', tokens: [laptop, desktop], chat: true, comments: true, trash: true,
    sql: [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, TEAM_REPORTS, LOOP_USAGE, ADD_SCOPE,
      CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, 'ALTER TABLE history ADD COLUMN via TEXT;', TEAM_REPORT_ROWS, LOOP_USAGE_ROWS],
  },
];

// ---------- helpers ----------
type Row = Record<string, unknown>;
const all = (db: DatabaseSync, sql: string) => (db.prepare(sql).all() as Row[]).map((r) => ({ ...r }));
const tableNames = (db: DatabaseSync) => all(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name as string);
const rowsOf = (db: DatabaseSync): Record<string, Row[]> =>
  Object.fromEntries(tableNames(db).map((t) => [t, all(db, `SELECT * FROM ${t} ORDER BY rowid`)]));

/** Everything that defines the schema: each table, column, index and foreign key. Spacing in the SQL is ignored. */
function schemaOf(db: DatabaseSync) {
  const objects = all(db, 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name')
    .map((o) => ({ ...o, sql: typeof o.sql === 'string' ? o.sql.replace(/\s+/g, '') : null }));
  const tables = tableNames(db).map((name) => ({
    name,
    columns: all(db, `PRAGMA table_xinfo(${name})`),
    foreignKeys: all(db, `PRAGMA foreign_key_list(${name})`),
    indexes: all(db, `PRAGMA index_list(${name})`)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)))
      .map(({ seq: _, ...index }) => ({ ...index, columns: all(db, `PRAGMA index_xinfo(${index.name})`) })),
  }));
  return { objects, tables };
}

// sha256 of the schema a new install gets today.
const SCHEMA_FINGERPRINT = 'a3108fe1f931cbecd1e990821232269a2b3ef0d307def764a87466afea1daf9e';

test('the current schema fingerprint is the one pinned here', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  assert.equal(createHash('sha256').update(JSON.stringify(schemaOf(db))).digest('hex'), SCHEMA_FINGERPRINT,
    'server/db.ts changed, add the schema it replaced as a new fixture above, then update this fingerprint');
});

for (const f of FIXTURES) {
  test(`${f.commit}: a database ${f.what} upgrades without losing data`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'kaiju-migration-'));
    let open: DatabaseSync | undefined;
    t.after(() => { open?.close(); rmSync(dir, { recursive: true, force: true }); });
    const path = join(dir, 'planner.db');
    const reopen = () => { open?.close(); open = undefined; return (open = openDb(path)); };

    open = new DatabaseSync(path);
    for (const sql of f.sql) open.exec(sql);
    const before = rowsOf(open);
    for (const [table, rows] of Object.entries(before)) assert.ok(rows.length, `the fixture needs a row in ${table}`);

    // Upgrade: same schema as a new install, every old row as it was
    let db = reopen();
    const fresh = openDb(':memory:');
    assert.deepEqual(schemaOf(db), schemaOf(fresh));
    const expected: Record<string, Row[]> = Object.fromEntries(tableNames(fresh).map((name) => [name, before[name] ?? []]));
    fresh.close();
    expected.history = before.history.map((r) => ({ ...r, via: null }));
    if (before.api_tokens) expected.api_tokens = before.api_tokens.map((r) => ({ ...r, scope: f.tokens.find((k) => k.id === r.id)!.scope }));
    const upgraded = rowsOf(db);
    assert.deepEqual(upgraded, expected);
    assert.equal(before.chat_marks, undefined, 'this schema is from before read and done marks');
    assert.deepEqual(upgraded.chat_marks, [], 'every earlier database gains an empty chat_marks table');
    assert.deepEqual(all(db, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

    // Opening a second time changes nothing, not one byte
    const schema = schemaOf(db);
    open.close(); open = undefined;
    const bytes = readFileSync(path);
    db = reopen();
    assert.deepEqual(schemaOf(db), schema);
    assert.deepEqual(rowsOf(db), upgraded);
    open!.close(); open = undefined;
    assert.ok(readFileSync(path).equals(bytes), 'the database file changed on the second open');
    db = reopen();

    // Logging in still works
    const auth = new Auth(db);
    assert.equal(auth.check(PASSWORD), true);
    assert.equal(auth.check('not the password'), false);
    assert.equal(auth.validSession(SESSION), true);

    // Old tokens keep their power level and gain none
    const tokens = new ApiTokens(db);
    for (const k of f.tokens) {
      const found = tokens.verify(k.secret);
      assert.deepEqual({ ...found }, { id: k.id, name: k.name, scope: k.scope });
      assert.equal(tokenMay(found!.scope, 'GET', '/api/tokens'), false);
      assert.equal(tokenMay(found!.scope, 'POST', '/api/entities/f2/approve'), false);
    }
    const added = tokens.create('New computer');
    assert.equal(tokens.verify(added.token)?.scope, 'drafts');

    // The old records can be read
    const store = new Store(db);
    assert.equal(store.get('p1').data.description, 'Keep family recipes — æøå 🍲');
    assert.deepEqual(store.list({ project_id: 'p1' }).map((e) => e.id), ['f1', 'f2']);
    assert.deepEqual(store.get('f1').approved, { name: 'Search recipes', description: 'Search' });
    assert.deepEqual(store.revisions('f1').map((r: Row) => r.data), [{ name: 'Search' }]);
    assert.deepEqual(store.links('p1').map((l) => [l.id, l.confirmed]), [['l1', true]]);
    assert.deepEqual(store.history('p1').map((h: Row) => [h.id, h.via]), [['h1', null]]);
    assert.deepEqual(store.comments('f1').map((c) => c.id), f.comments ? ['c1'] : []);
    assert.deepEqual(chatHistory(db, 'p1').map((m) => m.id), f.chat ? ['m1', 'm2'] : []);

    // ...and edited, using everything that was added since
    const edited = store.update('f1', { data: { description: 'Search by name or ingredient', original_input: 'replaced' } });
    assert.equal(edited.data.description, 'Search by name or ingredient');
    assert.equal(edited.data.original_input, 'I want to find things');
    assert.equal(store.approve('f1').approved?.description, 'Search by name or ingredient');
    assert.equal(store.setStatus('f2', 'Proposed').status, 'Proposed');
    store.addComment('f1', 'Still true after the upgrade.');
    const comments = store.comments('f1');
    assert.equal(comments.length, f.comments ? 2 : 1);
    store.restore(store.remove('f1', false));
    assert.deepEqual(store.comments('f1'), comments);
    assert.equal(store.links('p1').length, 1);

    if (f.trash) {
      assert.deepEqual(store.trash('p1').map((x) => x.id), ['x1']);
      assert.equal(store.restore('x1').title, 'Print a recipe');
      assert.deepEqual(store.comments('f3').map((c) => c.body), ['Maybe later.']);
      const shot = store.create({ kind: 'shot', project_id: 'p1', data: { name: 'Sketch', file: 'file1' } });
      assert.equal(shot.data.file, 'file1');
    }

    const chat = chatHistory(db, 'p1');
    store.restore(store.remove('p1', false));
    assert.equal(store.get('f2').title, 'Share a recipe');
    assert.deepEqual(chatHistory(db, 'p1'), chat);
  });
}

// bc0cebf had everything up to chat_marks. It has its own test because the one above expects a schema without that table.
const CHAT_MARKS = "CREATE TABLE IF NOT EXISTS chat_marks (comment_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('working','done')), note TEXT NOT NULL DEFAULT '', at TEXT NOT NULL);";
const CHAT_MARK_ROWS = "INSERT INTO chat_marks VALUES ('c1', 'p1', 'done', 'Added it.', '2026-01-16T10:00:00.000Z');";

test('bc0cebf: a database with read and done marks, before team activity, upgrades without losing data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-migration-'));
  let open: DatabaseSync | undefined;
  t.after(() => { open?.close(); rmSync(dir, { recursive: true, force: true }); });
  const path = join(dir, 'planner.db');
  open = new DatabaseSync(path);
  for (const sql of [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, TEAM_REPORTS, LOOP_USAGE, CHAT_MARKS, ADD_SCOPE,
    CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, 'ALTER TABLE history ADD COLUMN via TEXT;', TEAM_REPORT_ROWS, LOOP_USAGE_ROWS, CHAT_MARK_ROWS]) open.exec(sql);
  const before = rowsOf(open);
  for (const [table, rows] of Object.entries(before)) assert.ok(rows.length, `the fixture needs a row in ${table}`);
  open.close();

  open = openDb(path);
  const fresh = openDb(':memory:');
  t.after(() => fresh.close());
  assert.deepEqual(schemaOf(open), schemaOf(fresh));
  const upgraded = rowsOf(open);
  assert.deepEqual(upgraded, { ...before, team_activity: [] });
  assert.deepEqual(all(open, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

  open.close();
  const bytes = readFileSync(path);
  open = openDb(path);
  assert.deepEqual(rowsOf(open), upgraded);
  open.close(); open = undefined;
  assert.ok(readFileSync(path).equals(bytes), 'the database file changed on the second open');
});
