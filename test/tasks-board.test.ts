// Moving, completing and filtering tasks on the Tasks board. The real screen is drawn by React into just enough of a
// page and talks to a real server holding its records in memory.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { TASK_STATUSES } from '../shared/schema.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

// The shared page, plus what this screen also asks of it.
Object.assign(FakeNode.prototype, { scrollIntoView() {}, contains(this: FakeNode, n: FakeNode) { return n === this || this.all().includes(n); }, querySelector: () => null, querySelectorAll: () => [] });
// Which elements the screen has scrolled into sight.
const scrolled: unknown[] = [];
Object.assign(FakeNode.prototype, { scrollIntoView(this: FakeNode) { scrolled.push(this); } });
const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
doc.addEventListener = doc.removeEventListener = () => {};
doc.body = doc.createElement('body');
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = async (file: string) => import(file);
const { Kanban } = await load('../web/src/planning.tsx');
const { ScopeContext } = await load('../web/src/scope.tsx');

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** The Tasks board of a project with two features and three tasks to do, on a real, logged-in server. */
async function board(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  // `sent` lists every change the screen asked for; `offline` stops changes reaching the planner, and they wait while `wait` is set.
  const net = { offline: false, wait: null as null | Promise<void>, sent: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if ((init?.method ?? 'GET') !== 'GET') {
      net.sent.push(`${init!.method} ${url}`);
      await net.wait;
      if (net.offline) throw new TypeError('fetch failed');
    }
    return app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  };

  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const watering = make('feature', { name: 'Watering' }), planting = make('feature', { name: 'Planting' });
  const hose = make('task', { name: 'Fix the hose', feature_id: watering.id });
  const butt = make('task', { name: 'Fill the water butt', feature_id: watering.id });
  const beans = make('task', { name: 'Sow the beans', feature_id: planting.id });

  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/', element: createElement(Kanban) }] }]);
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));

  const all = (): any[] => box.all();
  const text = () => box.textContent as string;
  /** Lets the screen work until it shows what is expected. */
  async function until(what: string, shown: () => boolean) {
    const end = Date.now() + 5000;
    while (!shown()) {
      assert.ok(Date.now() < end, `never saw ${what} on screen: ${text()}`);
      await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    }
  }
  const columns = () => all().filter((n) => props(n)?.onDrop);
  const column = (status: string) => columns().find((n) => n.childNodes[0].childNodes[0].textContent === status)!;
  const cards = (within: any): any[] => within.all().filter((n: any) => props(n)?.draggable);
  const title = (card: any) => card.childNodes[0].textContent as string;
  /** Each column's count and the cards in it, by their titles. */
  const shown = () => Object.fromEntries(columns().map((c) => [c.childNodes[0].childNodes[0].textContent, { count: Number(c.childNodes[0].childNodes[1].textContent), cards: cards(c).map(title).sort() }]));
  /** What `shown` should give when these are the only cards. */
  const expected = (where: Record<string, string[]>) => Object.fromEntries(TASK_STATUSES.map((s) => [s, { count: where[s]?.length ?? 0, cards: [...(where[s] ?? [])].sort() }]));
  const select = (label: string) => all().find((n) => n.nodeName === 'SELECT' && n.attributes['aria-label'] === label);
  const choose = async (label: string, value: string) => {
    assert.ok(select(label), `no list "${label}" on screen: ${text()}`);
    await act(async () => { props(select(label)).onChange({ target: { value } }); });
  };
  const dialog = () => all().find((n) => n.attributes.role === 'dialog');
  await until('the cards', () => cards(box).length === 3);

  return {
    net, hose, butt, beans, watering, planting, text, until, shown, expected, choose, dialog,
    status: (task: { id: string }) => store.get(task.id)!.status,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    /** Whether every message on screen has been scrolled into sight. */
    alertsInSight: () => all().filter((n) => n.attributes.role === 'alert').every((n) => scrolled.includes(n)),
    in: (status: string, name: string) => cards(column(status)).some((c) => title(c) === name),
    /** Picks up a card and lets go of it over a column. */
    async drop(name: string, status: string) {
      const card = cards(box).find((c) => title(c) === name);
      const carried: Record<string, string> = {};
      const dataTransfer = { setData: (type: string, v: string) => { carried[type] = v; }, getData: (type: string) => carried[type] ?? '' };
      await act(async () => { props(card).onDragStart({ dataTransfer }); });
      await act(async () => { props(column(status)).onDrop({ dataTransfer, preventDefault() {} }); });
    },
    /** Whether a card can be picked up now. */
    async canPickUp(name: string) {
      let refused = false;
      await act(async () => { props(cards(box).find((c) => title(c) === name)).onDragStart({ dataTransfer: { setData() {} }, preventDefault() { refused = true; } }); });
      return !refused;
    },
    /** How many elements on the page have this id. */
    withId: (id: string) => all().filter((n) => n.attributes.id === id).length,
    async open(name: string) { const card = cards(box).find((c) => title(c) === name); await act(async () => { props(card.childNodes[0]).onClick({}); }); },
    async press(name: string) {
      const button = dialog()?.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === name);
      assert.ok(button, `no button "${name}" in a question: ${text()}`);
      await act(async () => { props(button).onClick({ preventDefault() {}, stopPropagation() {} }); });
    },
  };
}

