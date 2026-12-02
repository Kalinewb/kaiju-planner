// Re-sending text a token did not change must not make Claude its writer. Otherwise a drafts token could then overwrite it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens, type TokenScope } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

async function planner(scope: TokenScope) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  const tokens = new ApiTokens(db);
  const as = (token: string) => async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: await r.json() as any };
  };
  const token = as(tokens.create('under test', scope).token);
  const drafts = as(tokens.create('drafts bot', 'drafts').token);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  /** A task the owner wrote: name and description are theirs, the notes are empty. */
  const ownerTask = () => store.create({ kind: 'task', project_id: pid, data: { name: 'Wire it up', description: 'Send the mail' } });
  return { store, token, drafts, ownerTask };
}

for (const scope of ['drafts', 'manager', 'admin', 'full'] as const) {
  const mayResend = scope === 'admin' || scope === 'full'; // drafts and manager are refused for owner text, as before

  test(`${scope} token: owner text sent back unchanged keeps its author, and a drafts token still cannot overwrite it`, async () => {
    const { store, token, drafts, ownerTask } = await planner(scope);
    const t = ownerTask();
    assert.notEqual(t.prov.description, 'ai');
    const sent = await token('PATCH', `/api/entities/${t.id}`, { data: { name: 'Wire it up', description: 'Send the mail' } });
    if (mayResend) assert.equal(sent.status, 200); else assert.equal(sent.status, 409);
    assert.deepEqual(store.get(t.id).prov, t.prov);
    const overwrite = await drafts('PATCH', `/api/entities/${t.id}`, { data: { description: 'Claude was here' } });
    assert.equal(overwrite.status, 409);
    assert.equal(store.get(t.id).data.description, 'Send the mail');
  });

  test(`${scope} token: a new value for an empty field is Claude's, and the owner's other fields keep their author`, async () => {
    const { store, token, ownerTask } = await planner(scope);
    const t = ownerTask();
    const sent = await token('PATCH', `/api/entities/${t.id}`, mayResend
      ? { data: { name: 'Wire it up', description: 'Send the mail', technical_notes: 'Use a queue' } }
      : { data: { technical_notes: 'Use a queue' } });
    assert.equal(sent.status, 200);
    const after = store.get(t.id);
    assert.equal(after.prov.technical_notes, 'ai');
    assert.equal(after.prov.name, t.prov.name);
    assert.equal(after.prov.description, t.prov.description);
  });

  test(`${scope} token: changing text it wrote itself marks it Claude's, and resending it unchanged keeps it Claude's`, async () => {
    const { store, token, ownerTask } = await planner(scope);
    const t = ownerTask();
    assert.equal((await token('PATCH', `/api/entities/${t.id}`, { data: { technical_notes: 'Use a queue' } })).status, 200);
    assert.equal((await token('PATCH', `/api/entities/${t.id}`, { data: { technical_notes: 'Use a queue' } })).status, 200);
    assert.equal(store.get(t.id).prov.technical_notes, 'ai');
    assert.equal((await token('PATCH', `/api/entities/${t.id}`, { data: { technical_notes: 'Use two queues' } })).status, 200);
    assert.equal(store.get(t.id).prov.technical_notes, 'ai');
    assert.equal(store.get(t.id).data.technical_notes, 'Use two queues');
  });

  if (mayResend) {
    test(`${scope} token: changed owner text becomes Claude's while the unchanged owner text beside it stays the owner's`, async () => {
      const { store, token, drafts, ownerTask } = await planner(scope);
      const t = ownerTask();
      const sent = await token('PATCH', `/api/entities/${t.id}`, { data: { name: 'Wire it up', description: 'Send the mail at once' } });
      assert.equal(sent.status, 200);
      const after = store.get(t.id);
      assert.equal(after.prov.description, 'ai');
      assert.equal(after.prov.name, t.prov.name);
      assert.notEqual(after.prov.name, 'ai');
      // The name is still protected; the description is now Claude's, as it was before this change.
      assert.equal((await drafts('PATCH', `/api/entities/${t.id}`, { data: { name: 'Renamed' } })).status, 409);
      assert.equal((await drafts('PATCH', `/api/entities/${t.id}`, { data: { description: 'Edited by drafts' } })).status, 200);
    });

    test(`${scope} token: an empty field sent empty gets no writer`, async () => {
      const { store, token, ownerTask } = await planner(scope);
      const t = ownerTask();
      assert.equal((await token('PATCH', `/api/entities/${t.id}`, { data: { technical_notes: '', acceptance: '' } })).status, 200);
      assert.equal(store.get(t.id).prov.technical_notes, undefined);
      assert.equal(store.get(t.id).prov.acceptance, undefined);
    });
  }
}
