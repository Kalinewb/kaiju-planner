// Recording QA results (a check's pass / fail / skip and the past runs) needs a "manager" token or stronger, as bulk import
// already does (server/bulk.ts). A drafts token, or one with a level the planner does not know, may still make a checklist
// and add, reword or reorder its checks, keeping each check's stored result. Refused requests store nothing.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { parseItems } from '../shared/qa.ts';

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-qa-scope-')); temps.push(dir);
  const app = createApp({ store, auth, trustProxy: true, filesDir: join(dir, 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  const cookie = (await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' }, body: JSON.stringify({ password: PW }) })).headers.get('set-cookie')!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const as = async (who: string) => {
    if (who === 'owner') return owner;
    const known = ['drafts', 'manager', 'admin', 'full'].includes(who);
    const t = (await owner('POST', '/api/tokens', { name: `${who} bot`, scope: known ? who : 'drafts' })).json;
    // A level the planner does not know (an older or damaged database, say) is treated like drafts
    if (!known) db.prepare('UPDATE api_tokens SET scope = ? WHERE id = ?').run(who, t.id);
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` });
  };
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const RUNS = JSON.stringify([{ at: '2026-12-01T10:00:00.000Z', pass: 1, fail: 1, skip: 0, total: 3 }]);
  // A checklist Claude wrote (so a drafts token may change its checks), already tested: one pass, one fail, one not tested
  const CLAUDES = { name: 'ai', items: 'ai', runs: 'ai' } as const;
  const checklist = () => store.create({ kind: 'qa', project_id: pid, prov: CLAUDES, actor: 'Claude Code', data: {
    name: `Login ${Math.random()}`,
    items: JSON.stringify([{ id: 'a', text: 'Log in works', state: 'pass', note: '' }, { id: 'b', text: 'Wrong password says so', state: 'fail', note: 'says nothing' }, { id: 'c', text: 'Log out works', state: 'todo', note: '' }]),
    runs: RUNS,
  } }).id;
  const row = (id: string) => JSON.stringify(db.prepare('SELECT * FROM entities WHERE id = ?').get(id));
  const count = () => (db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind = 'qa'").get() as { n: number }).n;
  const historyCount = () => (db.prepare('SELECT COUNT(*) AS n FROM history').get() as { n: number }).n;
  return { store, pid, as, checklist, row, count, historyCount, RUNS, CLAUDES };
}

const LEVELS = ['drafts', 'helper', 'manager', 'admin', 'full', 'owner'];
const limitedLevel = (who: string) => who === 'drafts' || who === 'helper';
const stored = (store: Store, id: string) => parseItems(store.get(id).data.items).map((i) => [i.id, i.text, i.state]);

function assertRefused(r: { status: number; json: any }, who: string) {
  assert.equal(r.status, 403, JSON.stringify(r.json));
  assert.equal(r.json.needs_scope, 'manager');
  assert.equal(r.json.token_scope, who);
  assert.match(r.json.error, /"manager"/);
  assert.match(r.json.error, /Nothing was saved/);
  assert.doesNotMatch(r.json.error, /undefined|\[object/);
}

for (const who of LEVELS) {
  const limited = limitedLevel(who);

  test(`${who}: POST a checklist whose new checks already have results ${limited ? 'is refused and stores nothing' : 'works'}`, async () => {
    const { store, pid, as, count, historyCount } = await setup();
    const send = await as(who);
    for (const state of ['pass', 'fail', 'skip']) {
      const n = count(); const h = historyCount();
      const r = await send('POST', '/api/entities', { kind: 'qa', project_id: pid, data: { name: `Signup ${state}`, items: JSON.stringify([{ text: 'Sign up works', state }, { text: 'Email arrives' }]) } });
      if (limited) {
        assertRefused(r, who);
        assert.equal(count(), n, 'no checklist was made');
        assert.equal(historyCount(), h, 'no history line');
      } else {
        assert.equal(r.status, 201, JSON.stringify(r.json));
        assert.deepEqual(parseItems(store.get(r.json.id).data.items).map((i) => i.state), [state, 'todo']);
      }
    }
  });

  test(`${who}: POST a checklist with past runs ${limited ? 'is refused' : 'works'}`, async () => {
    const { pid, as, count, RUNS } = await setup();
    const send = await as(who);
    const n = count();
    const r = await send('POST', '/api/entities', { kind: 'qa', project_id: pid, data: { name: 'Signup', items: JSON.stringify([{ text: 'Sign up works' }]), runs: RUNS } });
    if (limited) { assertRefused(r, who); assert.equal(count(), n); }
    else assert.equal(r.status, 201, JSON.stringify(r.json));
  });

  test(`${who}: POST a checklist whose checks are all not tested works`, async () => {
    const { store, pid, as } = await setup();
    const send = await as(who);
    for (const items of [JSON.stringify([{ text: 'Sign up works', state: 'todo' }, { text: 'Email arrives' }]), JSON.stringify(['Sign up works'].map((text) => ({ text }))), undefined]) {
      const r = await send('POST', '/api/entities', { kind: 'qa', project_id: pid, data: { name: `Signup ${Math.random()}`, ...(items === undefined ? {} : { items }), runs: '' } });
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.ok(parseItems(store.get(r.json.id).data.items).every((i) => i.state === 'todo'));
    }
  });

  test(`${who}: PATCH changing the result of an existing check ${limited ? 'is refused and stores nothing' : 'works'}`, async () => {
    const { store, as, checklist, row, historyCount } = await setup();
    const send = await as(who);
    // a→fail (pass to fail), b→todo (clearing a result), c→pass (recording a new result)
    for (const [check, state] of [['a', 'fail'], ['b', 'todo'], ['c', 'pass']]) {
      const id = checklist(); const before = row(id); const h = historyCount();
      const items = parseItems(store.get(id).data.items).map((i) => (i.id === check ? { ...i, state } : i));
      const r = await send('PATCH', `/api/entities/${id}`, { data: { items: JSON.stringify(items) } });
      if (limited) {
        assertRefused(r, who);
        assert.equal(row(id), before, 'the checklist is untouched');
        assert.equal(historyCount(), h, 'no history line');
      } else {
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(parseItems(store.get(id).data.items).find((i) => i.id === check)!.state, state);
      }
    }
  });

  test(`${who}: PATCH adding a check that already has a result ${limited ? 'is refused' : 'works'}`, async () => {
    const { store, as, checklist, row } = await setup();
    const send = await as(who);
    const id = checklist(); const before = row(id);
    const items = [...parseItems(store.get(id).data.items), { text: 'Remember me works', state: 'skip' }];
    const r = await send('PATCH', `/api/entities/${id}`, { data: { items: JSON.stringify(items) } });
    if (limited) { assertRefused(r, who); assert.equal(row(id), before); }
    else { assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(parseItems(store.get(id).data.items)[3].state, 'skip'); }
  });

  test(`${who}: PATCH changing the past runs ${limited ? 'is refused' : 'works'}`, async () => {
    const { store, as, checklist, row, RUNS } = await setup();
    const send = await as(who);
    for (const runs of ['', '[]', JSON.stringify([...JSON.parse(RUNS), { at: '2026-12-02T10:00:00.000Z', pass: 3, fail: 0, skip: 0, total: 3 }])]) {
      const id = checklist(); const before = row(id);
      const r = await send('PATCH', `/api/entities/${id}`, { data: { runs } });
      if (limited) { assertRefused(r, who); assert.equal(row(id), before); }
      else { assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(store.get(id).data.runs, runs); }
    }
  });

  test(`${who}: PATCH adding, rewording and reordering checks while keeping their results works`, async () => {
    const { store, as, checklist, RUNS } = await setup();
    const send = await as(who);
    const id = checklist();
    const [a, b, c] = parseItems(store.get(id).data.items);
    const items = [c, { ...a, text: 'Logging in works' }, { text: 'Remember me works', state: 'todo' }, b, { text: 'Forgot password sends an email' }];
    const r = await send('PATCH', `/api/entities/${id}`, { data: { items: JSON.stringify(items), runs: RUNS, notes: 'Have a test account ready' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(stored(store, id).map(([, text, state]) => [text, state]), [
      ['Log out works', 'todo'], ['Logging in works', 'pass'], ['Remember me works', 'todo'], ['Wrong password says so', 'fail'], ['Forgot password sends an email', 'todo'],
    ]);
    assert.equal(store.get(id).data.runs, RUNS, 'the past runs are kept');
  });

  test(`${who}: PATCH a checklist without touching checks or runs works`, async () => {
    const { store, as, checklist } = await setup();
    const send = await as(who);
    const id = checklist(); const before = stored(store, id);
    const r = await send('PATCH', `/api/entities/${id}`, { data: { notes: 'Use the staging server' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(stored(store, id), before);
  });
}

test('drafts: checks stored without ids are matched by their text, so sending them back unchanged works', async () => {
  const { store, pid, as, CLAUDES } = await setup();
  const drafts = await as('drafts');
  const id = store.create({ kind: 'qa', project_id: pid, prov: CLAUDES, actor: 'Claude Code', data: { name: 'Old', items: JSON.stringify([{ text: 'Works', state: 'pass' }, { text: 'Fails', state: 'fail' }]) } }).id;
  const ok = await drafts('PATCH', `/api/entities/${id}`, { data: { items: JSON.stringify([{ text: 'Fails', state: 'fail' }, { text: 'Works', state: 'pass' }, { text: 'New check' }]) } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  // Rewording a check that has no id makes it a new check, so it may not carry a result
  const reworded = await drafts('PATCH', `/api/entities/${id}`, { data: { items: JSON.stringify([{ text: 'Works well', state: 'pass' }]) } });
  assertRefused(reworded, 'drafts');
});

test('drafts: checks that are not valid are still answered with the plain 400, not a scope refusal', async () => {
  const { pid, as, checklist } = await setup();
  const drafts = await as('drafts');
  const made = await drafts('POST', '/api/entities', { kind: 'qa', project_id: pid, data: { name: 'Bad', items: 'not json' } });
  assert.equal(made.status, 400);
  const id = checklist();
  const changed = await drafts('PATCH', `/api/entities/${id}`, { data: { items: '{"a":1}' } });
  assert.equal(changed.status, 400);
});
