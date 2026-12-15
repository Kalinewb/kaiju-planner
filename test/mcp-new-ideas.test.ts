// kaiju_new_ideas: the read-only list Claude Code works from to answer the owner's ideas with the tools it already has.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { ideasList } from '../server/ideas.ts';
import { setS } from '../server/settings.ts';
import { mcpClient } from './mcp-client.ts';

function connect(t: TestContext, port: number, token: string) {
  const { call: rpc, kill } = mcpClient({ KAIJU_URL: `http://127.0.0.1:${port}`, KAIJU_TOKEN: token, KAIJU_CHECK: '' });
  t.after(() => { kill(); });
  const tool = async (name: string, args: unknown = {}) => { const r = await rpc('tools/call', { name, arguments: args }); return { err: !!r.result.isError, text: r.result.content[0].text as string }; };
  const ok = async (name: string, args: unknown = {}) => { const r = await tool(name, args); assert.ok(!r.err, r.text); return JSON.parse(r.text); };
  return { rpc, tool, ok };
}

async function setup(t: TestContext, scope: string, on = true) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', scope);
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); });
  if (on) setS(db, 'exp_idea_replies', '1');
  const pid = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
  const idea = (name: string, data: Record<string, string> = {}, project_id = pid) => store.create({ kind: 'feature', project_id, data: { name, ...data } }).id;
  return { store, db, pid, idea, ...connect(t, (server.address() as AddressInfo).port, token) };
}

