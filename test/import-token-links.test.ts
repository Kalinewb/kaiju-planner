import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-implinks-'), 'files') });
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

function linkFile() {
  const at = new Date().toISOString();
  const e = (id: string, kind: string, project_id: string | null) => ({ id, kind, project_id, status: '', title: id, data: { name: id }, prov: {}, flags: {}, approved: null, created_at: at, updated_at: at });
  return {
    format: 'kaiju-planner-export', version: 1,
    entities: [e('p', 'project', null), e('a', 'feature', 'p'), e('b', 'feature', 'p')],
    links: [{ project_id: 'p', from_id: 'a', to_id: 'b', type: 'related', confirmed: true, source: 'user', note: 'same screen', created_at: at }],
  };
}

test('a token import saves a confirmed relationship as unconfirmed and from Claude (admin and full)', async () => {
  for (const scope of ['admin', 'full']) {
    const { store, as } = await setup();
    const r = await (await as(scope))('POST', '/api/import', linkFile());
    assert.equal(r.status, 200, r.text);
    const links = store.links(r.json.projects[0]);
    assert.equal(links.length, 1, scope);
    assert.equal(links[0].confirmed, false, scope);
    assert.equal(links[0].source, 'ai', scope);
    assert.equal(links[0].note, 'same screen'); // only the confirmation and the source change
  }
});

test('your own import keeps the relationship confirmed and its source', async () => {
  const { store, owner } = await setup();
  const r = await owner('POST', '/api/import', linkFile());
  assert.equal(r.status, 200, r.text);
  const links = store.links(r.json.projects[0]);
  assert.equal(links.length, 1);
  assert.equal(links[0].confirmed, true);
  assert.equal(links[0].source, 'user');
});

test('an unconfirmed link from a file stays unconfirmed for the owner and for a token', async () => {
  const file = linkFile(); file.links[0].confirmed = false;
  const { store, owner, as } = await setup();
  assert.equal(store.links((await owner('POST', '/api/import', file)).json.projects[0])[0].confirmed, false);
  assert.equal(store.links((await (await as('admin'))('POST', '/api/import', file)).json.projects[0])[0].confirmed, false);
});

test('drafts and manager tokens still cannot import and nothing is created', async () => {
  for (const scope of ['drafts', 'manager']) {
    const { store, as } = await setup();
    const before = store.list({}).length;
    const r = await (await as(scope))('POST', '/api/import', linkFile());
    assert.equal(r.status, 403, `${scope}: ${r.text}`);
    assert.equal(store.list({}).length, before, scope);
  }
});
