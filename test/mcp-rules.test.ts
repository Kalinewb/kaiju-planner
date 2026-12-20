// The connector's rules are worded for the token's power level: the instructions at the start, kaiju_get_schema's
// "rules" and the issue briefs. When the level cannot be read, the most cautious (drafts) wording is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { assertBefore } from './text-order.ts';
import { mcpClient } from './mcp-client.ts';

// The rule lines every token had before the rules were worded per power level. Each one is kept for every level.
const EARLIER_RULES = `- KEEP THE PLANNER CURRENT. Whenever you finish or change something in a project this planner tracks (code, a plan, a fix, a test), update the planner in the same session: statuses, issues, tasks, roadmap, documents, QA results and screenshots, unless the owner told you not to. Never leave the planner behind the real state.
- Everything you write becomes an UNAPPROVED DRAFT labelled as written by Claude. Deleting needs a reason, goes to the trash first and can be restored. Changing a status (including Completed), commenting and deleting work only if the owner gave this token the "manager" power (or stronger). Without it those tools are refused.
- POWER LEVELS: drafts < manager < admin < full. Call kaiju_whoami to see yours. Each tool's description names the level it needs; a weaker token gets a refusal that names the level needed. Never ask the owner for a stronger token just to get past a refusal: tell them what you wanted to do and let them decide.
- With an admin or full token you CAN approve (kaiju_approve, kaiju_approve_many), set issues to Verified or Won't fix (kaiju_close_issue), confirm relationships (kaiju_confirm_link) and change assistant settings. Do that ONLY when the owner asked you to, in this session, for those items. Never approve your own drafts on your own initiative. Everything you do is recorded in the Change History under this token's name.
- Mark something Completed only when you have seen evidence (a merged commit, a passing check, the owner's word) and put that evidence in the note. Never mark something approved or done just because you added it.
- Do not invent. Import only what you can verify from the owner's material. Leave a field out rather than guessing. If something is unclear, ask the owner.
- Never overwrite text the owner wrote. The planner will refuse. Existing records with the same name are skipped, not changed.
- For existing work, put the real-world state in "status_hint" (it is recorded as an unverified note, not applied).
- Tasks can only be added to features the owner has approved. Tell the owner which tasks are waiting.
- ALWAYS run kaiju_bulk_import with dry_run=true first, show the owner the report, and only import for real after they agree.
- After importing, tell the owner what to review and approve in the app.
- QA issues: when asked to look at issues, read them with kaiju_list_issues, kaiju_get_issue or kaiju_issues_brief. Report problems you find with kaiju_add_item (kind "issue"). Suggest a fix by filling the empty "fix" field with kaiju_update_item (it is labelled as an AI suggestion and never overwrites the owner's text). After you actually fix something, comment what you changed and set "Fixed (needs retest)" with the commit in the note. Only the owner (or an admin/full token on the owner's explicit instruction) sets Verified or Won't fix.`.split('\n');
// Every tool and its arguments stay as they were.
const TOOLS: Record<string, string[]> = {
  kaiju_get_schema: [], kaiju_list_projects: [], kaiju_get_project: ['project_id'],
  kaiju_bulk_import: ['dry_run', 'project_id', 'project', 'parts', 'features', 'tasks', 'phases', 'decisions', 'docs', 'debt', 'issues', 'pages', 'qa', 'links'],
  kaiju_add_item: ['project_id', 'kind', 'data'], kaiju_update_item: ['id', 'data'], kaiju_suggest_link: ['project_id', 'from_id', 'to_id', 'type', 'reason'],
  kaiju_set_status: ['id', 'status', 'note'], kaiju_add_comment: ['id', 'body'], kaiju_get_comments: ['id'], kaiju_delete_item: ['id', 'reason'],
  kaiju_list_trash: ['project_id'], kaiju_restore: ['trash_id'], kaiju_import_documents: ['project_id', 'files'], kaiju_upload_screenshots: ['project_id', 'items'],
  kaiju_send_team_report: ['project_id', 'path'], kaiju_get_design: ['part_id'], kaiju_list_issues: ['project_id', 'status', 'severity', 'part_id', 'inside', 'brief', 'limit'],
  kaiju_get_issue: ['id'], kaiju_issues_brief: ['project_id', 'status', 'part_id', 'inside'], kaiju_whoami: [], kaiju_needs_you: ['project_id'],
  kaiju_approve: ['id'], kaiju_approve_many: ['project_id', 'ids'], kaiju_close_issue: ['id', 'verdict', 'note'], kaiju_confirm_link: ['link_id'],
  kaiju_assistant_settings: ['enabled', 'model'], kaiju_get_brief: ['id'],
  kaiju_list_items: ['project_id', 'kind', 'status', 'feature_id', 'unfinished'],
  kaiju_get_item: ['id'],
  kaiju_read_chat: ['project_id', 'since'],
  kaiju_mark_chat: ['message_id', 'state', 'note'],
  kaiju_changes_since: ['project_id', 'since'],
  kaiju_pages_from_code: ['project_id', 'part', 'files', 'dry_run'],
  kaiju_record_progress: ['entries'],
  kaiju_correct_comment: ['comment_id', 'body'],
  kaiju_new_ideas: ['project_id'],
  kaiju_see_pictures: ['id'],
};
const DELEGATION = /A STANDING DELEGATION from the owner also counts as the owner asking[^\n]*only when the owner gave it explicitly[^\n]*clearly covers those items[^\n]*Never infer one from this token's power level/;
const CAUTIOUS = /THIS TOKEN's power level is not known yet[^\n]*act as a "drafts" token[^\n]*do not change a status, comment, delete, restore, approve, close an issue/;
// Admin and full tokens can confirm relationships, so their own line says that one they add is only possible until confirmed.
const LINK_COUNTS = /THIS TOKEN has the "(admin|full)" power level\.[^\n]* A relationship you add through this token counts only when confirmed: it is saved as a possible one until you confirm it with kaiju_confirm_link or send it with confirmed true\./;

