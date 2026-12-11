// "Report an issue" no longer offers the type Idea: an idea is a new feature, added with Quick add, so it does not
// count as an open issue. Issues that already have the type Idea, and the API and MCP, keep working.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import type { AddressInfo } from 'node:net';
import { createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { serve } from '@hono/node-server';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';
import { draw } from './fake-page.ts';
import { mcpClient } from './mcp-client.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// Drawing a screen swaps fetch for a stand-in, so keep the real one for talking to the planner.
const realFetch = globalThis.fetch;
const editorFile: string = '../web/src/EntityEditor.tsx';
const { EntityEditor } = await import(editorFile);

/** The words offered in the "What kind of problem?" list of an issue form, new or for a saved issue. */
async function offered(t: TestContext, entity?: unknown) {
  const router = createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { kind: 'issue', projectId: 'p1', entity, onSaved: () => {} }) }]);
  const box = await draw(t, createElement(RouterProvider, { router }), () => []);
  const list = box.all().find((n) => n.attributes.id === 'f-type');
  assert.ok(list, 'the form has the type list');
  return { words: list.options.map((o) => o.textContent), help: box.textContent };
}

async function planner(t: TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'manager');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = mkdtempSync(join(tmpdir(), 'kaiju-idea-'));
  const { call, kill } = mcpClient({ HOME: home, USERPROFILE: home, KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); rmSync(home, { recursive: true, force: true }); });
  const tool = async (name: string, args: unknown) => {
    const m = await call('tools/call', { name, arguments: args });
    assert.ok(!m.result.isError, m.result.content[0].text); return JSON.parse(m.result.content[0].text);
  };
  const pid = store.create({ kind: 'project', data: { name: 'Shed' } }).id;
  return { store, pid, tool, url, token };
}

test('Report an issue offers every type but Idea, and says where an idea goes', async (t) => {
  const view = await offered(t);
  assert.deepEqual(view.words, ['Bug', 'Visual / UX', 'Performance', 'Docs', 'Question']);
  assert.match(view.help, /Use Quick add and pick Idea/);
});

test('an issue that already has the type Idea still shows it, so saving does not change it', async (t) => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'Shed' } }).id;
  const old = store.create({ kind: 'issue', project_id: pid, data: { name: 'Add a dark mode', type: 'Idea' } });
  const view = await offered(t, old);
  assert.ok(view.words.includes('Idea'));
  assert.equal(view.words.length, 6);
  // Other issues of the same project do not get it.
  const other = store.create({ kind: 'issue', project_id: pid, data: { name: 'Door sticks', type: 'Bug' } });
  assert.ok(!(await offered(t, other)).words.includes('Idea'));
});

test('the type Idea is still a valid value in the schema the API and MCP describe', () => {
  const f = KINDS.issue.fields.find((x) => x.key === 'type')!;
  assert.ok(f.options!.includes('Idea'));
  assert.deepEqual(f.retired, ['Idea']);
});

test('an existing Idea issue still loads, lists and saves; the API and MCP still accept type Idea', async (t) => {
  const { store, pid, tool, url, token } = await planner(t);
  const old = store.create({ kind: 'issue', project_id: pid, data: { name: 'Add a dark mode', type: 'Idea', severity: 'Low' } });
  const api = (path: string, init?: RequestInit) => realFetch(`${url}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } });

  // Loads and lists.
  const got = await api(`/api/entities/${old.id}`);
  assert.equal(got.status, 200);
  assert.equal(((await got.json()) as any).entity.data.type, 'Idea');
  const listed = (await (await api(`/api/entities?project=${pid}&kind=issue`)).json()) as any[];
  assert.equal(listed.find((e) => e.id === old.id).data.type, 'Idea');
  const rows = await tool('kaiju_list_issues', { project_id: pid });
  assert.equal(JSON.stringify(rows).includes(old.id), true);
  assert.match((await tool('kaiju_get_issue', { id: old.id })).markdown, /Add a dark mode/);

  // Saves: an edit to another field keeps the type.
  const saved = await api(`/api/entities/${old.id}`, { method: 'PATCH', body: JSON.stringify({ data: { fix: 'Add a theme switch.' } }) });
  assert.equal(saved.status, 200);
  assert.equal(store.get(old.id).data.type, 'Idea');
  assert.equal(store.get(old.id).data.fix, 'Add a theme switch.');

  // The API still accepts the type on a new issue and on a change.
  const made = await api('/api/entities', { method: 'POST', body: JSON.stringify({ kind: 'issue', project_id: pid, data: { name: 'Via API', type: 'Idea' } }) });
  assert.equal(made.status, 201);
  assert.equal(((await made.json()) as any).data.type, 'Idea');
  // A connector token may fill an empty field, but not replace what the owner wrote, so this issue has no type yet.
  const bug = store.create({ kind: 'issue', project_id: pid, data: { name: 'Door sticks' } });
  assert.equal((await api(`/api/entities/${bug.id}`, { method: 'PATCH', body: JSON.stringify({ data: { type: 'Idea' } }) })).status, 200);
  assert.equal(store.get(bug.id).data.type, 'Idea');

  // MCP too, and its schema still lists Idea.
  const viaMcp = await tool('kaiju_add_item', { project_id: pid, kind: 'issue', data: { name: 'Via MCP', type: 'Idea' } });
  assert.equal(store.get(viaMcp.id ?? viaMcp.entity?.id).data.type, 'Idea');
  const schema = await tool('kaiju_get_schema', {});
  assert.ok(schema.kinds.issue.fields.find((f: any) => f.key === 'type').options.includes('Idea'));
});
