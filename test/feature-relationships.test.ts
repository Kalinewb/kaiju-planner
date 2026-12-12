// On a feature's page every relationship row, confirmed or possible, links the other feature and says in plain
// words which way it goes: "This feature needs [Other]" or "[Other] needs this feature".
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Fragment, act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { relationWords } from '../web/src/relationship-words.ts';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

Object.assign(FakeNode.prototype, { contains(this: FakeNode, n: unknown) { return n === this || this.all().includes(n as FakeNode); }, scrollIntoView() {}, querySelectorAll: () => [] });
const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const load = (file: string) => import(`../web/src/${file}`) as Promise<any>;
const { FeatureDetail } = await load('features.tsx');
const { ScopeContext } = await load('scope.tsx');

const record = (id: string, title: string) =>
  ({ id, project_id: 'p1', kind: 'feature', title, status: 'Idea', data: { name: title }, flags: {}, prov: {}, approved: {}, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01' });
const features = [record('f1', 'Water the plants'), record('f2', 'Buy a hose'), record('f3', 'Pick a day'), record('f4', 'Plant list'), record('f5', 'Weather note')];
const link = (id: string, from_id: string, to_id: string, type: string, confirmed: boolean) => ({ id, project_id: 'p1', from_id, to_id, type, confirmed, created_at: '2026-01-01' });
const links = [
  link('l1', 'f1', 'f2', 'depends_on', true), // this feature needs Buy a hose
  link('l2', 'f3', 'f1', 'depends_on', true), // Pick a day needs this feature
  link('l3', 'f1', 'f4', 'depends_on', false), // possible, outgoing
  link('l4', 'f5', 'f1', 'related', false), // possible, incoming
  link('l5', 'f1', 'f5', 'phase_feature', true), // not a relationship between features: never listed
];

const wait = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

async function open(t: TestContext, readFirst: boolean) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (url.includes('experimental')) return reply({ read_first: readFirst });
    if (url.includes('/links')) return reply(links);
    if (url.includes('kind=feature')) return reply(features);
    if (/\/entities\/f1(\?.*)?$/.test(url)) return reply({ entity: features[0], revisions: [] });
    return reply([]);
  }) as typeof fetch;
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
  const top = createElement(ScopeContext.Provider, { value: scope }, createElement(Fragment, null, createElement(Outlet, { context: { project: { id: 'p1' } } })));
  const router = createMemoryRouter([{ path: '/', element: top, children: [{ path: '/p/p1/features/:fid', element: createElement(FeatureDetail) }] }], { initialEntries: ['/p/p1/features/f1'] });
  const box: any = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); router.dispose(); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  await wait();
  const card = box.all().find((n: any) => n.nodeName === 'ARTICLE' || n.nodeName === 'SECTION' || n.nodeName === 'DIV' ? n.all().some((c: any) => c.nodeName === 'H2' && c.textContent === 'Relationships') && !n.all().some((c: any) => c.nodeName === 'ARTICLE' && c !== n) && n.textContent.startsWith('Relationships') : false);
  assert.ok(card, 'the Relationships card is not on the page');
  const rows = card.all().filter((n: any) => n.nodeName === 'LI').map((n: any) => n);
  const row = (name: string) => rows.find((r: any) => r.all().some((a: any) => a.nodeName === 'A' && a.textContent === name));
  return { card, rows, row };
}
const words = (row: any) => row.textContent.replace(/\s+/g, ' ').trim();

test('the words say which way each kind of relationship goes', () => {
  assert.deepEqual(relationWords('depends_on', 'out'), { before: 'This feature needs', after: '' });
  assert.deepEqual(relationWords('depends_on', 'in'), { before: '', after: 'needs this feature' });
  assert.deepEqual(relationWords('related', 'out'), { before: 'This feature is related to', after: '' });
  assert.deepEqual(relationWords('related', 'in'), { before: '', after: 'is related to this feature' });
});

test('confirmed, outgoing: "This feature needs" and a link to the other feature', async (t) => {
  const { row } = await open(t, false);
  const r = row('Buy a hose');
  assert.ok(r, 'no row for Buy a hose');
  assert.equal(words(r), 'This feature needs Buy a hose');
  assert.equal(r.all().find((a: any) => a.nodeName === 'A').attributes.href, '/p/p1/features/f2');
});

test('confirmed, incoming: the other feature is a link, and the row says it needs this one', async (t) => {
  const { row } = await open(t, false);
  const r = row('Pick a day');
  assert.ok(r, 'no row for Pick a day');
  assert.equal(words(r), 'Pick a day needs this feature');
  assert.equal(r.all().find((a: any) => a.nodeName === 'A').attributes.href, '/p/p1/features/f3');
});

test('possible, outgoing: the same words and a link', async (t) => {
  const { row } = await open(t, false);
  const r = row('Plant list');
  assert.ok(r, 'no row for Plant list');
  assert.equal(words(r), 'This feature needs Plant list');
  assert.equal(r.all().find((a: any) => a.nodeName === 'A').attributes.href, '/p/p1/features/f4');
});

test('possible, incoming: the same words and a link', async (t) => {
  const { row } = await open(t, false);
  const r = row('Weather note');
  assert.ok(r, 'no row for Weather note');
  assert.equal(words(r), 'Weather note is related to this feature');
  assert.equal(r.all().find((a: any) => a.nodeName === 'A').attributes.href, '/p/p1/features/f5');
});

test('each row has exactly one link, and the "planned in" link is not listed', async (t) => {
  const { card, rows } = await open(t, false);
  assert.equal(rows.length, 4);
  for (const r of rows) assert.equal(r.all().filter((n: any) => n.nodeName === 'A').length, 1);
});

test('the read page links and words the confirmed ones the same way', async (t) => {
  const { row, rows } = await open(t, true);
  assert.equal(words(row('Buy a hose')), 'This feature needs Buy a hose');
  assert.equal(words(row('Pick a day')), 'Pick a day needs this feature');
  assert.equal(rows.length, 2, 'only the two confirmed rows; possible ones stay off the read page');
  assert.equal(row('Plant list'), undefined);
});
