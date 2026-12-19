// "Room on your planner" in Settings: hidden while the switch is off, every sentence it says, and Try again. And the one
// line on the Overview: only when room is low, never while the switch is off or when the request fails.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { Store } from '../server/store.ts';
import { openDb } from '../server/db.ts';
import { roomLeft, roomUsed, sizeText } from '../shared/size-text.ts';
import { megabytes } from '../shared/importLimit.ts';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const roomFile: string = '../web/src/room-card.tsx';
const { RoomCard, RoomLine } = await import(roomFile);
const overviewFile: string = '../web/src/overview.tsx';
const { Overview } = await import(overviewFile);

const MB = 1024 * 1024;
const GB = 1024 * MB;
const NONE = { free: 2.19 * GB, low: false, copies: 0, bytes: 0, kept_for_help: 0, unchecked: [] as string[] };
const tick = () => act(async () => new Promise<void>((done) => setTimeout(done, 5)));
const named = (box: FakeNode, name: string) => box.all().filter((n) => n.nodeName === name);
const press = async (button: FakeNode) => act(async () => (button as any)[Object.keys(button).find((k) => k.startsWith('__reactProps'))!].onClick({ preventDefault() {} }));

const card = (t: TestContext, info: object, on = true, asked: string[] = []) =>
  draw(t, createElement(MemoryRouter, null, createElement(RoomCard, { settings: { data: { planner_room: on }, error: null } })), (url) => { asked.push(url); return info; });

test('size helper: free room is rounded down, used room up, in MB under a gigabyte and GB above', () => {
  assert.equal(roomLeft(180 * MB + 1), '180 MB');
  assert.equal(roomUsed(180 * MB + 1), '181 MB');
  assert.equal(roomLeft(2.19 * GB), '2.1 GB');
  assert.equal(roomUsed(1.21 * GB), '1.3 GB');
  assert.equal(roomLeft(GB), '1 GB');
  assert.equal(roomLeft(GB - 1), '1023 MB');
  assert.equal(roomUsed(GB - 1), '1 GB', 'never "1024 MB"');
  assert.equal(roomLeft(0), '0 MB');
  assert.equal(roomUsed(0), '0 MB');
  assert.equal(roomUsed(1), '1 MB');
  assert.equal(sizeText(5 * MB, 'down'), '5 MB');
  assert.equal(megabytes(5 * MB + 1), '5.1 MB', 'megabytes() is as it was');
});

test('room card: hidden while off, unread or failed, and asks the planner nothing', async (t) => {
  const asked: string[] = [];
  for (const settings of [{ data: { planner_room: false }, error: null }, { data: null, error: null }, { data: { planner_room: true }, error: 'offline' }]) {
    const box = await draw(t, createElement(MemoryRouter, null, createElement(RoomCard, { settings })), (url) => { asked.push(url); return NONE; });
    assert.equal(box.textContent, '');
  }
  assert.deepEqual(asked, []);
});

test('room card: enough room, in one sentence with a heading', async (t) => {
  const asked: string[] = [];
  const box = await card(t, NONE, true, asked);
  assert.equal(named(box, 'H2')[0].textContent, 'Room on your planner');
  assert.ok(box.textContent.includes('Your planner has 2.1 GB of room left.'), box.textContent);
  assert.doesNotMatch(box.textContent, /running out|could not find out|Loading/);
  assert.deepEqual(asked, ['/api/old-copies']);
});

test('room card: low room says how much is left, what may stop, and what to do', async (t) => {
  const box = await card(t, { ...NONE, free: 180 * MB, low: true });
  assert.ok(box.textContent.includes('Your planner is running out of room: 180 MB left. Updates and safety copies may stop working.'), box.textContent);
  assert.ok(box.textContent.includes('Ask whoever set up your planner to give it more room. If Kaiju runs on this computer, free some space on it.'), box.textContent);
  assert.doesNotMatch(box.textContent, /has .* of room left/);
});