/** A home folder of its own, so what the connector remembers never touches yours. */
function home(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-rules-home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { HOME: dir, USERPROFILE: dir, levels: join(dir, '.kaiju-planner', 'levels.json') };
}

/** Starts the connector with these settings. rpc() waits up to `wait` ms for each answer (30 s unless given). */
function connector(t: test.TestContext, env: Record<string, string>, wait?: number) {
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', ...env });
  t.after(() => { kill(); });
  const rpc = (method: string, params?: unknown) => call(method, params, wait);
  const tool = async (name: string, args: unknown = {}) => { const r = await rpc('tools/call', { name, arguments: args }); assert.ok(!r.result.isError, r.result.content[0].text); return r.result.content[0].text as string; };
  const instructions = async () => (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result.instructions as string;
  return { rpc, tool, instructions };
}

/** A planner with one token of this power level, a project and one issue. */
async function planner(t: test.TestContext, scope: string) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const tokens = new ApiTokens(db);
  const { token } = tokens.create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Crash on start', problem: 'It crashes.' } }).id;
  const lastUsed = () => (tokens.list() as { last_used: string | null }[])[0].last_used;
  const { levels, ...folders } = home(t);
  return { env: { KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token, ...folders }, pid, issue, lastUsed, levels, token };
}

function keepsEveryEarlierRule(rules: string) {
  assert.match(rules, /^You are connected to the product owner's Kaiju Planner\.\nRULES \(the planner enforces them, and you must follow them in spirit too\):\n/);
  for (const line of EARLIER_RULES) assert.ok(rules.split('\n').includes(line), `kept: ${line.slice(0, 60)}`);
  assert.match(rules, /Never approve your own drafts on your own initiative\./);
}

/** Checks what is the same for every level, and returns the rules and both issue briefs for the level's own checks. */
async function wordedFor(t: test.TestContext, scope: string) {
  const p = await planner(t, scope);
  const plain = connector(t, p.env);
  const cautious = await plain.instructions();
  assert.equal(p.lastUsed(), null, 'an ordinary start still asks the planner nothing');
  assert.match(cautious, CAUTIOUS); keepsEveryEarlierRule(cautious);
  const rules = JSON.parse(await plain.tool('kaiju_get_schema')).rules as string;
  keepsEveryEarlierRule(rules);
  assert.match(rules, new RegExp(`THIS TOKEN has the "${scope}" power level`));
  assert.doesNotMatch(rules, /not known yet/);
  assert.equal(await connector(t, { ...p.env, KAIJU_CHECK: '1' }).instructions(), rules, 'the check start already knows the level');
  // The check start remembered the level, so every later start is worded for it and still asks the planner nothing.
  const remembered = readFileSync(p.levels, 'utf8');
  assert.ok(!remembered.includes(p.token) && !remembered.includes(p.token.slice(4)), 'the token is never written down');
  const before = p.lastUsed();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await connector(t, p.env).instructions(), rules, 'a later start is worded for the level');
  assert.equal(p.lastUsed(), before, 'a later start still asks the planner nothing');
  const tools = (await plain.rpc('tools/list')).result.tools;
  assert.deepEqual(Object.fromEntries(tools.map((x: any) => [x.name, Object.keys(x.inputSchema.properties)])), TOOLS);
  const one = JSON.parse(await plain.tool('kaiju_get_issue', { id: p.issue })).markdown as string;
  const all = JSON.parse(await plain.tool('kaiju_issues_brief', { project_id: p.pid })).markdown as string;
  assert.equal(one.split('\n')[2], all.split('\n')[2], 'both briefs say the same');
  return { rules, brief: one.split('\n')[2] };
}

