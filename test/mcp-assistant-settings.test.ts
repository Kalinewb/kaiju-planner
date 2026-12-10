import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import type { TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { mcpClient } from './mcp-client.ts';

const PASSWORD = 'correct horse battery';
const KEY = 'sk-ant-test-Zq7Xw2Lm9Rt4Vb8Nc3Hd6Fy1';
const HINT = `…${KEY.slice(-4)}`;
const TOOL = 'kaiju_assistant_settings';

/** A planner on a real port, with the connector using a token of `scope`. */
async function start(scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PASSWORD);
  const { token } = new ApiTokens(db).create('agent', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call, kill } = mcpClient({ KAIJU_URL: url, KAIJU_TOKEN: token });
  const tool = async (args: object) => {
    const m = await call('tools/call', { name: TOOL, arguments: args });
    return { err: !!m.result.isError, text: m.result.content[0].text as string };
  };
  // The owner, logged in as in the app, saves an API key.
  const saveKey = async () => {
    const login = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const saved = await fetch(`${url}/api/ai/settings`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ apiKey: KEY }) });
    assert.equal(saved.status, 200, await saved.text());
  };
  return { tool, saveKey, stop: () => { kill(); server.close(); } };
}

test('assistant settings tool: refused with no key, then switches on and off, and never shows the key', async () => {
  const { tool, saveKey, stop } = await start('admin');
  try {
    const refused = await tool({ enabled: true });
    assert.ok(refused.err, refused.text);
    assert.match(refused.text, /^Add an API key first\./);
    const before = JSON.parse((await tool({})).text);
    assert.equal(before.enabled, false); assert.equal(before.hasKey, false);

    await saveKey();
    const replies: string[] = [];
    const reply = async (args: object) => {
      const r = await tool(args);
      assert.ok(!r.err, r.text);
      replies.push(r.text);
      return JSON.parse(r.text);
    };
    // The status hides "enabled" while there is no key, so this is what shows the refused switch was not stored.
    assert.equal((await reply({})).enabled, false);

    assert.equal((await reply({ enabled: true })).enabled, true);
    assert.equal((await reply({})).enabled, true);
    assert.equal((await reply({ enabled: false })).enabled, false);
    assert.equal((await reply({})).enabled, false);
    const model = (await reply({})).models[1];
    assert.equal((await reply({ model })).model, model);

    for (const text of replies) {
      assert.equal(JSON.parse(text).keyHint, HINT);
      assert.ok(!text.includes(KEY), text);
      assert.ok(!text.includes(KEY.slice(-5)), text); // no more of the key than the hint's four characters
      assert.ok(!text.includes('sk-ant-'), text);
    }
  } finally { stop(); }
});

for (const scope of ['drafts', 'manager'] as const) {
  test(`assistant settings tool: a ${scope} token can neither read nor change them`, async () => {
    const { tool, saveKey, stop } = await start(scope);
    try {
      await saveKey();
      for (const args of [{}, { enabled: true }, { enabled: false }, { model: 'claude-opus-5-5' }]) {
        const r = await tool(args);
        assert.ok(r.err, r.text);
        assert.match(r.text, new RegExp(`has the "${scope}" power level and this needs "admin"`));
        assert.match(r.text, /need an "admin" token/);
        assert.ok(!r.text.includes(KEY) && !r.text.includes(HINT), r.text);
      }
    } finally { stop(); }
  });
}