test('room card: room that cannot be read is said, and the copies are still listed', async (t) => {
  const box = await card(t, { ...NONE, free: null, copies: 3, bytes: 5 * MB });
  assert.ok(box.textContent.includes('Kaiju could not find out how much room is left.'), box.textContent);
  assert.doesNotMatch(box.textContent, /running out|of room left/);
  assert.ok(box.textContent.includes('3 old copies take 5 MB.'), box.textContent);
});

test('room card: the copies sentence, with their size rounded up', async (t) => {
  const box = await card(t, { ...NONE, copies: 46, bytes: 1.21 * GB });
  assert.ok(box.textContent.includes('Kaiju makes a copy before each update and import, so you can go back. 46 old copies take 1.3 GB.'), box.textContent);
  assert.ok((await card(t, { ...NONE, copies: 1, bytes: 3 * MB })).textContent.includes('1 old copy takes 3 MB.'));
  const none = (await card(t, NONE)).textContent;
  assert.ok(none.includes('There are no old copies on your planner.'), none);
  assert.doesNotMatch(none, /take/);
});

test('room card: copies that hold text saved when an update failed are named, and never offered for removal', async (t) => {
  const one = (await card(t, { ...NONE, kept_for_help: 1 })).textContent;
  assert.ok(one.includes('1 copy holds text saved when an update failed. Kaiju never removes it.'), one);
  const two = (await card(t, { ...NONE, kept_for_help: 2 })).textContent;
  assert.ok(two.includes('2 copies hold text saved when an update failed. Kaiju never removes them.'), two);
  assert.doesNotMatch((await card(t, NONE)).textContent, /saved when an update failed/);
});

test('room card: a folder that could not be checked is said in plain words, never by its folder name', async (t) => {
  const one = await card(t, { ...NONE, unchecked: ['pre-update-copies'] });
  assert.ok(one.textContent.includes('Kaiju could not look in the copies made before updates, so it is not counted here. Ask whoever set up your planner to check it.'), one.textContent);
  const both = (await card(t, { ...NONE, unchecked: ['pre-update-copies', 'pre-import-copies'] })).textContent;
  assert.ok(both.includes('the copies made before updates or in the copies made before imports, so they are not counted here.'), both);
  assert.doesNotMatch(one.textContent + both, /pre-update|pre-import|kaiju\.db|\.db\b/);
});

test('room card: it only shows; no button removes anything and no sentence promises that', async (t) => {
  const box = await card(t, { ...NONE, free: 100 * MB, low: true, copies: 40, bytes: GB, kept_for_help: 1, unchecked: ['pre-import-copies'] });
  assert.equal(named(box, 'BUTTON').length, 0);
  assert.doesNotMatch(box.textContent, /Remove them|Remove old|Removing|can remove|get back|give back|gives back/i);
});

test('room card: a failed request says what happened and offers Try again, which asks again', async (t) => {
  let fail = true;
  const asked: string[] = [];
  const box = await draw(t, createElement(MemoryRouter, null, createElement(RoomCard, { settings: { data: { planner_room: true }, error: null } })), (url) => {
    asked.push(url);
    if (fail) throw new TypeError('fetch failed');
    return NONE;
  });
  assert.match(box.textContent, /Could not look up the room on your planner\. .*Check your connection, then press Try again\./);
  assert.doesNotMatch(box.textContent, /fetch failed|TypeError/);
  const retry = named(box, 'BUTTON').find((b) => b.textContent === 'Try again');
  assert.ok(retry, box.textContent);
  fail = false;
  await press(retry);
  await tick();
  assert.ok(box.textContent.includes('Your planner has 2.1 GB of room left.'), box.textContent);
  assert.doesNotMatch(box.textContent, /Try again/);
  assert.equal(asked.length, 2);
});

