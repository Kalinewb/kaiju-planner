import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/pages-misc.tsx';
const { TeamPageSwitch } = await import(page);

async function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const req = async (method: string, path: string, body?: string, hdr: Record<string, string> = {}) => {
    const res = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...hdr }, body });
    const text = await res.text();
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', json: text ? JSON.parse(text) : null };
  };
  const { cookie } = await req('POST', '/api/auth/login', JSON.stringify({ password: 'correct horse battery' }));
  const send = (hdr: Record<string, string>) => (method: string, body?: unknown) => req(method, '/api/experimental', body === undefined ? undefined : JSON.stringify(body), hdr);
  const owner = send({ cookie });
  const token = async (scope: string) => {
    const r = await req('POST', '/api/tokens', JSON.stringify({ name: scope, scope }), { cookie });
    return send({ authorization: `Bearer ${r.json.token}` });
  };
  return { db, req, cookie, owner, token, anonymous: send({}) };
}

test('experimental: needs a login', async () => {
  const { anonymous, owner } = await setup();
  assert.equal((await anonymous('GET')).status, 401);
  assert.equal((await anonymous('POST', { team_page: true })).status, 401);
  assert.equal((await owner('GET')).json.team_page, false);
});

test('experimental: the AI team page is off until someone turns it on', async () => {
  const { owner } = await setup();
  const r = await owner('GET');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

test('experimental: the owner can turn it on and off, and it is saved', async () => {
  const { owner, db } = await setup();
  const saved = () => (db.prepare("SELECT value FROM settings WHERE key='exp_team_page'").get() as { value: string }).value;
  for (const [team_page, value] of [[true, '1'], [false, '0']] as const) {
    const r = await owner('POST', { team_page });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await owner('GET')).json, { team_page, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.equal(saved(), value);
  }
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token can read the setting but not change it`, async () => {
    const { owner, token } = await setup();
    const agent = await token(scope);
    assert.deepEqual((await agent('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    const r = await agent('POST', { team_page: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.match(r.json.error, /this needs "admin"/);
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change the setting, and the history says so`, async () => {
    const { owner, token, db } = await setup();
    const agent = await token(scope);
    const r = await agent('POST', { team_page: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page: true, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await agent('GET')).json, { team_page: true, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await owner('GET')).json, { team_page: true, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.ok(db.prepare("SELECT 1 FROM history WHERE summary='Changed the experimental settings'").get());
  });
}

test('experimental: anything that is not true or false is refused in plain words and changes nothing', async () => {
  const { owner, req, cookie } = await setup();
  await owner('POST', { team_page: true });
  for (const body of [{}, { team_page: 'false' }, { team_page: 0 }, { team_page: null }, [false], 'false']) {
    const r = await owner('POST', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.match(r.json.error, /Send/);
  }
  const broken = await req('POST', '/api/experimental', 'not json', { cookie });
  assert.equal(broken.status, 400);
  assert.deepEqual((await owner('GET')).json, { team_page: true, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

test('experimental: Chat is saved by itself and keeps the AI team page and what it received', async () => {
  const { owner, db, req, cookie } = await setup();
  const pid = (await req('POST', '/api/entities', JSON.stringify({ kind: 'project', data: { name: 'P' } }), { cookie })).json.id;
  await owner('POST', { team_page: true });
  db.prepare('INSERT INTO team_reports (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  db.prepare('INSERT INTO loop_usage (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  const r = await owner('POST', { chat: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { team_page: true, chat: true, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM loop_usage').get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_chat'").get() as { value: string }).value, '1');
  // Turning the AI team page off still clears what it received, and leaves Chat alone.
  assert.deepEqual((await owner('POST', { team_page: false })).json, { team_page: false, chat: true, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM loop_usage').get() as { n: number }).n, 0);
});

test('experimental: one wrong value among several changes nothing', async () => {
  const { owner } = await setup();
  const r = await owner('POST', { chat: true, team_page: 'x' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Nothing was changed/);
  assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  const empty = await owner('POST', {});
  assert.equal(empty.json.error, 'Nothing was changed. Send "team_page", "chat", "read_first", "four_places" or "theme_choice" as true (on) or false (off).');
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token cannot change Chat`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { chat: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change Chat`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { chat: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page: false, chat: true, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: true, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

test('experimental: the switch in Settings is labelled, finger-sized and shows its state', () => {
  const html = (on: boolean) => renderToStaticMarkup(createElement(TeamPageSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /AI team page\..*Turning it off deletes the last update it received\.<\/span><\/label>$/);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
});

test('experimental: Read first is saved by itself and leaves the AI team page, Chat and what it received alone', async () => {
  const { owner, db, req, cookie } = await setup();
  const pid = (await req('POST', '/api/entities', JSON.stringify({ kind: 'project', data: { name: 'P' } }), { cookie })).json.id;
  await owner('POST', { team_page: true });
  await owner('POST', { chat: true });
  db.prepare('INSERT INTO team_reports (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  db.prepare('INSERT INTO loop_usage (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  const r = await owner('POST', { read_first: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { team_page: true, chat: true, read_first: true, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM loop_usage').get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_read_first'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner('POST', { read_first: false })).json, { team_page: true, chat: true, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

test('experimental: a Read first value that is not true or false changes nothing', async () => {
  const { owner } = await setup();
  const r = await owner('POST', { read_first: 'yes' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /"read_first"/);
  assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token cannot change Read first`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { read_first: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change Read first`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { read_first: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page: false, chat: false, read_first: true, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: true, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

test('experimental: the Read first switch in Settings is labelled, finger-sized and shows its state', async () => {
  const { ReadFirstSwitch } = await import(page);
  const html = (on: boolean) => renderToStaticMarkup(createElement(ReadFirstSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /Read first\./);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
});

test('experimental: Four places is saved by itself and leaves the other switches and the team rows alone', async () => {
  const { owner, db, req, cookie } = await setup();
  const pid = (await req('POST', '/api/entities', JSON.stringify({ kind: 'project', data: { name: 'P' } }), { cookie })).json.id;
  await owner('POST', { team_page: true });
  await owner('POST', { chat: true });
  await owner('POST', { read_first: true });
  db.prepare('INSERT INTO team_reports (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  db.prepare('INSERT INTO loop_usage (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  const r = await owner('POST', { four_places: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { team_page: true, chat: true, read_first: true, four_places: true, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM loop_usage').get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_four_places'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner('POST', { four_places: false })).json, { team_page: true, chat: true, read_first: true, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

test('experimental: a Four places value that is not true or false changes nothing', async () => {
  const { owner } = await setup();
  const r = await owner('POST', { four_places: 'yes' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /"four_places"/);
  assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token cannot change Four places`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { four_places: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change Four places`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { four_places: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page: false, chat: false, read_first: false, four_places: true, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.deepEqual((await owner('GET')).json, { team_page: false, chat: false, read_first: false, four_places: true, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  });
}

test('experimental: One project list is off by default, saved by itself and leaves the other switches and the team rows alone', async () => {
  const { owner, db, req, cookie } = await setup();
  const pid = (await req('POST', '/api/entities', JSON.stringify({ kind: 'project', data: { name: 'P' } }), { cookie })).json.id;
  assert.equal((await owner('GET')).json.one_project_list, false);
  await owner('POST', { team_page: true });
  await owner('POST', { chat: true });
  await owner('POST', { read_first: true });
  await owner('POST', { four_places: true });
  db.prepare('INSERT INTO team_reports (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  db.prepare('INSERT INTO loop_usage (project_id, received_at, body) VALUES (?,?,?)').run(pid, 'now', '{}');
  const r = await owner('POST', { one_project_list: true, chat_receipts: false });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { team_page: true, chat: true, read_first: true, four_places: true, one_project_list: true, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM team_reports').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM loop_usage').get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_one_project_list'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner('POST', { one_project_list: false, chat_receipts: false })).json, { team_page: true, chat: true, read_first: true, four_places: true, one_project_list: false, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token cannot change One project list`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { one_project_list: true, chat_receipts: false });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.equal((await owner('GET')).json.one_project_list, false);
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change One project list`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { one_project_list: true, chat_receipts: false });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { team_page: false, chat: false, read_first: false, four_places: false, one_project_list: true, chat_receipts: false, quick_answers: false, team_live: false, team_spend: false, keep_mine: false, theme_choice: false, offline_notes: false, brief_page: false, next_step: false, away_summary: false, print_plan: false, build_order: false, pages_from_code: false, paste_list: false, daily_copies: false, what_changed: false, phone_link: false, comment_edit: false, plan_copies: false, idea_box: false, idea_replies: false, issue_pictures: false, try_it: false, planner_room: false, share_to: false });
    assert.equal((await owner('GET')).json.one_project_list, true);
  });
}

test('the four Experimental switches are separate rows, each tick box level with the first line of its text', async () => {
  const mod = await import(page);
  for (const name of ['TeamPageSwitch', 'ChatSwitch', 'ReadFirstSwitch', 'FourPlacesSwitch']) {
    const html = renderToStaticMarkup(createElement(mod[name], { on: false, busy: false, onChange: () => {} }));
    // py-2.5 around a 24px line keeps a one-line row 44px tall, with the same room above and below as a longer one.
    assert.match(html, /^<label class="[^"]*\bmin-h-11\b[^"]*\bitems-start\b[^"]*\bpy-2\.5\b[^"]*"><input type="checkbox" role="switch" class="mt-0\.5 /, name);
  }
  const source = readFileSync(new URL(page, import.meta.url), 'utf8');
  assert.match(source, /<div className="space-y-2"><TeamPageSwitch [^\n]*<FourPlacesSwitch [^\n]*?\/><\/div>/);
});

test('experimental: Light or dark in Settings is off by default', async () => {
  const { owner } = await setup();
  assert.equal((await owner('GET')).json.theme_choice, false);
});

test('experimental: turning on Light or dark in Settings changes only that switch', async () => {
  const { owner, db } = await setup();
  await owner('POST', { chat: true });
  const before = (await owner('GET')).json;
  const r = await owner('POST', { theme_choice: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, theme_choice: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_theme_choice'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner('POST', { theme_choice: false, offline_notes: false })).json, before);
});

for (const scope of ['drafts', 'manager']) {
  test(`experimental: a ${scope} token cannot change Light or dark in Settings`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { theme_choice: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.needs_scope, 'admin');
    assert.equal((await owner('GET')).json.theme_choice, false);
  });
}

for (const scope of ['admin', 'full']) {
  test(`experimental: ${/^a/.test(scope) ? 'an' : 'a'} ${scope} token can change Light or dark in Settings`, async () => {
    const { owner, token } = await setup();
    const r = await (await token(scope))('POST', { theme_choice: true });
    assert.equal(r.status, 200);
    assert.equal((await owner('GET')).json.theme_choice, true);
  });
}

test('experimental: Brief as a page is off by default, and turning it on changes only that switch', async () => {
  const { owner, db } = await setup();
  await owner('POST', { chat: true });
  const before = (await owner('GET')).json;
  assert.equal(before.brief_page, false);
  const r = await owner('POST', { brief_page: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, brief_page: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_brief_page'").get() as { value: string }).value, '1');
  assert.deepEqual((await owner('POST', { brief_page: false, next_step: false })).json, before);
});

test('experimental: next_step is off by default and saves on its own', async () => {
  const { owner, db } = await setup();
  await owner('POST', { chat: true });
  const before = (await owner('GET')).json;
  assert.equal(before.next_step, false);
  const r = await owner('POST', { next_step: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, next_step: true });
  assert.deepEqual((await owner('GET')).json, { ...before, next_step: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_next_step'").get() as { value: string }).value, '1');
  const wrong = await owner('POST', { next_step: 'yes' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /"next_step"/);
  assert.deepEqual((await owner('GET')).json, { ...before, next_step: true });
});

test('experimental: While you were away is off by default and saves on its own', async () => {
  const { owner, db } = await setup();
  const before = (await owner('GET')).json;
  assert.equal(before.away_summary, false);
  const r = await owner('POST', { away_summary: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, away_summary: true });
  assert.deepEqual((await owner('GET')).json, { ...before, away_summary: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_away_summary'").get() as { value: string }).value, '1');
  const wrong = await owner('POST', { away_summary: 'yes' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /"away_summary"/);
  assert.deepEqual((await owner('GET')).json, { ...before, away_summary: true });
});

test('experimental: Print your plan is off by default and saves on its own', async () => {
  const { owner, db } = await setup();
  await owner('POST', { chat: true });
  const before = (await owner('GET')).json;
  assert.equal(before.print_plan, false);
  const r = await owner('POST', { print_plan: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, print_plan: true });
  assert.deepEqual((await owner('GET')).json, { ...before, print_plan: true });
  assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_print_plan'").get() as { value: string }).value, '1');
  const wrong = await owner('POST', { print_plan: 'yes' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /"print_plan"/);
  assert.deepEqual((await owner('GET')).json, { ...before, print_plan: true });
});

test('experimental: Build order is off by default, saves on its own, and a value that is not true or false is refused', async () => {
  const { owner, db } = await setup();
  const before = (await owner('GET')).json;
  assert.equal(before.build_order, false);
  const saved = () => (db.prepare("SELECT value FROM settings WHERE key='exp_build_order'").get() as { value: string }).value;
  const r = await owner('POST', { build_order: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ...before, build_order: true });
  assert.deepEqual((await owner('GET')).json, { ...before, build_order: true });
  assert.equal(saved(), '1');
  const wrong = await owner('POST', { build_order: 'no' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /"build_order"/);
  assert.equal(saved(), '1');
  assert.deepEqual((await owner('POST', { build_order: false })).json, before);
  assert.equal(saved(), '0');
});

test('experimental: Pages from code is off by default and saves on its own', async () => {
  const { owner, db } = await setup();
  const before = (await owner('GET')).json;
  assert.equal(before.pages_from_code, false);
  for (const [pages_from_code, value] of [[true, '1'], [false, '0']] as const) {
    const r = await owner('POST', { pages_from_code });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ...before, pages_from_code });
    assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_pages_from_code'").get() as { value: string }).value, value);
  }
});

test('experimental: Paste a list is off by default and saves on its own', async () => {
  const { owner, db } = await setup();
  const before = (await owner('GET')).json;
  assert.equal(before.paste_list, false);
  for (const [paste_list, value] of [[true, '1'], [false, '0']] as const) {
    const r = await owner('POST', { paste_list });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ...before, paste_list });
    assert.equal((db.prepare("SELECT value FROM settings WHERE key='exp_paste_list'").get() as { value: string }).value, value);
  }
});
