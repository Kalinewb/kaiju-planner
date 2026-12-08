// kaiju_get_schema lists the page element types of shared/uikit.ts (short), so a design page can be drawn
// without reading source files; the old parts of the answer stay, and an older planner without the list still answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { ELEMENTS, parseElements } from '../shared/uikit.ts';
import { mcpClient } from './mcp-client.ts';

function connector(t: test.TestContext, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-elements-home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { call: rpc, kill } = mcpClient({ KAIJU_CHECK: '', HOME: dir, USERPROFILE: dir, ...env });
  t.after(() => { kill(); });
  const tool = async (name: string, args: unknown = {}) => { const r = await rpc('tools/call', { name, arguments: args }); assert.ok(!r.result.isError, r.result.content[0].text); return JSON.parse(r.result.content[0].text); };
  return { rpc, tool };
}

async function planner(t: test.TestContext, scope: string) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  return { KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token };
}

test('kaiju_get_schema lists every page element type with its properties, and keeps its other fields', async (t) => {
  const schema = await connector(t, await planner(t, 'drafts')).tool('kaiju_get_schema');
  assert.ok(schema.rules && schema.kinds.feature && schema.kinds.page, 'the earlier fields stay');
  assert.deepEqual(schema.link_types, ['depends_on', 'related']);
  const types = schema.page_elements.types as { type: string; label: string; props: { key: string; type: string; options?: string[] }[] }[];
  assert.deepEqual(types.map((e) => e.type), ELEMENTS.map((e) => e.type));
  for (const def of ELEMENTS) {
    const got = types.find((e) => e.type === def.type)!;
    assert.equal(got.label, def.label);
    assert.deepEqual(got.props.map((p) => p.key), def.props.map((p) => p.key), def.type);
    for (const p of def.props) {
      const q = got.props.find((x) => x.key === p.key)!;
      assert.equal(q.type, p.type);
      assert.deepEqual(q.options, p.options);
    }
    assert.deepEqual(Object.keys(got).sort(), ['label', 'props', 'type'], 'kept short: no long help text');
  }
  const row = types.find((e) => e.type === 'row')!;
  assert.deepEqual(row.props.find((p) => p.key === 'toggle')!.options, ['none', 'off', 'on']);
  assert.ok(JSON.stringify(schema.page_elements).length < 30000, 'short');
  // What the answer says is enough to draw a page the planner accepts.
  const els = types.slice(0, 3).map((e) => ({ type: e.type, props: {} }));
  assert.equal(parseElements(JSON.stringify(els)).length, 3);
  assert.match(schema.page_elements.help, /JSON string/);
});

test('every token level can read the element types', async (t) => {
  for (const scope of ['drafts', 'manager', 'admin', 'full']) {
    const schema = await connector(t, await planner(t, scope)).tool('kaiju_get_schema');
    assert.ok(schema.page_elements.types.length > 10, scope);
  }
});

test('kaiju_add_item and kaiju_get_design point to the element types', async (t) => {
  const c = connector(t, await planner(t, 'drafts'));
  const tools = (await c.rpc('tools/list')).result.tools as { name: string; description: string }[];
  for (const n of ['kaiju_add_item', 'kaiju_get_design', 'kaiju_get_schema'])
    assert.match(tools.find((x) => x.name === n)!.description, /page_elements/, n);
});

test('a planner without the element list still answers kaiju_get_schema, without it', async (t) => {
  const fake = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/kinds') return res.end('{}');
    res.statusCode = req.url === '/api/page-elements' ? 404 : 500; res.end('{"error":"no"}');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  t.after(() => { fake.closeAllConnections(); fake.close(); });
  const schema = await connector(t, { KAIJU_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, KAIJU_TOKEN: 'kpt_' + 'a'.repeat(30) }).tool('kaiju_get_schema');
  assert.ok(schema.rules && schema.kinds && schema.link_types);
  assert.equal(schema.page_elements, undefined);
});
