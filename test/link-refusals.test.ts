// POST /api/links refuses a relationship across projects, to itself, added twice, or to a record that is not there.
// Every refusal leaves both projects' relationship lists and histories exactly as they were.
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
type Call = (m: string, p: string, b?: unknown) => Promise<{ status: number; json: any }>;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-linkref-'), 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner: Call = (m, p, b) => call(m, p, b, { cookie });
  const drafts = (async (): Promise<Call> => {
    const { token } = (await owner('POST', '/api/tokens', { name: 'drafts bot', scope: 'drafts' })).json;
    return (m, p, b) => call(m, p, b, { authorization: `Bearer ${token}` });
  })();
  const mk = (name: string) => {
    const project = store.create({ kind: 'project', data: { name } }).id;
    const feature = (n: string) => store.create({ kind: 'feature', project_id: project, data: { name: n } }).id;
    return { project, a: feature(`${name} A`), b: feature(`${name} B`) };
  };
  const one = mk('One'); const two = mk('Two');
  // Both projects' relationships and histories, through the API, as the owner sees them.
  const seen = async () => {
    const out: unknown[] = [];
    for (const p of [one.project, two.project]) out.push((await owner('GET', `/api/projects/${p}/links`)).json, (await owner('GET', `/api/projects/${p}/history`)).json);
    return out;
  };
  return { owner, drafts: await drafts, one, two, seen };
}

for (const who of ['owner', 'drafts'] as const) {
  test(`${who}: a relationship that is across projects, to itself, twice or to nothing is refused and changes nothing`, async () => {
    const s = await setup();
    const call = who === 'owner' ? s.owner : s.drafts;
    const post = (b: Record<string, unknown>) => call('POST', '/api/links', { type: 'depends_on', ...b });
    const { one, two } = s;

    // One real relationship first, so the "twice" case has something to repeat.
    const first = await post({ project_id: one.project, from_id: one.a, to_id: one.b });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const before = await s.seen();

    const refusals: [string, number, Record<string, unknown>][] = [
      ['from_id is in the other project', 400, { project_id: one.project, from_id: two.a, to_id: one.b }],
      ['to_id is in the other project', 400, { project_id: one.project, from_id: one.a, to_id: two.b }],
      ['project_id is neither end\'s project', 400, { project_id: two.project, from_id: one.a, to_id: one.b }],
      ['from_id equals to_id', 400, { project_id: one.project, from_id: one.a, to_id: one.a }],
      ['the same from, to and type twice', 409, { project_id: one.project, from_id: one.a, to_id: one.b }],
      ['from_id does not exist', 404, { project_id: one.project, from_id: 'no-such-record', to_id: one.b }],
      ['to_id does not exist', 404, { project_id: one.project, from_id: one.a, to_id: 'no-such-record' }],
    ];
    for (const [what, status, body] of refusals) {
      const r = await post(body);
      assert.equal(r.status, status, `${what}: ${JSON.stringify(r.json)}`);
      assert.equal(typeof r.json.error, 'string', what);
      assert.deepEqual(await s.seen(), before, `${what} changed something`);
    }

    // The same pair with another type is a different relationship, so the 409 is about the type too.
    assert.equal((await post({ project_id: one.project, from_id: one.a, to_id: one.b, type: 'related' })).status, 201);
  });
}

test('a bulk import that lists the same relationship twice saves it once and reports the second as skipped', async () => {
  const s = await setup();
  const pair = { from: 'Search', to: 'Login', type: 'related' };
  const r = await s.drafts('POST', '/api/bulk', {
    project_id: s.one.project,
    features: [{ name: 'Search' }, { name: 'Login' }],
    links: [pair, pair],
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const report = r.json.report ?? r.json;
  assert.equal(report.created.filter((x: any) => x.kind.startsWith('link')).length, 1);
  assert.equal(report.skipped.filter((x: any) => x.kind === 'link').length, 1);
  const links = (await s.owner('GET', `/api/projects/${s.one.project}/links`)).json;
  assert.equal(links.length, 1);
});
