// A long note on a check is kept whole: reading it never cuts it, so the next save cannot lose the end.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { parseItems } from '../shared/qa.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const LONG = `${'x'.repeat(1480)} the end · Issue created`.padStart(1500, 'y');

test('a 1500-character note is read whole', () => {
  assert.ok(LONG.length >= 1500);
  assert.equal(parseItems(JSON.stringify([{ id: 'a', text: 'Opens', note: LONG }]))[0].note, LONG);
});

test('a long note survives being saved, changed on another check and saved again', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-note-'), 'files') });
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  headers.cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const checks = [{ id: 'a', text: 'Opens', state: 'todo', note: '' }, { id: 'b', text: 'Saves', state: 'todo', note: '' }];
  const qa = store.create({ kind: 'qa', project_id: project.id, data: { name: 'Release check', items: JSON.stringify(checks) } });
  const save = async (items: unknown) => {
    const r = await app.request(`/api/entities/${qa.id}`, { method: 'PATCH', headers, body: JSON.stringify({ data: { items: JSON.stringify(items) } }) });
    assert.equal(r.status, 200);
  };
  const read = () => parseItems(store.get(qa.id).data.items);

  await save([{ ...checks[0], state: 'fail', note: LONG }, checks[1]]);
  const items = read();
  items[1].state = 'pass';
  await save(items);
  assert.deepEqual(read().map((i) => [i.state, i.note]), [['fail', LONG], ['pass', '']]);
});

test('a note that is not text reads as empty', () => {
  const notes = [undefined, null, 5, true, {}, ['x']];
  assert.deepEqual(parseItems(JSON.stringify(notes.map((note) => ({ text: 'Opens', note })))).map((i) => i.note), notes.map(() => ''));
});
