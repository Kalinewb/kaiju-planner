import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { mcpClient } from './mcp-client.ts';

async function connect(t: test.TestContext, scope = 'drafts') {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call: rpc, kill } = mcpClient({ KAIJU_URL: url, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); });
  const http = async () => {
    const r = await fetch(`${url}/api/whoami`, { headers: { authorization: `Bearer ${token}` } });
    return { status: r.status, json: await r.json() as any };
  };
  const mcp = async () => {
    const r = await rpc('tools/call', { name: 'kaiju_whoami', arguments: {} });
    return JSON.parse(r.result.content[0].text);
  };
  return { db, rpc, http, mcp };
}

test('whoami: team_page is "off" until the AI team page is turned on, in the API and in kaiju_whoami', async (t) => {
  const { http, mcp } = await connect(t);
  const api = await http();
  assert.equal(api.status, 200);
  assert.equal(api.json.team_page, 'off');
  assert.equal(api.json.via, 'token'); assert.equal(api.json.name, 'loop'); assert.equal(api.json.scope, 'drafts'); // earlier fields unchanged
  const tool = await mcp();
  assert.equal(tool.team_page, 'off');
  assert.equal(tool.scope, 'drafts');
});

test('whoami: team_page is "on" while the AI team page is on, and goes back to "off"', async (t) => {
  const { db, http, mcp } = await connect(t, 'admin');
  saveExperimentalSettings(db, { team_page: true });
  assert.equal((await http()).json.team_page, 'on');
  const tool = await mcp();
  assert.equal(tool.team_page, 'on');
  assert.equal(tool.scope, 'admin');
  saveExperimentalSettings(db, { team_page: false });
  assert.equal((await http()).json.team_page, 'off');
  assert.equal((await mcp()).team_page, 'off');
});

test('whoami: the tool descriptions say team_page, and that a team report is refused while the page is off', async (t) => {
  const { rpc } = await connect(t);
  const { tools } = (await rpc('tools/list')).result;
  const names = tools.map((x: any) => x.name);
  assert.ok(names.includes('kaiju_whoami')); assert.ok(names.includes('kaiju_send_team_report'));
  const send = tools.find((x: any) => x.name === 'kaiju_send_team_report');
  assert.match(send.description, /refused while the page is off/);
  assert.deepEqual(Object.keys(send.inputSchema.properties), ['project_id', 'path']);
  assert.match(tools.find((x: any) => x.name === 'kaiju_whoami').description, /team_page/);
});