test('listed as read-only with one optional argument, and the description says how to answer', async (t) => {
  const { rpc } = await setup(t, 'drafts');
  const tool = (await rpc('tools/list')).result.tools.find((x: any) => x.name === 'kaiju_new_ideas');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['project_id']);
  assert.deepEqual(tool.inputSchema.required, []);
  for (const words of [/Any token\. Read-only\./, /kaiju_set_status to "Proposed", with the reason in "note" as one plain sentence the owner will read/, /comes first even when this token may approve afterwards/,
    /does not approve it/, /kaiju_set_status to "On hold", with the reason/, /Ask ONE question: kaiju_add_item, kind "decision", data \{ name, question, options, feature_id \}/,
    /Never mark the owner's idea Rejected/, /A drafts token can ask a question but cannot set a status/]) assert.match(tool.description, words);
  assert.doesNotMatch(tool.description, /delegation/i);
});

test('only waiting ideas, in one project or in all, with what the owner said', async (t) => {
  const { store, pid, idea, ok, tool } = await setup(t, 'drafts');
  const a = idea('Shade map', { description: 'x'.repeat(2500) });
  const taken = idea('Taken'); store.setStatus(taken, 'Proposed', false, 'Claude Code', 'Yes.');
  const asked = idea('Asked'); store.create({ kind: 'decision', project_id: pid, data: { name: 'Which?', feature_id: asked }, actor: 'Claude Code' });
  store.create({ kind: 'feature', project_id: pid, data: { name: 'By Claude' }, actor: 'Claude Code' });
  store.addComment(a, 'For the summer.');
  const shed = store.create({ kind: 'project', data: { name: 'Shed' } }).id; const lock = idea('Lock', {}, shed);
  const all = await ok('kaiju_new_ideas');
  assert.deepEqual(all.ideas.map((i: any) => i.id).sort(), [a, lock].sort());
  assert.deepEqual([all.waiting, all.shown, 'more' in all], [2, 2, false]);
  const one = await ok('kaiju_new_ideas', { project_id: pid });
  assert.deepEqual(one.ideas.map((i: any) => i.id), [a]);
  assert.deepEqual(one.ideas[0].owner_said.map((s: any) => s.text), ['For the summer.']);
  assert.match(one.ideas[0].description, /^x{2000}\.\.\. \(cut short; kaiju_get_item gives the whole text\)$/);
  store.setStatus(lock, 'On hold');
  assert.deepEqual(await tool('kaiju_new_ideas', { project_id: shed }), { err: false, text: 'No ideas are waiting for an answer in this project.' });
  const wrong = await tool('kaiju_new_ideas', { project_id: 'nope' });
  assert.ok(wrong.err); assert.match(wrong.text, /There is no project with the id "nope"\. kaiju_list_projects shows the ids/);
});

test('at most 50 come back, and the answer says there are more', async (t) => {
  const { idea, ok } = await setup(t, 'drafts');
  for (let i = 0; i < 50; i++) idea(`Idea ${i}`);
  const full = await ok('kaiju_new_ideas');
  assert.deepEqual([full.ideas.length, 'more' in full], [50, false]);
  for (let i = 0; i < 3; i++) idea(`Later ${i}`);
  const r = await ok('kaiju_new_ideas');
  assert.deepEqual([r.waiting, r.shown, r.ideas.length, r.more], [53, 50, 50, true]);
  assert.equal(r.note, 'There are more: 3 not shown. Answer these first, then ask again.');
});

test('switched off: plain words, where to turn it on, and what works until then', async (t) => {
  const { tool, pid } = await setup(t, 'drafts', false);
  for (const args of [{}, { project_id: pid }]) {
    const r = await tool('kaiju_new_ideas', args);
    assert.equal(r.err, false);
    assert.match(r.text, /^"Answers to your ideas" is turned off in this planner[^{}]*Settings, Experimental, "Answers to your ideas"\. Until then, find ideas with kaiju_list_items/);
  }
});

test('a planner without the route: a plain sentence, not a raw error; any other failure is still an error', async (t) => {
  let answer: { status: number; body: string } = { status: 404, body: '' };
  const old = createServer((_q, res) => { res.statusCode = answer.status; res.end(answer.body); });
  await new Promise<void>((r) => old.listen(0, '127.0.0.1', r));
  t.after(() => { old.closeAllConnections(); old.close(); });
  const { tool } = connect(t, (old.address() as AddressInfo).port, 'kpt_' + 'b'.repeat(30));
  for (const [status, body] of [[404, JSON.stringify({ error: 'This address is not part of the planner. If Claude Code or another program sent it, update that program or check the address it uses.' })],
    [404, '{"error":"Not found"}'], [404, 'gone'], [200, '<!doctype html>']] as const) {
    answer = { status, body };
    const r = await tool('kaiju_new_ideas');
    assert.equal(r.err, false, body);
    assert.match(r.text, /^This planner does not have the list of new ideas yet\. The owner can update the planner to get it\. Until then, find ideas with kaiju_list_items/, body);
  }
  answer = { status: 500, body: '{"error":"Something went wrong on the server."}' };
  const broken = await tool('kaiju_new_ideas');
  assert.ok(broken.err); assert.match(broken.text, /Something went wrong on the server/);
});

test('a full round with a manager token: list, take one on, set one aside, and both leave the list with their reasons', async (t) => {
  const { store, pid, idea, ok, tool } = await setup(t, 'manager');
  const [yes, later] = [idea('Shade map'), idea('Robot mower')];
  assert.equal((await ok('kaiju_new_ideas', { project_id: pid })).waiting, 2);
  await ok('kaiju_set_status', { id: yes, status: 'Proposed', note: 'It helps you plan the beds.' });
  await ok('kaiju_set_status', { id: later, status: 'On hold', note: 'It needs the map first.' });
  assert.equal((await tool('kaiju_new_ideas', { project_id: pid })).text, 'No ideas are waiting for an answer in this project.');
  assert.equal(store.get(yes).approved, null, 'taking it on does not approve it');
  const states = Object.fromEntries(ideasList(store, pid).ideas.map((i) => [i.title, [i.state, i.reason]]));
  assert.deepEqual(states, { 'Shade map': ['taken', 'It helps you plan the beds.'], 'Robot mower': ['aside', 'It needs the map first.'] });
});

test('a drafts token can ask a question about an idea, but cannot set a status', async (t) => {
  const { store, pid, idea, ok, tool } = await setup(t, 'drafts');
  const id = idea('Shade map');
  const refused = await tool('kaiju_set_status', { id, status: 'Proposed', note: 'It helps you plan the beds.' });
  assert.ok(refused.err); assert.match(refused.text, /needs "manager"/);
  assert.equal(store.get(id).status, 'Idea');
  const q = await ok('kaiju_add_item', { project_id: pid, kind: 'decision', data: { name: 'Where', question: 'Phone or computer?', options: 'Phone\nComputer', feature_id: id } });
  assert.equal(store.get(q.id).data.feature_id, id);
  assert.match((await tool('kaiju_new_ideas')).text, /^No ideas are waiting/);
  store.addComment(q.id, 'Both, please.');
  const [back] = (await ok('kaiju_new_ideas')).ideas;
  assert.deepEqual(back.owner_said.map(({ at: _, ...s }: any) => s), [{ text: 'Both, please.', decision_id: q.id, question: 'Phone or computer?' }]);
});
