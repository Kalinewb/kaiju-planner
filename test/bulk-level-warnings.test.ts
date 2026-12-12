// Bulk import says what a token's level leaves out: QA results need "manager", and the tool description names
// the level an issue's Verified or Won't fix needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
type Call = (m: string, p: string, b?: unknown) => Promise<{ status: number; json: any; text: string }>;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner: Call = (m, p, b) => call(m, p, b, { cookie });
  const as = async (scope: string): Promise<Call> => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json.token as string;
    return (m, p, b) => call(m, p, b, { authorization: `Bearer ${t}` });
  };
  return { owner, as };
}

const LEVELS = ['drafts', 'manager', 'admin', 'full', 'owner'] as const;
const SETS_RESULTS: Record<string, boolean> = { drafts: false, manager: true, admin: true, full: true, owner: true };
const WARNING = /"Smoke test": the checklist was added, but its pass, fail and skip results were left out .* Only a "manager" token or stronger can set results/;

const body = () => ({
  project: { name: 'Shop' },
  qa: [
    { name: 'Smoke test', items: [{ text: 'Opens', state: 'pass' }, { text: 'Closes', state: 'fail', note: 'Hangs' }, { text: 'Prints', state: 'skip' }, 'Saves'] },
    { name: 'Plain list', items: ['One', { text: 'Two' }, { text: 'Three', state: 'todo' }] },
  ],
});

for (const level of LEVELS) {
  test(`QA results with ${level === 'owner' ? 'the owner\'s login' : `a "${level}" token`}`, async () => {
    const { owner, as } = await setup();
    const who = level === 'owner' ? owner : await as(level);
    const sets = SETS_RESULTS[level];

    const dry = await who('POST', '/api/bulk', { ...body(), dry_run: true });
    assert.equal(dry.status, 200, dry.text);
    const dryWarn = dry.json.warnings.filter((w: string) => /pass, fail and skip/.test(w));
    assert.equal(dryWarn.length, sets ? 0 : 1, JSON.stringify(dry.json.warnings));
    if (!sets) assert.match(dryWarn[0], WARNING);
    assert.equal((await owner('GET', '/api/entities?kind=project')).json.length, 0, 'a dry run saved something');

    const r = await who('POST', '/api/bulk', body());
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.warnings, dry.json.warnings);
    assert.equal(r.json.created.filter((c: any) => c.kind === 'qa').length, 2);
    assert.equal(r.json.skipped.length, 0);
    // One warning per checklist, and none for the checklist that sent no results.
    assert.doesNotMatch(r.json.warnings.join('\n'), /Plain list/);

    const lists = Object.fromEntries((await owner('GET', `/api/entities?project=${r.json.project_id}&kind=qa`)).json.map((e: any) => [e.title, e]));
    const items = JSON.parse(lists['Smoke test'].data.items);
    assert.deepEqual(items.map((i: any) => i.text), ['Opens', 'Closes', 'Prints', 'Saves']);
    assert.deepEqual(items.map((i: any) => i.state), sets ? ['pass', 'fail', 'skip', 'todo'] : ['todo', 'todo', 'todo', 'todo']);
    assert.equal(items[1].note, 'Hangs', 'a note is kept at every level');
  });
}

test('a "drafts" checklist with only a todo state, or no states, gets no results warning', async () => {
  const { as } = await setup();
  const drafts = await as('drafts');
  const r = await drafts('POST', '/api/bulk', { project: { name: 'Quiet' }, qa: [{ name: 'A', items: ['x', { text: 'y', state: 'todo' }, { text: 'z', state: 'maybe' }] }] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.warnings, []);
});

test('a drafts token sending results for a checklist that already exists is told nothing extra, since nothing is added', async () => {
  const { as } = await setup();
  const drafts = await as('drafts');
  const first = await drafts('POST', '/api/bulk', { project: { name: 'Twice' }, qa: [{ name: 'Smoke test', items: ['x'] }] });
  const again = await drafts('POST', '/api/bulk', { project_id: first.json.project_id, qa: [{ name: 'Smoke test', items: [{ text: 'x', state: 'pass' }] }] });
  assert.equal(again.json.created.length, 0);
  assert.equal(again.json.skipped.length, 1);
  assert.doesNotMatch(again.json.warnings.join('\n'), /pass, fail and skip/);
});

test('the kaiju_bulk_import description names the levels for QA results and for an issue\'s Verified or Won\'t fix', () => {
  const src = readFileSync(new URL('../mcp/server.ts', import.meta.url), 'utf8');
  const start = src.indexOf("tool('kaiju_bulk_import'");
  const desc = src.slice(start, src.indexOf("{ dry_run:", start));
  assert.ok(start > 0 && desc.length > 100);
  assert.match(desc, /manager token or stronger/);
  assert.match(desc, /QA check may carry a "state" \(pass, fail or skip\)/);
  assert.match(desc, /Verified or Won\\'t fix needs an admin or full token/);
});
