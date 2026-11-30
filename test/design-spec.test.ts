import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { buildDesignSpec, newEl } from '../shared/uikit.ts';

async function setup() {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, limiter: new LoginLimiter(), trustProxy: true });
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { cookie, 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(r.ok, `${method} ${path}: ${r.status}`);
    cookie = r.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return r.json() as Promise<any>;
  };
  await call('POST', '/api/auth/login', { password: 'correct horse battery' });
  const pid = (await call('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).id;
  const part = await call('POST', '/api/entities', { kind: 'part', project_id: pid, data: { name: 'AirPods' } });
  const addPage = (data: Record<string, string>) => call('POST', '/api/entities', { kind: 'page', project_id: pid, data: { part_id: part.id, elements: '[]', ...data } });
  return { call, part, addPage, spec: () => call('GET', `/api/entities/${part.id}/design-spec`) };
}

test('the served design spec states each page surface, size and sample values', async () => {
  const { addPage, spec } = await setup();
  await addPage({ name: 'Main', surface: 'Notch panel', width: '423', height: '300', samples: 'faces=3, user=anna', elements: JSON.stringify([{ id: 'a', type: 'text', props: { text: '{faces} faces' } }]) });
  await addPage({ name: 'Plain', width: '280' });
  await addPage({ name: 'Locked', surface: 'Lock screen' });
  await addPage({ name: 'Untouched' });
  const md: string = (await spec()).markdown;
  const [, main, plain, locked, untouched] = md.split(/^## Page /m);
  assert.match(main, /Surface: Notch panel, 423px wide, 300px tall\./);
  assert.match(main, /Sample values used in the preview: \{faces\} = 3, \{user\} = anna\./);
  assert.match(plain, /Size: 280px wide\./);
  assert.match(locked, /Surface: Lock screen\./);
  assert.doesNotMatch(untouched, /Surface:|Size:|Sample values/);
});

test('the served design spec names the page a button opens instead of showing its id', async () => {
  const { call, addPage, spec } = await setup();
  const main = await addPage({ name: 'Main' });
  const settings = await addPage({ name: 'Settings' });
  const one = newEl('button'); one.props = { ...one.props, label: 'More', opens: settings.id };
  const row = newEl('row'); row.props = { ...row.props, label: 'Options', opens: settings.id };
  const many = newEl('buttons'); many.props = { ...many.props, labels: 'Cancel, Save', opens: `, ${settings.id}` };
  await call('PATCH', `/api/entities/${main.id}`, { data: { elements: JSON.stringify([one, row, many]) } });
  const out = await spec();
  assert.equal(out.markdown.match(/when pressed, opens page "Settings"/g)?.length, 2);
  assert.match(out.markdown, /opens: Settings/);
  assert.ok(!out.markdown.includes(settings.id));
  assert.deepEqual(out.pages, [{ id: main.id, name: 'Main' }, { id: settings.id, name: 'Settings' }]);
});

test('a height without a width is still stated', () => {
  assert.match(buildDesignSpec('X', [{ name: 'P', elements: [], height: '200' }]).markdown, /Size: 200px tall\./);
});
