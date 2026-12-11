// When Approve is refused because a kind needs no approval, the answer says so in plain words and names the kinds that
// can be approved, read from the schema. Single and bulk, in the store, over the API, and in the MCP tool descriptions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS, approvableKindsText } from '../shared/schema.ts';

const mk = () => {
  const db = openDb(':memory:'); const store = new Store(db);
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  return { db, store, pid };
};

test('the list of approvable kinds comes from the schema', () => {
  assert.equal(approvableKindsText(), 'projects, components, features, decisions and implementation briefs');
  assert.equal(approvableKindsText(true), 'projects, components, features and decisions');
  const labels = Object.values(KINDS).filter((d) => d.approvable).map((d) => `${d.label.toLowerCase()}s`);
  for (const l of labels) assert.ok(approvableKindsText().includes(l), l);
});

test('approving one record of a kind without approval says it needs none and names the kinds that do', () => {
  const { store, pid } = mk();
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } });
  assert.throws(() => store.approve(task.id), (e: any) => {
    assert.equal(e.status, 400);
    assert.match(e.message, /^Tasks cannot be approved\. /);
    assert.match(e.message, /Tasks need no approval\./);
    assert.ok(e.message.includes(`Only ${approvableKindsText()} can be approved.`), e.message);
    return true;
  });
});

test('approve many: a skipped kind without approval gets the same plain words, and a brief is pointed to its own page', () => {
  const { store, pid } = mk();
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'I' } });
  const brief = store.create({ kind: 'brief', project_id: pid, data: { name: 'B' } });
  const r = store.approveMany(pid, [issue.id, brief.id]);
  assert.equal(r.approved, 0);
  const [a, b] = r.skipped;
  assert.match(a.reason, /^cannot be approved\. /);
  assert.match(a.reason, /Issues need no approval\./);
  assert.ok(a.reason.includes(`Only ${approvableKindsText(true)} can be approved`), a.reason);
  assert.match(b.reason, /^cannot be approved together with others\. Open the brief and approve it there/);
  assert.doesNotMatch(b.reason, /need no approval/);
});

test('over the API, the refusal text reaches the caller', async () => {
  const { db, store, pid } = mk();
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, cookie?: string) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...(cookie ? { cookie } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'T' } });
  const one = await call('POST', `/api/entities/${task.id}/approve`, {}, cookie);
  assert.equal(one.status, 400);
  assert.ok(one.json.error.includes(approvableKindsText()), one.json.error);
  const many = await call('POST', `/api/projects/${pid}/approve-many`, { ids: [task.id] }, cookie);
  assert.equal(many.json.skipped[0].reason.includes(approvableKindsText(true)), true);
});

test('kaiju_approve and kaiju_approve_many descriptions name the kinds, and match the schema', () => {
  const src = readFileSync(new URL('../mcp/server.ts', import.meta.url), 'utf8');
  const line = (name: string) => src.split('\n').find((l) => l.trimStart().startsWith(`tool('${name}'`))!;
  const one = line('kaiju_approve'); const many = line('kaiju_approve_many');
  assert.ok(one && many);
  assert.ok(one.includes(approvableKindsText()), 'kaiju_approve');
  assert.match(one, /need no approval/);
  assert.ok(many.includes(approvableKindsText(true)), 'kaiju_approve_many');
  assert.match(many, /needs no approval/);
});