const ALL = ['Fix the hose', 'Fill the water butt', 'Sow the beans'];

test("choosing another status in a card's Move list saves it and moves the card", async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  assert.deepEqual(b.shown(), b.expected({ [start]: ALL }));
  await b.choose('Move Fix the hose', 'In progress');
  await b.until('the card in In progress', () => b.in('In progress', 'Fix the hose'));
  assert.equal(b.status(b.hose), 'In progress');
  assert.deepEqual(b.shown(), b.expected({ [start]: ['Fill the water butt', 'Sow the beans'], 'In progress': ['Fix the hose'] }));
});

test('dropping a card on another column moves it, and on its own column sends nothing', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  await b.drop('Fix the hose', start);
  assert.deepEqual(b.net.sent, []);
  await b.drop('Fix the hose', 'In progress');
  await b.until('the card in In progress', () => b.in('In progress', 'Fix the hose'));
  assert.equal(b.status(b.hose), 'In progress');
  // The one request is the real move: letting go over its own column added none.
  assert.deepEqual(b.net.sent, [`POST /api/entities/${b.hose.id}/status`]);
  assert.deepEqual(b.shown(), b.expected({ [start]: ['Fill the water butt', 'Sow the beans'], 'In progress': ['Fix the hose'] }));
});

test('choosing Completed asks first: Cancel changes nothing and Yes completes it', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  const ask = async () => {
    await b.choose('Move Fix the hose', 'Completed');
    await b.until('the question', () => !!b.dialog());
    assert.match(b.dialog().textContent, /Mark as completed\?/);
    assert.equal(b.status(b.hose), start);
  };
  await ask();
  await b.press('Cancel');
  await b.until('the question gone', () => !b.dialog());
  assert.equal(b.status(b.hose), start);
  assert.deepEqual(b.shown(), b.expected({ [start]: ALL }));

  await ask();
  await b.press('Yes, it is completed');
  await b.until('the card in Completed', () => b.in('Completed', 'Fix the hose') && !b.dialog());
  assert.equal(b.status(b.hose), 'Completed');
  assert.deepEqual(b.shown(), b.expected({ [start]: ['Fill the water butt', 'Sow the beans'], Completed: ['Fix the hose'] }));
});

test('a move that cannot reach the planner says so and changes nothing', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  b.net.offline = true;
  await b.choose('Move Fix the hose', 'In progress');
  await b.until('a message', () => b.alerts().length > 0);
  assert.deepEqual(b.alerts(), ['The status of “Fix the hose” was not changed. Check your connection and try again.']);
  assert.equal(b.status(b.hose), start);
  assert.deepEqual(b.shown(), b.expected({ [start]: ALL }));
});

test('Filter by feature shows only that feature, and All features brings the rest back', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  await b.choose('Filter by feature', b.watering.id);
  await b.until('Planting hidden', () => !b.in(start, 'Sow the beans'));
  assert.deepEqual(b.shown(), b.expected({ [start]: ['Fix the hose', 'Fill the water butt'] }));
  await b.choose('Filter by feature', b.planting.id);
  await b.until('Planting shown', () => b.in(start, 'Sow the beans'));
  assert.deepEqual(b.shown(), b.expected({ [start]: ['Sow the beans'] }));
  await b.choose('Filter by feature', '');
  await b.until('every card', () => b.in(start, 'Fix the hose'));
  assert.deepEqual(b.shown(), b.expected({ [start]: ALL }));
});

