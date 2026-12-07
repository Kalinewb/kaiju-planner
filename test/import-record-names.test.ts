import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';
const TF = KINDS.feature.titleField;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-names-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null, text: t, cookie: r.headers.get('set-cookie') };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const as = async (scope: string) => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json;
    return (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${t.token}` });
  };
  return { store, owner, as };
}

function nameFile() {
  const at = new Date().toISOString();
  const e = (id: string, kind: string, project_id: string | null, title: string, data: Record<string, string>) =>
    ({ id, kind, project_id, status: '', title, data, prov: {}, flags: {}, approved: null, created_at: at, updated_at: at });
  return {
    format: 'kaiju-planner-export', version: 1,
    entities: [
      e('p', 'project', null, 'Demo', { name: 'Demo' }),
      e('a', 'feature', 'p', 'Shown name', { [TF]: 'Real name' }),
      e('b', 'feature', 'p', 'Only a title', {}),
    ],
  };
}

const who: [string, boolean][] = [['owner', false], ['admin', true], ['full', true]];

test('a mismatched title is replaced by the name in data; the list, Needs you and the approved copy agree', async () => {
  for (const [who_, token] of who) {
    const { owner, as } = await setup();
    const call = token ? await as(who_) : owner;
    const r = await call('POST', '/api/import', nameFile());
    assert.equal(r.status, 200, r.text);
    const pid = r.json.projects[0];
    const rows = (await owner('GET', `/api/entities?project=${pid}&kind=feature`)).json;
    const a = rows.find((x: any) => x.data[TF] === 'Real name');
    assert.ok(a, who_);
    assert.equal(a.title, 'Real name', who_);
    assert.equal((await owner('GET', `/api/entities/${a.id}`)).json.entity.title, 'Real name', who_);
    const needs = (await owner('GET', `/api/projects/${pid}/attention`)).json.drafts.find((d: any) => d.id === a.id);
    assert.equal(needs.title, 'Real name', who_);
    assert.equal(rows.some((x: any) => x.title === 'Shown name'), false, who_);
    const ok = await owner('POST', `/api/entities/${a.id}/approve`);
    assert.equal(ok.status, 200, ok.text);
    const after = (await owner('GET', `/api/entities/${a.id}`)).json.entity;
    assert.equal(after.approved[TF], 'Real name', who_);
    assert.equal(after.title, 'Real name', who_);
  }
});

test('a row with only a title keeps it in data, labelled ai for a token', async () => {
  for (const [who_, token] of who) {
    const { owner, as } = await setup();
    const r = await (token ? await as(who_) : owner)('POST', '/api/import', nameFile());
    assert.equal(r.status, 200, r.text);
    const rows = (await owner('GET', `/api/entities?project=${r.json.projects[0]}&kind=feature`)).json;
    const b = rows.find((x: any) => x.title === 'Only a title');
    assert.ok(b, who_);
    assert.equal(b.data[TF], 'Only a title', who_);
    assert.equal(b.approved, null, who_);
    if (token) assert.equal(b.prov[TF], 'ai', who_);
  }
});

test('the project keeps its (imported date) suffix', async () => {
  const { owner } = await setup();
  const r = await owner('POST', '/api/import', nameFile());
  const p = (await owner('GET', `/api/entities/${r.json.projects[0]}`)).json.entity;
  assert.match(p.title, /^Demo \(imported \d{4}-\d{2}-\d{2}\)$/);
  assert.equal(p.title, p.data.name);
});

test('drafts and manager tokens are still refused and nothing is created', async () => {
  for (const scope of ['drafts', 'manager']) {
    const { store, as } = await setup();
    const r = await (await as(scope))('POST', '/api/import', nameFile());
    assert.equal(r.status, 403, scope);
    assert.equal(store.list({}).length, 0, scope);
  }
});

test('an export from the same app imports again with the same names', async () => {
  const { owner } = await setup();
  const first = await owner('POST', '/api/import', nameFile());
  const pid = first.json.projects[0];
  const exp = (await owner('GET', `/api/export?project=${pid}`)).json;
  const second = await owner('POST', '/api/import', exp);
  assert.equal(second.status, 200, second.text);
  const names = async (id: string) => (await owner('GET', `/api/entities?project=${id}&kind=feature`)).json.map((x: any) => [x.title, x.data[TF]]).sort();
  assert.deepEqual(await names(second.json.projects[0]), await names(pid));
});
