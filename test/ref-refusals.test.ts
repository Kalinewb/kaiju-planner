// A reference field ("Lives inside", "Related feature", ...) may only point at a record of the right kind in the same
// project. That keeps one project's records out of another's. The fields come from KINDS, so a new one is covered.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { KINDS } from '../shared/schema.ts';

const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const PW = 'correct horse battery';

const REFS = Object.values(KINDS).flatMap((k) => k.fields.filter((f) => f.type === 'ref').map((f) => ({ kind: k.kind, field: f })));

async function setup(who: 'owner' | 'drafts') {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-refs-')); temps.push(dir);
  const app = createApp({ store, auth, trustProxy: true, filesDir: join(dir, 'files') });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  let headers: Record<string, string> = { cookie };
  if (who === 'drafts') {
    const t = (await call('POST', '/api/tokens', { name: 'drafts bot', scope: 'drafts' }, headers)).json;
    headers = { authorization: `Bearer ${t.token}` };
  }
  const send = (m: string, p: string, b?: unknown) => call(m, p, b, headers);
  const make = (kind: string, project_id: string | null) => store.create({ kind, project_id, data: { name: `${kind} ${Math.random()}` } }).id;
  const here = make('project', null);
  const elsewhere = make('project', null);
  // Every record and every history line, so a refused request can be shown to have written neither
  const snapshot = () => JSON.stringify([db.prepare('SELECT * FROM entities ORDER BY id').all(), db.prepare('SELECT * FROM history ORDER BY rowid').all()]);
  return { store, send, make, here, elsewhere, snapshot };
}

test('there are reference fields to check', () => {
  assert.ok(REFS.length > 0);
});

for (const who of ['owner', 'drafts'] as const) {
  for (const { kind, field } of REFS) {
    const wrongKind = field.refKind === 'part' ? 'feature' : 'part';
    const refusal = `"${field.label}" points to something that does not exist in this project`;

    test(`${who}: ${kind}.${field.key} refuses another project and the wrong kind, and accepts a valid record`, async () => {
      const { store, send, make, here, elsewhere, snapshot } = await setup(who);
      const bad = {
        'a record of the right kind in another project': make(field.refKind!, elsewhere),
        'a record of the wrong kind in this project': make(wrongKind, here),
      };
      const valid = make(field.refKind!, here);
      const existing = make(kind, here); // unapproved, with the field empty, so only the reference check can refuse
      assert.equal(store.get(existing).approved, null);
      assert.equal(store.get(existing).data[field.key], undefined);

      for (const [what, target] of Object.entries(bad)) {
        const before = snapshot();
        const post = await send('POST', '/api/entities', { kind, project_id: here, data: { name: 'New', [field.key]: target } });
        assert.equal(post.status, 400, `POST with ${what}: ${JSON.stringify(post.json)}`);
        assert.equal(post.json.error, refusal, `POST with ${what}`);
        assert.equal(snapshot(), before, `POST with ${what} created or changed nothing`);

        const patch = await send('PATCH', `/api/entities/${existing}`, { data: { [field.key]: target } });
        assert.equal(patch.status, 400, `PATCH with ${what}: ${JSON.stringify(patch.json)}`);
        assert.equal(patch.json.error, refusal, `PATCH with ${what}`);
        assert.equal(snapshot(), before, `PATCH with ${what} changed nothing`);
      }

      const post = await send('POST', '/api/entities', { kind, project_id: here, data: { name: 'New', [field.key]: valid } });
      assert.equal(post.status, 201, JSON.stringify(post.json));
      assert.equal(store.get(post.json.id).data[field.key], valid);
      const patch = await send('PATCH', `/api/entities/${existing}`, { data: { [field.key]: valid } });
      assert.equal(patch.status, 200, JSON.stringify(patch.json));
      assert.equal(store.get(existing).data[field.key], valid);
    });
  }
}
