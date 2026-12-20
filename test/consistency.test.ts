// Small claims match what Kaiju does: the technical debt help, the History filter, a failed move on the Roadmap,
// unknown relationship types and the MCP tool descriptions. Every earlier MCP tool and argument is still there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';
import { filterChoices } from '../web/src/history-view.ts';
import { mcpClient } from './mcp-client.ts';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const EARLIER_TOOLS: Record<string, string[]> = {
  kaiju_get_schema: [], kaiju_list_projects: [], kaiju_get_project: ['project_id'], kaiju_list_items: ['project_id', 'kind', 'status', 'feature_id', 'unfinished'], kaiju_get_item: ['id'],
  kaiju_bulk_import: ['dry_run', 'project_id', 'project', 'parts', 'features', 'tasks', 'phases', 'decisions', 'docs', 'debt', 'issues', 'pages', 'qa', 'links'],
  kaiju_add_item: ['project_id', 'kind', 'data'], kaiju_update_item: ['id', 'data'], kaiju_suggest_link: ['project_id', 'from_id', 'to_id', 'type', 'reason'],
  kaiju_set_status: ['id', 'status', 'note'], kaiju_add_comment: ['id', 'body'], kaiju_get_comments: ['id'], kaiju_delete_item: ['id', 'reason'],
  kaiju_list_trash: ['project_id'], kaiju_restore: ['trash_id'], kaiju_import_documents: ['project_id', 'files'], kaiju_upload_screenshots: ['project_id', 'items'],
  kaiju_send_team_report: ['project_id', 'path'], kaiju_get_design: ['part_id'], kaiju_list_issues: ['project_id', 'status', 'severity', 'part_id', 'inside', 'brief', 'limit'],
  kaiju_get_issue: ['id'], kaiju_issues_brief: ['project_id', 'status', 'part_id', 'inside'], kaiju_whoami: [], kaiju_needs_you: ['project_id'],
  kaiju_approve: ['id'], kaiju_approve_many: ['project_id', 'ids'], kaiju_close_issue: ['id', 'verdict', 'note'], kaiju_confirm_link: ['link_id'],
  kaiju_assistant_settings: ['enabled', 'model'], kaiju_get_brief: ['id'], kaiju_read_chat: ['project_id', 'since'], kaiju_mark_chat: ['message_id', 'state', 'note'],
};

async function tools(t: test.TestContext) {
  const { call, kill } = mcpClient({});
  t.after(() => { kill(); });
  const list = (await call('tools/list')).result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[];
  return new Map(list.map((x) => [x.name, x]));
}

test('the technical debt help does not claim that only you add items, because Claude Code can add drafts there', () => {
  assert.doesNotMatch(source('web/src/pages-misc.tsx'), /Only you add items/);
});

test('the History filter offers restored, commented and comment removed, also before any such entry is listed', () => {
  const choices = new Map(filterChoices([]).map((c) => [c.value, c.label]));
  assert.equal(choices.get('restored'), 'Restored');
  assert.equal(choices.get('commented'), 'Commented');
  assert.equal(choices.get('comment removed'), 'Comment removed');
});

test('the Roadmap moves a phase through api.ts and says in plain words when that fails', () => {
  const page = source('web/src/planning.tsx');
  assert.match(page, /try \{ await api\.reorder\(ids\); \} catch \(x\) \{ setErr\(`Could not move the phase /);
  assert.doesNotMatch(page, /\bfetch\(/);
});

test('POST /api/links refuses an unknown relationship type with a plain 400 and saves nothing', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  const project = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const [from_id, to_id] = ['A', 'B'].map((name) => store.create({ kind: 'feature', project_id: project, data: { name } }).id);
  for (const scope of ['drafts', 'admin']) {
    const { token } = new ApiTokens(db).create(scope, scope);
    for (const type of ['blocks', 'constructor', '', 7, undefined]) {
      const r = await app.request('/api/links', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' }, body: JSON.stringify({ project_id: project, from_id, to_id, type }) });
      assert.equal(r.status, 400, `${scope} ${String(type)}`);
      assert.match(((await r.json()) as { error: string }).error, /^This relationship type is not known\. Use "depends_on"/);
    }
  }
  assert.deepEqual(store.links(project), []);
});

test('MCP: every earlier tool is still there with the same arguments', async (t) => {
  const now = await tools(t);
  for (const [name, args] of Object.entries(EARLIER_TOOLS)) {
    assert.ok(now.has(name), `${name} is gone`);
    assert.deepEqual(Object.keys(now.get(name)!.inputSchema.properties), args, name);
  }
});

test('MCP: kaiju_set_status names every kind that has a status, issues included, with its allowed statuses', async (t) => {
  const text = (await tools(t)).get('kaiju_set_status')!.description;
  const names: Record<string, string> = { part: 'component', debt: 'debt item' };
  // A brief is made and approved in the app, and the connector does not list it as a record type.
  for (const def of Object.values(KINDS).filter((k) => k.statuses && k.kind !== 'brief')) {
    assert.ok(text.includes(` ${names[def.kind] ?? def.kind}: ${def.statuses!.join(', ')}.`), `${def.kind}: ${def.statuses!.join(', ')}`);
  }
});

test('MCP: descriptions say what the tools do today', async (t) => {
  const now = await tools(t);
  const of = (name: string) => now.get(name)!.description;
  assert.match(of('kaiju_get_project'), /issues, test checklists \(qa\), screenshots, design pages/);
  assert.match(of('kaiju_update_item'), /With a drafts or manager token[^.]*approved items and text the owner wrote are refused/);
  assert.match(of('kaiju_update_item'), /does not refuse an admin or full token/);
  assert.match(of('kaiju_bulk_import'), /With a manager token or stronger/);
  assert.match(of('kaiju_needs_you'), /edited since it was approved[\s\S]*"chat_waiting"/);
  assert.match(of('kaiju_import_documents'), /\.markdown/);
});
