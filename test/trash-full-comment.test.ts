// A removed comment is listed in the Trash with a short title, and its whole text can be read before restoring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';

function setup() {
  const db = openDb(':memory:'); const store = new Store(db);
  const project = store.create({ kind: 'project', project_id: null, data: { name: 'P' } } as any) as any;
  const body = (i: number) => db.prepare('SELECT body FROM comments WHERE id = ?').get(i as any);
  return { db, store, pid: project.id as string, body };
}

test('a removed 300-character comment keeps a short title and its full text', () => {
  const { store, pid } = setup();
  const text = Array.from({ length: 40 }, (_, i) => `word${i}xyz`).join(' ').slice(0, 299) + 'z';
  assert.equal(text.length, 300);
  const c = store.addComment(pid, text, 'You');
  const trashId = store.removeComment(c.id);
  const row = store.trash().find((r) => r.id === trashId) as any;
  assert.ok(row.title.includes('…'));
  assert.ok(/…" by you/.test(row.title), row.title);
  assert.ok(row.title.length < 150);
  assert.equal(row.full_text, text);
  assert.equal(store.trash(pid).find((r) => r.id === trashId)?.full_text, text);
});

test('a short comment has nothing extra to show', () => {
  const { store, pid } = setup();
  const trashId = store.removeComment(store.addComment(pid, 'Looks good', 'You').id);
  const row = store.trash().find((r) => r.id === trashId) as any;
  assert.ok(row.title.includes('"Looks good"'));
  assert.ok(!row.title.includes('…'));
  assert.ok(row.title.includes(`"${row.full_text}"`), 'the title already shows all of it');
});

test('other Trash rows get no full_text, and no payload leaks out', () => {
  const { store, pid } = setup();
  const f = store.create({ kind: 'feature', project_id: pid, data: { name: 'F' } } as any) as any;
  store.remove(f.id, false, 'You', 'test');
  const row = store.trash()[0] as any;
  assert.equal(row.full_text, undefined);
  assert.equal(row.payload, undefined);
  assert.equal(row.comment_payload, undefined);
});

test('restoring a removed long comment brings it back unchanged', () => {
  const { db, store, pid } = setup();
  const text = `${'long text '.repeat(40)}end`;
  const c = store.addComment(pid, text, 'Claude Code');
  const before = db.prepare('SELECT * FROM comments WHERE id = ?').get(c.id);
  store.restore(store.removeComment(c.id));
  assert.deepEqual(db.prepare('SELECT * FROM comments WHERE id = ?').get(c.id), before);
  assert.equal(store.trash().length, 0);
});

test('the Trash page shows the whole comment behind a button with aria-expanded', () => {
  const file = join(import.meta.dirname, '..', 'web', 'src', 'pages-misc.tsx');
  const sf = ts.createSourceFile('pages-misc.tsx', readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: ts.JsxOpeningElement[] = [];
  const walk = (n: ts.Node) => { if (ts.isJsxOpeningElement(n) && n.tagName.getText() === 'button') found.push(n); ts.forEachChild(n, walk); };
  walk(sf);
  const toggle = found.find((b) => b.attributes.properties.some((a) => ts.isJsxAttribute(a) && a.name.getText() === 'aria-expanded'));
  assert.ok(toggle, 'a button with aria-expanded');
  const el = toggle.parent as ts.JsxElement;
  assert.match(el.getText(), /Show the whole comment/);
  assert.match(toggle.getText(), /min-h-11/);
  // The full text is only drawn inside the open state, in a wrapping element.
  const fn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'FullComment')!;
  assert.ok(fn, 'FullComment component');
  assert.match(fn.getText(), /open && <p[^>]*overflow-wrap:anywhere[^>]*>\{text\}<\/p>/);
  assert.match(fn.getText(), /whitespace-pre-wrap/);
  // The page passes it the row's full_text.
  assert.match(sf.getText(), /<FullComment text=\{t\.full_text\} \/>/);
});