test("the board's grid never makes a column narrower than the column's own minimum, so columns cannot overlap", () => {
  const source = ts.createSourceFile('planning.tsx', readFileSync(new URL('../web/src/planning.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.ES2023, true, ts.ScriptKind.TSX);
  const find = (n: ts.Node, match: (n: ts.Node) => boolean): ts.Node | undefined => match(n) ? n : ts.forEachChild(n, (c) => find(c, match));
  const attribute = (e: ts.JsxElement, name: string) => e.openingElement.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
  const classes = (e: ts.JsxElement) => (attribute(e, 'className')!.initializer as ts.StringLiteral).text;
  const kanban = find(source, (n) => ts.isFunctionDeclaration(n) && n.name?.text === 'Kanban')!;
  const column = find(kanban, (n) => ts.isJsxElement(n) && !!attribute(n, 'onDrop')) as ts.JsxElement;
  let grid: ts.Node = column.parent;
  while (!ts.isJsxElement(grid)) grid = grid.parent;

  assert.doesNotMatch(classes(grid), /grid-cols-\d/, 'a fixed number of columns lets them shrink below their minimum');
  const track = classes(grid).match(/(?:^| )grid-cols-\[repeat\(auto-fill,minmax\(([\d.]+)rem,1fr\)\)\]/);
  assert.ok(track, `the grid wraps its columns: ${classes(grid)}`);
  // min-w-N is N quarters of a rem.
  for (const [, n] of classes(column).matchAll(/min-w-(\d+)/g)) assert.ok(Number(track[1]) >= Number(n) / 4);
});

test('a failed move is scrolled into sight, also after saying Yes to completing', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  b.net.offline = true;
  await b.choose('Move Fix the hose', 'In progress');
  await b.until('a message', () => b.alerts().length > 0);
  assert.ok(b.alertsInSight(), 'the message is scrolled into sight');

  b.net.offline = false;
  await b.choose('Move Fix the hose', 'Completed');
  await b.until('the question', () => !!b.dialog());
  b.net.offline = true;
  await b.press('Yes, it is completed');
  await b.until('a message and no question', () => b.alerts().length > 0 && !b.dialog());
  assert.ok(b.alertsInSight(), 'the message is scrolled into sight');
  assert.equal(b.status(b.hose), start);
});

test('dropping a card on Completed asks the same question: Cancel changes nothing and Yes completes it', async (t) => {
  const b = await board(t);
  const start = b.status(b.hose);
  const ask = async () => {
    await b.drop('Fix the hose', 'Completed');
    await b.until('the question', () => !!b.dialog());
    assert.match(b.dialog().textContent, /Mark as completed\?.*“Fix the hose” is really finished/);
    assert.equal(b.status(b.hose), start, 'nothing is saved before the answer');
  };
  await ask();
  assert.equal(await b.canPickUp('Fix the hose'), false, 'dragging in the question does not pick the card up');
  await b.press('Cancel');
  assert.ok(!b.dialog());
  assert.equal(await b.canPickUp('Fix the hose'), true);
  assert.deepEqual(b.shown(), b.expected({ [start]: ALL }));

  await ask();
  await b.press('Yes, it is completed');
  await b.until('the card in Completed', () => b.in('Completed', 'Fix the hose') && !b.dialog());
  assert.equal(b.status(b.hose), 'Completed');
  assert.equal(b.net.sent.length, 3);
});

test('while a move is being sent, picking or dropping the same card again sends nothing more', async (t) => {
  const b = await board(t);
  let release!: () => void;
  b.net.wait = new Promise((done) => { release = done; });
  await b.drop('Fix the hose', 'In progress');
  await b.choose('Move Fix the hose', 'Testing');
  await b.drop('Fix the hose', 'Testing');
  assert.equal(b.net.sent.length, 1);
  b.net.wait = null; release();
  await b.until('the card in In progress', () => b.in('In progress', 'Fix the hose'));
  assert.equal(b.net.sent.length, 1);
  assert.deepEqual(b.alerts(), []);
  // The card has a new picker in its new column, and a drop reaches that one.
  await b.drop('Fix the hose', 'Testing');
  await b.until('the card in Testing', () => b.in('Testing', 'Fix the hose'));
});

test('a second press of Yes while the first is being sent sends nothing more', async (t) => {
  const b = await board(t);
  await b.choose('Move Fix the hose', 'Completed');
  await b.until('the question', () => !!b.dialog());
  b.net.sent.length = 0;
  let release!: () => void;
  b.net.wait = new Promise((done) => { release = done; });
  await b.press('Yes, it is completed');
  await b.press('Yes, it is completed');
  b.net.wait = null; release();
  await b.until('the card in Completed', () => b.in('Completed', 'Fix the hose') && !b.dialog());
  assert.equal(b.net.sent.length, 1);
});

test('the message about one card goes when a move of another card starts', async (t) => {
  const b = await board(t);
  b.net.offline = true;
  await b.drop('Fix the hose', 'In progress');
  await b.until('a message', () => b.alerts().length === 1);
  b.net.offline = false;
  let release!: () => void;
  b.net.wait = new Promise((done) => { release = done; });
  await b.choose('Move Sow the beans', 'In progress');
  assert.deepEqual(b.alerts(), [], 'gone before the planner answers');
  b.net.wait = null; release();
  await b.until('the card in In progress', () => b.in('In progress', 'Sow the beans'));
});

test("with a task's form open over the board, the form's Status label has one picker to point at", async (t) => {
  const b = await board(t);
  await b.open('Fix the hose');
  await b.until('the form', () => !!b.dialog());
  assert.equal(b.withId(`status-${b.hose.id}`), 1);
});
