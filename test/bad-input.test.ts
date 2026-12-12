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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const BAD: [string, string | undefined][] = [
  ['cut-off JSON', '{'], ['empty body', ''], ['no body', undefined], ['null', 'null'],
  ['a list', '[]'], ['a string', '"hello"'], ['a number', '7'],
];

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const filesDir = join(tempDir('kaiju-bad-'), 'files');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir });
  const raw = async (m: string, p: string, body?: BodyInit, h: Record<string, string> = {}) => app.request(p, { method: m, headers: { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json', ...h }, body });
  const login = await raw('POST', '/api/auth/login', JSON.stringify({ password: 'correct horse battery' }));
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const make = async (b: unknown) => (await (await raw('POST', '/api/entities', JSON.stringify(b), { cookie })).json() as { id: string }).id;
  const pid = await make({ kind: 'project', data: { name: 'P' } });
  const eid = await make({ kind: 'part', project_id: pid, data: { name: 'Notch' } });
  return { raw, cookie, eid, filesDir };
}

const routes = (id: string): [string, string][] => [
  ['POST', '/api/entities'], ['PATCH', `/api/entities/${id}`], ['POST', `/api/entities/${id}/status`],
  ['POST', '/api/reorder'], ['POST', '/api/links'], ['POST', '/api/ai/accept-feature'],
];

async function assertPlain400(r: Response, what: string) {
  assert.equal(r.status, 400, what);
  assert.equal((await r.json() as { error: string }).error, 'The request was not valid JSON. Send a JSON object.', what);
}

test('a body that is not a JSON object gets a plain 400', async () => {
  const { raw, cookie, eid } = await setup();
  for (const [m, p] of routes(eid))
    for (const [name, body] of BAD) await assertPlain400(await raw(m, p, body, { cookie }), `${m} ${p}, ${name}`);
});

test('a drafts-only token gets the same plain 400, and keeps its limits', async () => {
  const { raw, cookie, eid } = await setup();
  const made = await raw('POST', '/api/tokens', JSON.stringify({ name: 't', scope: 'drafts' }), { cookie });
  const authorization = `Bearer ${(await made.json() as { token: string }).token}`;
  for (const [m, p] of [['POST', '/api/entities'], ['PATCH', `/api/entities/${eid}`], ['POST', '/api/links']])
    for (const [name, body] of BAD) await assertPlain400(await raw(m, p, body, { authorization }), `${m} ${p}, ${name}`);
  // the permission check still comes before the body is read
  assert.equal((await raw('POST', `/api/entities/${eid}/status`, '{', { authorization })).status, 403);
});

test('a picture whose file is gone from disk is "Not found", like an unknown id', async () => {
  const { raw, cookie, filesDir } = await setup();
  const { id } = await (await raw('POST', '/api/files', PNG, { cookie })).json() as { id: string };
  rmSync(join(filesDir, id));
  for (const fid of [id, '00000000-0000-0000-0000-000000000000']) {
    const r = await raw('GET', `/api/files/${fid}`, undefined, { cookie });
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'That picture was not found. It may have been deleted, or it was not kept when this planner was restored. Add the picture again.', code: 'not_found' });
  }
});
