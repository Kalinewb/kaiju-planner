// Nothing counts as approved until it is approved. Messages are matched loosely, so they can be reworded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FEATURE_NEEDS_APPROVAL } from '../shared/schema.ts';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const mkToken = async (scope: string) => {
    const t = (await owner('POST', '/api/tokens', { name: scope, scope })).json.token as string;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t}` });
  };
  const manager = await mkToken('manager'); const admin = await mkToken('admin');
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id as string;
  const make = async (kind: string, name: string) => {
    const r = await owner('POST', '/api/entities', { kind, project_id: pid, data: { name } });
    assert.equal(r.status, 201, `make ${kind}`);
    return r.json.id as string;
  };
  const read = async (id: string) => (await owner('GET', `/api/entities/${id}`)).json.entity;
  // Everyone who may change a status, each sending what lets a "Completed" through its confirmation step.
  const changers = [
    { who: 'owner', as: owner, extra: { confirmed: true } },
    { who: 'manager token', as: manager, extra: { note: 'asked to do this' } },
    { who: 'admin token', as: admin, extra: { note: 'asked to do this' } },
  ];
  return { owner, manager, admin, changers, pid, make, read };
}

/** The change is refused for want of approval, and the record is left exactly as it was. */
async function refusesStatus(s: Awaited<ReturnType<typeof setup>>, id: string, status: string) {
  const before = await s.read(id);
  assert.equal(before.approved, null);
  for (const { who, as, extra } of s.changers) {
    const label = `${who}: ${before.kind} to "${status}"`;
    const r = await as('POST', `/api/entities/${id}/status`, { status, ...extra });
    assert.equal(r.status, 409, label);
    assert.match(r.json.error, /approve/i, label);
    const after = await s.read(id);
    assert.equal(after.status, before.status, label);
    assert.equal(after.approved, null, label);
  }
}

test('the statuses that need approval are exactly these', () => {
  assert.deepEqual([...FEATURE_NEEDS_APPROVAL].sort(), ['Approved', 'Completed', 'In development', 'Planned', 'Testing']);
});

test('an unapproved feature cannot be moved to any status that needs approval', async () => {
  const s = await setup();
  const id = await s.make('feature', 'F');
  for (const status of FEATURE_NEEDS_APPROVAL) await refusesStatus(s, id, status);
});

test('an unapproved decision or brief cannot be changed to "Approved"', async () => {
  const s = await setup();
  for (const kind of ['decision', 'brief']) await refusesStatus(s, await s.make(kind, 'Named'), 'Approved');
});

test('a decision or brief cannot be created as "Approved"', async () => {
  const { owner, admin, pid } = await setup();
  for (const kind of ['decision', 'brief']) {
    for (const [who, as] of [['owner', owner], ['admin token', admin]] as const) {
      const label = `${who}: new ${kind}`;
      const r = await as('POST', '/api/entities', { kind, project_id: pid, status: 'Approved', data: { name: 'Sneaky' } });
      assert.equal(r.status, 409, label);
      assert.match(r.json.error, /approve/i, label);
      assert.deepEqual((await owner('GET', `/api/entities?project=${pid}&kind=${kind}`)).json, [], label);
    }
  }
});

test('a manager token\'s bulk import cannot bring in an approved decision', async () => {
  const { owner, manager, pid, read } = await setup();
  const r = await manager('POST', '/api/bulk', { project_id: pid, decisions: [{ name: 'Use SQLite', status: 'Approved' }] });
  assert.equal(r.status, 200);
  const made = r.json.created.find((x: { kind: string }) => x.kind === 'decision');
  assert.ok(made, 'the decision is imported');
  const d = await read(made.id);
  assert.notEqual(d.status, 'Approved');
  assert.equal(d.approved, null);
  assert.ok(r.json.warnings.some((w: string) => w.includes('Use SQLite') && /approve/i.test(w)), r.json.warnings.join('\n'));
  assert.equal((await owner('GET', `/api/entities?project=${pid}&kind=decision`)).json.length, 1);
});

test('a record with an empty name cannot be approved', async () => {
  const { owner, manager, admin, make, read } = await setup();
  for (const kind of ['feature', 'decision', 'brief']) {
    for (const name of ['', '   ']) {
      const id = await make(kind, name);
      for (const [who, as] of [['owner', owner], ['admin token', admin]] as const) {
        const label = `${who}: ${kind} named "${name}"`;
        const r = await as('POST', `/api/entities/${id}/approve`);
        assert.equal(r.status, 409, label);
        assert.match(r.json.error, /name/i, label);
        assert.equal((await read(id)).approved, null, label);
      }
      assert.equal((await manager('POST', `/api/entities/${id}/approve`)).status, 403, `manager token: ${kind}`);
      assert.equal((await read(id)).approved, null);
    }
  }
});

test('approving a named decision makes it "Approved"', async () => {
  const { owner, admin, make, read } = await setup();
  for (const [who, as] of [['owner', owner], ['admin token', admin]] as const) {
    const id = await make('decision', `Chosen by ${who}`);
    assert.notEqual((await read(id)).status, 'Approved', who);
    assert.equal((await as('POST', `/api/entities/${id}/approve`)).status, 200, who);
    const d = await read(id);
    assert.equal(d.status, 'Approved', who);
    assert.equal(d.approved.name, `Chosen by ${who}`, who);
  }
});
