// A decision the owner turned down or replaced is never offered for approval on "Needs you", nor approved in bulk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ApiTokens, Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const reason = (status: string) => `is marked ${status}. If you want it after all, open the decision and approve it there`;

async function planner() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = { ...from, cookie };
  const admin = { ...from, authorization: `Bearer ${new ApiTokens(db).create('Claude Code', 'admin').token}` };
  const call = async (as: Record<string, string>, url: string, body?: unknown) => {
    const res = await app.request(url, body === undefined ? { headers: as } : { method: 'POST', headers: { 'content-type': 'application/json', ...as }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  store.approve(project.id);
  const decision = (name: string) => store.create({ kind: 'decision', project_id: project.id, data: { name, chosen: 'Gravel' } });
  const rejected = decision('Rejected path'); store.setStatus(rejected.id, 'Rejected');
  const superseded = decision('Superseded path'); store.setStatus(superseded.id, 'Superseded');
  const edited = decision('Edited path'); store.approve(edited.id); store.setStatus(edited.id, 'Superseded');
  store.update(edited.id, { data: { chosen: 'Bark' } });
  const aside = [rejected, superseded, edited].map((d) => store.get(d.id));
  return { db, store, project, decision, aside, owner, admin, call };
}

test('set aside decisions are not listed or counted as drafts', async () => {
  const p = await planner();
  const { json } = await p.call(p.owner, `/api/projects/${p.project.id}/attention`);
  assert.deepEqual(json.drafts, []);
  assert.equal(json.count, 0);
});

for (const who of ['owner', 'admin'] as const) {
  test(`approve-many skips set aside decisions and changes nothing (${who})`, async () => {
    const p = await planner();
    const written = () => ({
      revisions: p.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()!.n,
      approvals: p.db.prepare("SELECT COUNT(*) AS n FROM history WHERE action='approved'").get()!.n,
    });
    const before = written();
    const r = await p.call(p[who], `/api/projects/${p.project.id}/approve-many`, { ids: p.aside.map((d) => d.id) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { approved: 0, ids: [], skipped: p.aside.map((d) => ({ id: d.id, title: d.title, reason: reason(d.status) })) });
    for (const d of p.aside) assert.deepEqual(p.store.get(d.id), d);
    assert.deepEqual(written(), before);
  });
}

test('an ordinary decision with a chosen solution is still listed and approved', async () => {
  const p = await planner();
  const d = p.decision('Open path');
  const listed = await p.call(p.owner, `/api/projects/${p.project.id}/attention`);
  assert.deepEqual(listed.json.drafts.map((x: any) => x.id), [d.id]);
  const r = await p.call(p.owner, `/api/projects/${p.project.id}/approve-many`, { ids: [d.id] });
  assert.deepEqual(r.json, { approved: 1, ids: [d.id], skipped: [] });
  assert.equal(p.store.get(d.id).status, 'Approved');
});

test('approving one set aside decision on purpose still works', async () => {
  const p = await planner();
  for (const who of ['owner', 'admin'] as const) {
    const d = p.aside[who === 'owner' ? 0 : 1];
    const r = await p.call(p[who], `/api/entities/${d.id}/approve`, {});
    assert.equal(r.status, 200);
    assert.equal(r.json.status, 'Approved');
  }
});
