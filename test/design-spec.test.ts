import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDesignSpec, newEl, specPage } from '../shared/uikit.ts';
import { loadSize, shownWidth, sizeFields } from '../web/src/page-size.ts';
import type { PageSize } from '../web/src/page-size.ts';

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

// The app's copied spec is written from what is on screen, which can be newer than the page list.
const onScreen = (size: PageSize, surface = '') =>
  buildDesignSpec('X', [specPage({ id: 'p', title: 'P', data: {} }, [], { ...sizeFields(size), surface, samples: '' })]).markdown;

test('in the app, a width that was never chosen shows as 340 but is not saved or stated', () => {
  const fresh = loadSize({});
  assert.equal(shownWidth(fresh), '340');
  assert.deepEqual(sizeFields(fresh), { width: '', height: '' });
  assert.doesNotMatch(onScreen(fresh), /Surface:|Size:/);
  assert.match(onScreen(fresh, 'Window'), /Surface: Window\./);
  assert.deepEqual(sizeFields({ ...fresh, h: '300' }), { width: '', height: '300' });
  assert.match(onScreen({ ...fresh, h: '300' }), /Size: 300px tall\./);
});

test('in the app, a chosen width of 340 is stated even before the page list is read again', () => {
  const chosen = { ...loadSize({}), w: '340' };
  assert.match(onScreen(chosen), /Size: 340px wide\./);
  assert.match(onScreen(chosen, 'Window'), /Surface: Window, 340px wide\./);
  assert.match(onScreen(loadSize({ width: '340' })), /Size: 340px wide\./);
});

test('in the app, an emptied width box stays empty and states no width', () => {
  const cleared: PageSize = { w: '', h: '' };
  assert.equal(shownWidth(cleared), '');
  assert.doesNotMatch(onScreen(cleared), /Size:/);
});

test('the designer loads, saves, copies and describes page sizes through those rules', () => {
  const designer = readFileSync(join(import.meta.dirname, '..', 'web', 'src', 'designer.tsx'), 'utf8');
  assert.match(designer, /setSize\(loadSize\(page\.data\)\)/);
  assert.match(designer, /data: sizeFields\(\{ w, h \}\)/);
  assert.match(designer, /elements: JSON\.stringify\(els\), \.\.\.sizeFields\(size\)/);
  assert.match(designer, /specPage\(p, els, \{ \.\.\.sizeFields\(size\), surface, samples \}\)/);
  // Changing the height must pass the width on as it is, so it does not become chosen.
  assert.match(designer, /saveSize\(size\.w, e\.target\.value\)/);
});
