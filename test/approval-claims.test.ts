// No message says the owner approved something or must act: an AI team with an admin or full token may approve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { buildContext } from '../server/ai.ts';
import { buildBrief } from '../shared/brief.ts';

const FALSE_CLAIMS = ['by the owner', 'product owner approved', 'approved by the product owner', 'changed by you'];
const clean = (text: string, label: string) => { for (const s of FALSE_CLAIMS) assert.ok(!text.includes(s), `${label} must not say "${s}"`); };

test('the 403 for editing a brief and the 409 for an unapproved feature status say nothing about the owner', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const { token } = new ApiTokens(db).create('manager', 'manager');
  const call = (m: string, p: string, b?: unknown) => app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', authorization: `Bearer ${token}` }, body: b === undefined ? undefined : JSON.stringify(b) });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const briefId = store.create({ kind: 'brief', project_id: pid, data: { name: 'B' } }).id;
  const featId = store.create({ kind: 'feature', project_id: pid, data: { name: 'F' } }).id;

  const tokens = new ApiTokens(db);
  for (const scope of ['drafts', 'manager'] as const) {
    const t = tokens.create(scope, scope).token;
    const r = await app.request(`/api/entities/${briefId}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', authorization: `Bearer ${t}` }, body: JSON.stringify({ data: { name: 'Changed' } }) });
    assert.equal(r.status, 403, scope);
    const body = await r.json() as { error: string; needs_scope: string; token_scope: string };
    assert.equal(body.error, `Briefs are made and approved in the app (or with an "admin" or "full" token; this one is "${scope}").`);
    assert.equal(body.needs_scope, 'admin');
    assert.equal(body.token_scope, scope);
    clean(body.error, `403 ${scope}`);
  }

  const r = await call('POST', `/api/entities/${featId}/status`, { status: 'Approved', note: 'asked to do this' });
  assert.equal(r.status, 409);
  const err = ((await r.json()) as { error: string }).error;
  assert.equal(err, 'A feature cannot be "Approved" until it is approved.');
  clean(err, '409');
});

test('the brief says the instructions were approved in the planner', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  const fid = store.create({ kind: 'feature', project_id: pid, data: { name: 'F' } }).id;
  const markdown = buildBrief({ project: store.get(pid), target: store.get(fid), parts: [], features: [store.get(fid)], tasks: [], decisions: [], links: [] }).markdown;
  const line = markdown.split('\n').find((l) => l.startsWith('> How to read this:'));
  assert.equal(line, '> How to read this: everything under "Instructions" was approved in the planner. Anything labelled **Suggestion** or **Not approved** is only context and must not be treated as a requirement. If something is missing, ask. Do not invent it.');
  clean(markdown, 'brief');
});

test('the AI project context says whether the definition is approved, not who approved it', () => {
  const store = new Store(openDb(':memory:'));
  const id = store.create({ kind: 'project', data: { name: 'Garden' } }).id;
  const first = (s: string) => s.split('\n').find((l) => l.startsWith('Project:'))!;
  const before = first(buildContext(store, id));
  assert.match(before, /definition NOT yet approved\)$/);
  store.approve(id);
  const after = first(buildContext(store, id));
  assert.match(after, /definition approved\)$/);
  clean(before, 'unapproved context'); clean(after, 'approved context');
});
