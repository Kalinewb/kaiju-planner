// A link to a page that is gone (deleted, or left behind when a page was copied to another component) must not
// print its internal id in the design spec. A page name typed by hand stays as typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildDesignSpec, newEl } from '../shared/uikit.ts';
import type { El } from '../shared/uikit.ts';

const withProps = (type: string, props: Record<string, string>): El => { const el = newEl(type); el.props = { ...el.props, ...props }; return el; };
const spec = (elements: El[], others: { id?: string; name: string }[] = []) =>
  buildDesignSpec('X', [{ id: randomUUID(), name: 'Main', elements }, ...others.map((o) => ({ ...o, elements: [] }))]).markdown;

test('a button linked to a deleted page says the page no longer exists and prints no id', () => {
  const gone = randomUUID();
  const md = spec([withProps('button', { label: 'More', opens: gone })]);
  assert.match(md, /the linked page no longer exists/);
  assert.ok(!md.includes(gone), md);
});

test('a link to a page left behind in another component says the page no longer exists', () => {
  const elsewhere = randomUUID();
  const here = randomUUID();
  const md = spec([withProps('row', { label: 'Options', opens: elsewhere }), withProps('buttons', { labels: 'Cancel, Save', opens: `, ${elsewhere}` })], [{ id: here, name: 'Settings' }]);
  assert.equal(md.match(/the linked page no longer exists/g)?.length, 2);
  assert.ok(!md.includes(elsewhere), md);
});

test('a page name typed by hand is kept, and a link to a page that exists still shows its name', () => {
  const settings = randomUUID();
  const md = spec(
    [withProps('button', { label: 'Go', opens: 'Help screen' }), withProps('row', { label: 'Options', opens: settings })],
    [{ id: settings, name: 'Settings' }],
  );
  assert.match(md, /opens page "Help screen"/);
  assert.match(md, /opens page "Settings"/);
  assert.doesNotMatch(md, /no longer exists/);
});