test('MCP rules for a "drafts" token: what it cannot do, and only the owner closes issues', async (t) => {
  const { rules, brief } = await wordedFor(t, 'drafts');
  assert.match(rules, /You cannot change a status, comment, delete, restore, approve, close an issue, confirm a relationship or change settings: those tools are refused\. When one of those is needed, tell the owner/);
  assert.doesNotMatch(rules, /STANDING DELEGATION/);
  assert.match(brief, /Do not mark an issue Verified: only the owner can\./);
  assert.match(brief, /This token cannot change an issue's status/);
  assert.doesNotMatch(brief, /delegation/i);
  assert.doesNotMatch(rules, /counts only when confirmed/);
});

test('MCP rules for a "manager" token: statuses and comments yes, approving and closing issues no', async (t) => {
  const { rules, brief } = await wordedFor(t, 'manager');
  assert.match(rules, /you can change statuses \(with an evidence note\), comment, delete records other than whole projects/);
  assert.match(rules, /You cannot approve, set issues to Verified or Won't fix, confirm a relationship, change settings, send AI team reports or delete a whole project: those tools are refused\./);
  assert.doesNotMatch(rules, /STANDING DELEGATION/);
  assert.match(brief, /Do not mark an issue Verified: only the owner can\./);
  assert.match(brief, /set "Fixed \(needs retest\)" with the commit/);
  assert.doesNotMatch(brief, /delegation/i);
  assert.doesNotMatch(rules, /counts only when confirmed/);
});

test('MCP rules for an "admin" token: it can approve, only on the owner\'s say-so, and an explicit standing delegation counts', async (t) => {
  const { rules, brief } = await wordedFor(t, 'admin');
  assert.match(rules, /except change the password and create, list or revoke tokens/);
  assert.match(rules, /Being able to do something is not permission to do it/);
  assert.match(rules, DELEGATION);
  assertBefore(rules, 'Do that ONLY when the owner asked you to', 'A STANDING DELEGATION', 'the delegation follows the rule it widens');
  assert.match(rules, /Without one, the rule above stands: never approve your own drafts on your own initiative\./);
  assert.match(rules, LINK_COUNTS);
  assert.equal(rules.split('counts only when confirmed').length, 2, 'said once, on the token\'s own line');
  assert.match(brief, /only the owner decides that\. This token can close issues, but only on the owner's say-so for these issues[^\n]*standing delegation the owner gave explicitly[^\n]*The token's power level alone is never that say-so\./);
});

test('MCP rules for a "full" token: everything, the same say-so rule, and no password or token changes unasked', async (t) => {
  const { rules, brief } = await wordedFor(t, 'full');
  assert.match(rules, /including changing the password and creating or revoking tokens/);
  assert.match(rules, /Never change the password or the tokens unless the owner asked you to, in this session\./);
  assert.match(rules, DELEGATION);
  assert.match(brief, /The token's power level alone is never that say-so\./);
  assert.match(rules, LINK_COUNTS);
  assert.equal(rules.split('counts only when confirmed').length, 2, 'said once, on the token\'s own line');
});

test('MCP rules when the power level cannot be read: the cautious drafts wording, and startup is never held up', async (t) => {
  // a planner that knows the record types but will not say who is asking
  let whoami: 'fail' | 'odd' | 'hang' = 'fail';
  const fake = createServer((req, res) => {
    if (req.url === '/api/kinds') { res.setHeader('content-type', 'application/json'); return res.end('{}'); }
    if (req.url === '/api/whoami' && whoami === 'hang') return; // never answers
    if (req.url === '/api/whoami' && whoami === 'odd') { res.setHeader('content-type', 'application/json'); return res.end('{"via":"login","scope":"owner"}'); }
    res.statusCode = 500; res.end('{"error":"broken"}');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  t.after(() => { fake.closeAllConnections(); fake.close(); });
  const { levels, ...folders } = home(t);
  const env = { KAIJU_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, KAIJU_TOKEN: 'kpt_' + 'a'.repeat(30), ...folders };
  const cautiousEverywhere = (rules: string) => {
    keepsEveryEarlierRule(rules);
    assert.match(rules, CAUTIOUS);
    assert.doesNotMatch(rules, /THIS TOKEN has the|STANDING DELEGATION/);
    assert.doesNotMatch(rules, /counts only when confirmed/);
  };
  const c = connector(t, env);
  cautiousEverywhere(await c.instructions());
  cautiousEverywhere(JSON.parse(await c.tool('kaiju_get_schema')).rules);
  whoami = 'odd';
  cautiousEverywhere(JSON.parse(await c.tool('kaiju_get_schema')).rules);
  // the check start with a planner that cannot be reached, and with one that never answers
  cautiousEverywhere(await connector(t, { ...env, KAIJU_URL: 'http://127.0.0.1:1', KAIJU_CHECK: '1' }).instructions());
  whoami = 'hang';
  const started = Date.now();
  cautiousEverywhere(await connector(t, { ...env, KAIJU_CHECK: '1' }, 9000).instructions());
  assert.ok(Date.now() - started < 8000, 'answers once the 5 second wait is over');
  assert.ok(!existsSync(levels), 'a check start that learned nothing remembers nothing');
  // A later start with nothing usable remembered stays cautious: an unreadable file, an unknown level, another token.
  mkdirSync(join(folders.HOME, '.kaiju-planner'));
  const key = createHash('sha256').update(`${env.KAIJU_URL}\n${env.KAIJU_TOKEN}`).digest('hex');
  for (const remembered of ['not json', '["full"]', JSON.stringify({ x: 'full' }), JSON.stringify({ [key]: 'owner' })]) {
    writeFileSync(levels, remembered);
    cautiousEverywhere(await connector(t, env).instructions());
  }
  writeFileSync(levels, JSON.stringify({ [key]: 'full' }));
  assert.match(await connector(t, env).instructions(), /THIS TOKEN has the "full" power level/, 'this token\'s own entry is used');
  // A check start reads afresh: when it cannot, it is cautious, whatever was remembered before.
  whoami = 'fail';
  cautiousEverywhere(await connector(t, { ...env, KAIJU_CHECK: '1' }).instructions());
});

test('MCP rules: an issue brief the owner copies in the app keeps the cautious wording', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const home = { 'x-forwarded-for': '192.168.1.5' };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Crash' } }).id;
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { ...home, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  for (const path of [`/api/entities/${issue}/issue-brief`, `/api/projects/${pid}/issues-brief`]) {
    const md = (await (await app.request(path, { headers: { ...home, cookie } })).json()).markdown as string;
    assert.equal(md.split('\n')[2], '> How to read this: each issue says what is wrong and, where the owner or Claude proposed one, a suggested fix. A fix marked **AI suggestion** is an idea, not an instruction. If something is unclear, ask the owner. Do not mark an issue Verified: only the owner can.');
  }
});
