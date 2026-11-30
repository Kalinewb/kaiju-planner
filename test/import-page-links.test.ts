import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

type Els = { type: string; props: Record<string, string> }[];

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'C' } }).id;
  const page = (name: string, elements = '[]') => store.create({ kind: 'page', project_id: pid, data: { name, part_id: part, elements } }).id;
  return { store, pid, page };
}
/** Export, import, and hand back the imported pages by name. */
function roundTrip(store: Store, file: any, by?: { actor: string; via: string }) {
  const [copy] = store.import(file, by).projects;
  const pages = store.list({ project_id: copy, kind: 'page' });
  const get = (name: string) => pages.find((p) => p.title === name)!;
  return { get, els: (name: string): Els => JSON.parse(get(name).data.elements) };
}
const el = (type: string, props: Record<string, string>) => ({ id: type, type, props });

test('a button and a clickable row open the imported page, not the old one', () => {
  const { store, pid, page } = setup();
  const target = page('Second');
  page('First', JSON.stringify([el('button', { label: 'Go', opens: target }), el('row', { label: 'More', clickable: 'true', opens: target })]));

  const copy = roundTrip(store, store.export(pid));
  const fresh = copy.get('Second').id;
  assert.notEqual(fresh, target);
  assert.deepEqual(copy.els('First').map((e) => e.props.opens), [fresh, fresh]);
  assert.equal(copy.els('First')[0].props.label, 'Go');
});

test('a button row has its ids rewritten and keeps page names, empty places and unknown values', () => {
  const { store, pid, page } = setup();
  const a = page('A'); const b = page('B');
  page('First', JSON.stringify([el('buttons', { opens: `,${a}, Settings, ${b},gone-page,` }), el('button', { opens: 'Settings' }), el('button', { opens: '' })]));

  const copy = roundTrip(store, store.export(pid));
  assert.deepEqual(copy.els('First').map((e) => e.props.opens), [`,${copy.get('A').id}, Settings, ${copy.get('B').id},gone-page,`, 'Settings', '']);
});

test('the approved copy of a page gets the new ids too', () => {
  const { store, pid, page } = setup();
  const target = page('Second'); const other = page('Third');
  page('First', JSON.stringify([el('button', { opens: other })]));
  // The app does not approve pages itself, but an export file can carry an approved copy.
  const file = store.export(pid);
  (file.entities.find((x) => x.title === 'First') as any).approved = { name: 'First', elements: JSON.stringify([el('button', { opens: target })]) };

  const copy = roundTrip(store, file);
  const approved: Els = JSON.parse(copy.get('First').approved!.elements);
  assert.equal(approved[0].props.opens, copy.get('Second').id);
  assert.equal(copy.els('First')[0].props.opens, copy.get('Third').id);
});

test('an import made with an access token keeps the links as well', () => {
  const { store, pid, page } = setup();
  const target = page('Second');
  page('First', JSON.stringify([el('button', { opens: target })]));
  const copy = roundTrip(store, store.export(pid), { actor: 'Token', via: 'test' });
  assert.equal(copy.els('First')[0].props.opens, copy.get('Second').id);
});

test('elements that are empty or cannot be read are imported exactly as stored', () => {
  const { store, pid, page } = setup();
  const target = page('Second');
  const texts = ['', 'not json {', `{"opens":"${target}"}`, 'null', '[null, 1, {"props":null}, {"props":{"opens":5}}]', '[ { "type": "button", "props": { "opens": "Settings" } } ]'];
  texts.forEach((_, i) => page(`Bad ${i}`));
  const file = store.export(pid);
  texts.forEach((text, i) => {
    const e = file.entities.find((x) => x.title === `Bad ${i}`)!;
    e.data = { ...e.data, elements: text };
    (e as any).approved = { ...e.data };
  });

  const copy = roundTrip(store, file);
  texts.forEach((text, i) => {
    assert.equal(copy.get(`Bad ${i}`).data.elements, text);
    assert.equal(copy.get(`Bad ${i}`).approved!.elements, text);
  });
});