test('room card: it is laid out like the other cards and has no fixed width', () => {
  const source = readFileSync(new URL('../web/src/room-card.tsx', import.meta.url), 'utf8');
  assert.match(source, /<Card className="lg:col-span-2">/);
  assert.doesNotMatch(source, /\bw-\[\d|\bwidth:/);
});

// ---- the Overview line ----

/** The Overview with the planner's answers; `room` is what GET /api/room does (an object, or 'fails'). */
async function overview(t: TestContext, expState: unknown, room: object | 'fails') {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const asked: string[] = [];
  const routes = [{ element: createElement(Outlet, { context: { expState } }), children: [{ path: '/', element: createElement(Overview) }] }];
  const page = await draw(t, createElement(RouterProvider, { router: createMemoryRouter(routes, { initialEntries: ['/'] }) }), (url) => {
    asked.push(url);
    if (url === '/api/room') { if (room === 'fails') throw new TypeError('fetch failed'); return room; }
    if (url.startsWith('/api/overview')) return [{ project, summary: store.summary(project.id) }];
    return [];
  });
  for (let i = 0; i < 20; i++) await tick();
  return { page, asked };
}
const ON = { four_places: false, planner_room: true };

test('overview line: low room says how much is left and links to Settings', async (t) => {
  const { page, asked } = await overview(t, ON, { on: true, free: 180 * MB, low: true });
  assert.ok(page.textContent.includes('Your planner is running out of room (180 MB left).'), page.textContent);
  const link = named(page, 'A').find((a) => a.textContent === 'See what you can do');
  assert.ok(link, page.textContent);
  assert.equal(link.attributes.href, '/settings');
  assert.match(link.attributes.class ?? '', /tap-link/, 'a touch target of at least 44 px');
  assert.equal(asked.filter((u) => u === '/api/room').length, 1, 'asked once');
});

test('overview line: nothing when there is enough room', async (t) => {
  const { page, asked } = await overview(t, ON, { on: true, free: 5 * GB, low: false });
  assert.ok(asked.includes('/api/room'));
  assert.doesNotMatch(page.textContent, /running out of room|See what you can do/);
});

test('overview line: nothing when the room is not known', async (t) => {
  const { page } = await overview(t, ON, { on: true, free: null, low: false });
  assert.doesNotMatch(page.textContent, /running out of room|See what you can do|Loading room/);
});

test('overview line: nothing, and nothing asked, while the switch is off or not read yet', async (t) => {
  for (const expState of [{ four_places: false, planner_room: false }, { four_places: false }, 'loading', 'failed']) {
    const { page, asked } = await overview(t, expState, { on: true, free: 1 * MB, low: true });
    assert.ok(!asked.includes('/api/room'), `asked with ${JSON.stringify(expState)}`);
    assert.doesNotMatch(page.textContent, /running out of room/);
  }
});

test('overview line: nothing when the planner says the switch is off', async (t) => {
  const { page } = await overview(t, ON, { on: false, free: null, low: false });
  assert.doesNotMatch(page.textContent, /running out of room/);
});

test('overview line: a failed request shows nothing, not even an error, and the Overview is still there', async (t) => {
  const { page, asked } = await overview(t, ON, 'fails');
  assert.ok(asked.includes('/api/room'));
  assert.doesNotMatch(page.textContent, /running out of room|See what you can do|Try again|Could not|Can't reach/);
  assert.ok(page.textContent.includes('Garden'), page.textContent);
});

test('overview line: it is a lazy piece, loaded apart from the first screen, on the empty Overview too', () => {
  const source = readFileSync(new URL('../web/src/overview.tsx', import.meta.url), 'utf8');
  assert.ok(source.includes("lazyPage(() => import('./room-card.tsx'), 'RoomLine', null)"));
  assert.doesNotMatch(source, /import \{[^}]*\} from '\.\/room-card/);
  assert.equal(source.match(/<RoomLine \/>/g)?.length, 2);
  const settings = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assert.ok(settings.includes("lazyPage(() => import('./room-card.tsx'), 'RoomCard', null)"));
  assert.doesNotMatch(settings, /import \{[^}]*\} from '\.\/room-card/);
});
