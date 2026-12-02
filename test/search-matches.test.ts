import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

function setup() {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db);
  auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', 'x-forwarded-proto': 'http', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null };
  };
  return { store, call };
}

async function world() {
  const { store, call } = setup();
  await call('POST', '/api/auth/login', { password: 'correct horse battery' });
  const pid = store.create({ kind: 'project', data: { name: 'Home' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: pid, data: { part_id: part.id, ...data } });
  const search = async (q: string, extra = '') => {
    const r = await call('GET', `/api/entities?q=${encodeURIComponent(q)}${extra}`);
    assert.equal(r.status, 200);
    return (r.json as { id: string }[]).map((e) => e.id);
  };
  return { store, call, pid, part, make, search };
}

test('Search finds words in a title and in a visible field, in any capitals and any alphabet', async () => {
  const { make, search } = await world();
  const a = make('feature', { name: 'Login', description: 'Lets people sign in with a Passphrase' });
  const b = make('feature', { name: 'Ärger melden', description: '' });
  assert.deepEqual(await search('login'), [a.id]);
  assert.deepEqual(await search('PASSPHRASE'), [a.id]);
  assert.deepEqual(await search('ÄRGER'), [b.id]);
  assert.deepEqual(await search('ärger'), [b.id]);
});

test('Search does not match field names, ids or the part a record belongs to', async () => {
  const { make, search, part, pid } = await world();
  const f = make('feature', { name: 'Login', description: 'Sign in' });
  assert.deepEqual(await search('description'), []);
  assert.deepEqual(await search('part_id'), []);
  assert.deepEqual(await search(part.id), []);
  assert.deepEqual(await search(part.id.slice(0, 8)), []);
  assert.deepEqual(await search(f.id.slice(0, 8)), []);
  assert.deepEqual(await search(pid), []);
});

test('Search treats every character literally', async () => {
  const { make, search } = await world();
  const pct = make('feature', { name: '100% done' });
  const under = make('feature', { name: 'snake_case name' });
  const other = make('feature', { name: 'snakeXcase name' });
  const quote = make('feature', { name: 'Plain', description: 'He said "hello" there' });
  const multi = make('feature', { name: 'Plain two', description: 'first line\nsecond line' });
  assert.deepEqual(await search('%'), [pct.id]);
  assert.deepEqual(await search('_'), [under.id]);
  assert.deepEqual(await search('snake_case'), [under.id]);
  assert.ok(!(await search('snake_case')).includes(other.id));
  assert.deepEqual(await search('"hello"'), [quote.id]);
  assert.deepEqual(await search('line\nsecond'), [multi.id]);
  assert.deepEqual(await search('\\'), []);
});

test('Search finds a QA check text and note, and never a check state or id', async () => {
  const { make, search } = await world();
  const items = JSON.stringify([
    { id: 'abcd1234', text: 'Reset the login code', state: 'fail', note: 'Mail came late' },
    { id: 'zzzz9999', text: 'Log out', state: 'pass', note: '' },
  ]);
  const qa = make('qa', { name: 'Checks', items });
  assert.deepEqual(await search('reset the login'), [qa.id]);
  assert.deepEqual(await search('came late'), [qa.id]);
  for (const q of ['fail', 'pass', 'todo', 'abcd1234', 'zzzz', '"text"', 'note']) assert.deepEqual(await search(q), [], q);
});

test('Search finds the words on a screen page, and not its element types, ids, kinds or page names', async () => {
  const { make, search } = await world();
  const elements = JSON.stringify([
    { id: 'el-xyz1', type: 'header', props: { title: 'Welcome back', icon: 'house', style: 'title' } },
    { id: 'el-xyz2', type: 'button', props: { label: 'Continue', kind: 'primary', opens: 'Settings page' } },
    { id: 'el-xyz3', type: 'buttons', props: { labels: 'Cancel, Save', kinds: 'quiet, destructive', opens: 'Hidden target', align: 'right' } },
    { id: 'el-xyz4', type: 'chart', props: { label: 'Usage', kind: 'bars', values: '3, 6, 4777', caption: '' } },
    { id: 'el-xyz5', type: 'tiles', props: { items: 'CPU:9123, Memory:60', unit: '%' } },
    { id: 'el-xyz6', type: 'dropdown', props: { label: 'Theme', options: 'Light, Dark', selected: '1', inline: 'false' } },
  ]);
  const page = make('page', { name: 'Home screen', elements });
  for (const q of ['welcome back', 'continue', 'cancel', 'usage', 'cpu', 'memory', 'dark']) assert.deepEqual(await search(q), [page.id], q);
  for (const q of ['header', 'buttons', 'tiles', 'el-xyz', 'primary', 'quiet', 'destructive', 'Settings page', 'Hidden target', 'bars', 'house', '4777', '9123', 'props', 'elements']) assert.deepEqual(await search(q), [], q);
});

test('Search does not read a screenshot\'s image file id', async () => {
  const { store, make, search } = await world();
  const shot = make('shot', { name: 'Login picture' });
  store.db.prepare('UPDATE entities SET data = ? WHERE id = ?').run(JSON.stringify({ name: 'Login picture', part_id: shot.data.part_id, file: 'f1234abcd.png' }), shot.id);
  assert.deepEqual(await search('login picture'), [shot.id]);
  assert.deepEqual(await search('f1234abcd'), []);
  assert.deepEqual(await search('.png'), []);
});

test('Search keeps the project and kind filters and the order', async () => {
  const { store, make, pid, search } = await world();
  const other = store.create({ kind: 'project', data: { name: 'Elsewhere' } }).id;
  const a = make('feature', { name: 'Zeta thing' });
  const b = make('feature', { name: 'Alpha thing' });
  const d = make('decision', { name: 'Thing decided' });
  assert.deepEqual(await search('thing', `&project=${pid}&kind=feature`), [a.id, b.id]);
  assert.deepEqual(await search('thing', `&project=${other}`), []);
  assert.deepEqual(await search('thing', `&kind=decision`), [d.id]);
});
