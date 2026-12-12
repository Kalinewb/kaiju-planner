// Bulk import: pages and checklists are compared within their component; parts and features stay project-wide.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const bulk = async (body: unknown) => { const r = await call('POST', '/api/bulk', body, { cookie }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };
  return { db, store, bulk };
}

const count = (db: ReturnType<typeof openDb>) => (db.prepare('SELECT COUNT(*) AS n FROM entities').get() as { n: number }).n;
const PARTS = { parts: [{ name: 'App' }, { name: 'Server' }] };

const KINDS = [
  { kind: 'page', key: 'pages', extra: (n: string) => ({ elements: [{ type: 'text', label: n }] }) },
  { kind: 'qa', key: 'qa', extra: (n: string) => ({ items: [n] }) },
];

for (const { kind, key, extra } of KINDS) {
  const make = (name: string, part?: string, mark = name) => ({ name, ...(part ? { part } : {}), ...extra(mark) });
  const ofKind = (store: Store, pid: string) => store.list({ project_id: pid }).filter((e) => e.kind === kind);

  test(`${kind}: the same name under two components imports both, in one request`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App'), make('Main', 'Server')] });
    assert.equal(r.skipped.filter((s: any) => s.kind === kind).length, 0);
    assert.equal(ofKind(store, r.project_id).length, 2);
    assert.deepEqual(new Set(ofKind(store, r.project_id).map((e) => e.data.part_id)).size, 2);
  });

  test(`${kind}: the same name under two components imports both, across two requests`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Settings', 'App')] });
    const r2 = await bulk({ project_id: r.project_id, [key]: [make('settings ', 'Server')] });
    assert.equal(r2.skipped.length, 0);
    assert.equal(ofKind(store, r.project_id).length, 2);
  });

  test(`${kind}: importing the same request again creates nothing`, async () => {
    const { db, store, bulk } = await setup();
    const body = { project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App'), make('Main', 'Server')] };
    const r = await bulk(body);
    const before = count(db);
    const again = await bulk({ ...body, project: undefined, project_id: r.project_id });
    assert.equal(count(db), before);
    assert.equal(again.skipped.filter((s: any) => s.kind === kind).length, 2);
    assert.equal(ofKind(store, r.project_id).length, 2);
  });

  test(`${kind}: the same name in the same component is skipped and the record is unchanged`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App', 'first')] });
    const [orig] = ofKind(store, r.project_id);
    const r2 = await bulk({ project_id: r.project_id, [key]: [make(' MAIN ', 'App', 'second'), make('Main', 'App', 'third')] });
    assert.equal(r2.skipped.length, 2);
    assert.match(r2.skipped[0].reason, /already exists/);
    assert.equal(r2.created.filter((c: any) => c.kind === kind).length, 0);
    const now = ofKind(store, r.project_id);
    assert.equal(now.length, 1);
    assert.deepEqual(now[0].data, orig.data);
  });

  test(`${kind}: a duplicate inside one request is skipped`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App'), make('main', 'App'), make('Main', 'Server')] });
    assert.equal(r.skipped.length, 1);
    assert.equal(ofKind(store, r.project_id).length, 2);
  });

  test(`${kind}: an item without a component is still skipped when the name exists`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App')] });
    const r2 = await bulk({ project_id: r.project_id, [key]: [make('Main')] });
    assert.equal(r2.skipped.length, 1);
    assert.match(r2.skipped[0].reason, /already exists/);
    assert.equal(ofKind(store, r.project_id).length, 1);
  });

  test(`${kind}: a component that is not found is still skipped with its reason`, async () => {
    const { store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [] });
    const r2 = await bulk({ project_id: r.project_id, [key]: [make('Main', 'Nowhere')] });
    assert.match(r2.skipped[0].reason, /part "Nowhere" was not found/);
    assert.equal(ofKind(store, r.project_id).length, 0);
  });

  test(`${kind}: dry_run reports the same result and saves nothing`, async () => {
    const { db, store, bulk } = await setup();
    const r = await bulk({ project: { name: 'P' }, ...PARTS, [key]: [make('Main', 'App')] });
    const body = { project_id: r.project_id, [key]: [make('Main', 'Server'), make('Main', 'App'), make('Main')] };
    const before = count(db);
    const dry = await bulk({ ...body, dry_run: true });
    assert.equal(count(db), before);
    const real = await bulk(body);
    assert.deepEqual(dry.created.map((c: any) => [c.kind, c.title]), real.created.map((c: any) => [c.kind, c.title]));
    assert.deepEqual(dry.skipped, real.skipped);
    assert.equal(real.created.length, 1);
    assert.equal(real.skipped.length, 2);
    assert.equal(ofKind(store, r.project_id).length, 2);
  });
}

test('parts and features keep the project-wide skip', async () => {
  const { store, bulk } = await setup();
  const r = await bulk({ project: { name: 'P' }, ...PARTS, features: [{ name: 'Search', part: 'App' }] });
  const r2 = await bulk({ project_id: r.project_id, parts: [{ name: 'app' }], features: [{ name: 'Search', part: 'Server' }] });
  assert.deepEqual(r2.skipped.map((s: any) => s.kind).sort(), ['feature', 'part']);
  assert.equal(store.list({ project_id: r.project_id }).filter((e) => e.kind === 'feature' || e.kind === 'part').length, 3);
});
