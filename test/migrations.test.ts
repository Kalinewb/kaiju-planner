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
import {
  CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, ADD_SCOPE, TEAM_REPORTS, LOOP_USAGE,
  PASSWORD, SESSION, CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, TEAM_REPORT_ROWS, LOOP_USAGE_ROWS,
  FIXTURES, all, tableNames, rowsOf, schemaOf,
} from './schema-fixtures.ts';
import type { Row } from './schema-fixtures.ts';

// sha256 of the schema a new install gets today.
const SCHEMA_FINGERPRINT = 'd0e6d74e62ecd02618aaac3d3eb47c6dd2ce89534d873f12acce32d3c56f8252';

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
    // Every older comment gains an empty token id (it can never be corrected) and no correction time.
    if (before.comments) expected.comments = before.comments.map((r) => ({ ...r, token_id: null, edited_at: null }));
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
  assert.deepEqual(upgraded, { ...before, team_activity: [], comments: before.comments.map((r) => ({ ...r, token_id: null, edited_at: null })) });
  assert.deepEqual(all(open, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

  open.close();
  const bytes = readFileSync(path);
  open = openDb(path);
  assert.deepEqual(rowsOf(open), upgraded);
  open.close(); open = undefined;
  assert.ok(readFileSync(path).equals(bytes), 'the database file changed on the second open');
});

// 2713862 had everything up to team_activity, and its comments did not record which access token wrote them.
// It has its own test for the same reason as bc0cebf.
const TEAM_ACTIVITY = 'CREATE TABLE IF NOT EXISTS team_activity (project_id TEXT PRIMARY KEY, received_at TEXT NOT NULL, body TEXT NOT NULL);';
const TEAM_ACTIVITY_ROWS = "INSERT INTO team_activity VALUES ('p1', '2026-01-17T10:00:00.000Z', '{\"generated_at\":\"2026-01-17T10:00:00Z\"}');";

test('2713862: a database with team activity, before comments kept their token, upgrades without losing data', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-migration-'));
  let open: DatabaseSync | undefined;
  t.after(() => { open?.close(); rmSync(dir, { recursive: true, force: true }); });
  const path = join(dir, 'planner.db');
  open = new DatabaseSync(path);
  for (const sql of [CORE, AI_MESSAGES, API_TOKENS, COMMENTS, TRASH_AND_FILES, SETTINGS_AND_SESSIONS, TEAM_REPORTS, LOOP_USAGE, TEAM_ACTIVITY, CHAT_MARKS, ADD_SCOPE,
    CORE_ROWS, AI_ROWS, SCOPED_TOKEN_ROWS, COMMENT_ROWS, TRASH_AND_FILE_ROWS, 'ALTER TABLE history ADD COLUMN via TEXT;', TEAM_REPORT_ROWS, LOOP_USAGE_ROWS, TEAM_ACTIVITY_ROWS, CHAT_MARK_ROWS]) open.exec(sql);
  const before = rowsOf(open);
  for (const [table, rows] of Object.entries(before)) assert.ok(rows.length, `the fixture needs a row in ${table}`);
  assert.equal(before.comments[0].token_id, undefined, 'this schema is from before comments kept their token');
  open.close();

  open = openDb(path);
  const fresh = openDb(':memory:');
  t.after(() => fresh.close());
  assert.deepEqual(schemaOf(open), schemaOf(fresh));
  const upgraded = rowsOf(open);
  assert.deepEqual(upgraded, { ...before, comments: before.comments.map((r) => ({ ...r, token_id: null, edited_at: null })) });
  assert.deepEqual(all(open, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);

  // The old comment reads as before, is not marked as corrected, and a removed and restored one keeps its text.
  const store = new Store(open);
  assert.deepEqual(store.comments('f1'), [{ id: 'c1', entity_id: 'f1', project_id: 'p1', author: 'You', body: 'Search should forgive typos.', at: '2026-01-10T10:00:00.000Z' }]);
  assert.equal(store.commentWithToken('c1')?.token_id, null);
  const comments = store.comments('f1');
  store.restore(store.removeComment('c1'));
  assert.deepEqual(store.comments('f1'), comments);
  assert.equal(store.restore('x1').title, 'Print a recipe');
  assert.deepEqual(store.comments('f3').map((c) => c.body), ['Maybe later.']);
  assert.equal(store.commentWithToken('c2')?.token_id, null);

  open.close();
  open = openDb(path);
  const settled = rowsOf(open);
  open.close();
  const bytes = readFileSync(path);
  open = openDb(path);
  assert.deepEqual(rowsOf(open), settled);
  open.close(); open = undefined;
  assert.ok(readFileSync(path).equals(bytes), 'the database file changed on the second open');
});
