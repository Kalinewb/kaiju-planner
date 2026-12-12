import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import type { Entity } from '../shared/schema.ts';
import type { HistoryItem } from '../web/src/api.ts';
import { HISTORY_LIMIT, actionWords, dayHeading, filterChoices, historyEntries, historyView, summaryWords, whoWords } from '../web/src/history-view.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const list: string = '../web/src/history-list.tsx';
const { HistoryList } = await import(list);

// Local times, so the days are the same in every time zone.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 2, day, hour, minute).toISOString();
const now = new Date(2026, 2, 10, 18);
let n = 0;
const item = (more: Partial<HistoryItem> = {}): HistoryItem => ({ id: `h${++n}`, project_id: 'p1', entity_id: '', kind: 'feature', action: 'created', summary: 'Created feature "Search"', actor: 'You', via: null, at: at(10, 12), ...more });
const report = (more: Partial<HistoryItem> = {}) => item({ action: 'token', summary: 'Received an AI team report', actor: 'Claude Code', via: 'loop (admin token)', kind: null as unknown as string, ...more });
const entity = (id: string, kind: string, data: Record<string, string> = {}) => ({ id, kind, project_id: kind === 'project' ? null : 'p1', data }) as unknown as Entity;
const entries = (days: { entries: { text: string }[] }[]) => days.flatMap((d) => d.entries.map((e) => e.text));

test('history: entries come under day headings, newest first', () => {
  const days = historyView([item({ summary: 'a', at: at(10, 12) }), item({ summary: 'b', at: at(10, 0, 1) }), item({ summary: 'c', at: at(9, 23, 59) }), item({ summary: 'd', at: at(2, 8) })], { now });
  assert.deepEqual(days.map((d) => [d.heading, d.entries.map((e) => e.text)]), [['Today', ['a', 'b']], ['Yesterday', ['c']], [days[2].heading, ['d']]]);
  assert.match(days[2].heading, /2026/);
  assert.equal(dayHeading('not a date', now), 'Date not known');
  assert.equal(dayHeading(new Date(2026, 1, 28, 9).toISOString(), new Date(2026, 2, 1, 9)), 'Yesterday'); // across a month
});

/**
 * The actions the server passes to `.log(` (the 4th argument), read from the source so a new one cannot be missed.
 * No action is logged with a variable today. The one that is not a single literal is the status change in
 * server/store.ts ('completed' or 'status'): both sides of the ternary are collected. A call this cannot read
 * is returned in `unread`, which the test below requires to be empty.
 */
function loggedActions() {
  const actions = new Set<string>();
  const unread: string[] = [];
  for (const file of ['store.ts', 'app.ts', 'bulk.ts', 'chat.ts']) {
    const source = ts.createSourceFile(file, readFileSync(new URL(`../server/${file}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
    const collect = (arg: ts.Expression | undefined, call: ts.Node) => {
      if (arg && ts.isStringLiteralLike(arg)) actions.add(arg.text);
      else if (arg && ts.isConditionalExpression(arg)) { collect(arg.whenTrue, call); collect(arg.whenFalse, call); }
      else unread.push(`server/${file}:${source.getLineAndCharacterOfPosition(call.getStart()).line + 1}`);
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'log' && node.expression.expression.getText() !== 'console') collect(node.arguments[3], node);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { actions, unread };
}

test('history: every action the server records has plain sentence-case words', () => {
  const { actions, unread } = loggedActions();
  assert.deepEqual(unread, [], 'the action of these log calls cannot be read');
  for (const a of ['created', 'edited', 'approved', 'status', 'completed', 'deleted', 'restored', 'commented', 'comment removed', 'link', 'imported', 'token']) {
    assert.ok(actions.has(a), `${a} is no longer recorded`);
  }
  for (const a of actions) {
    assert.match(actionWords(a), /^[A-Z][a-z]+( [A-Za-z]+)*$/, a);
    assert.notEqual(actionWords(a), a);
    assert.notEqual(actionWords(a), 'Something else changed', a);
  }
  assert.equal(actionWords('restored'), 'Restored');
  assert.equal(actionWords('commented'), 'Commented');
  assert.equal(actionWords('comment removed'), 'Comment removed');
});

test('history: an unknown action gets a plain sentence, never its code', () => {
  for (const a of ['bulk_merge', 'constructor', '']) assert.equal(actionWords(a), 'Something else changed');
  const items = [item({ action: 'bulk_merge' }), item({ action: 'x.y' }), item()];
  const other = filterChoices(items).filter((c) => c.label === 'Something else changed');
  assert.deepEqual(other.map((c) => c.value), ['other']);
  assert.equal(historyView(items, { filter: 'other', now })[0].entries.length, 2);
  assert.ok(historyEntries(items).every((e) => !e.label.includes('bulk_merge') && !e.label.includes('x.y')));
});

test('history: the filter offers plain words and finds its kind of change', () => {
  const choices = filterChoices([item()]);
  assert.deepEqual(choices.map((c) => c.label), ['Everything', 'Created', 'Edited', 'Approved', 'Status changed', 'Completed', 'Deleted', 'Restored', 'Commented', 'Comment removed', 'Relationship changed', 'Imported']);
  assert.ok(filterChoices([report()]).some((c) => c.value === 'token' && c.label === 'Claude Code activity'));
  const items = [item({ action: 'restored', summary: 'r' }), item({ action: 'comment removed', summary: 'c' }), item({ summary: 'n' })];
  assert.deepEqual(entries(historyView(items, { filter: 'comment removed', now })), ['c']);
  assert.deepEqual(entries(historyView(items, { filter: 'restored', now })), ['r']);
});

test('history: the access token is worded plainly', () => {
  assert.equal(whoWords({ actor: 'You', via: null }), 'You');
  assert.equal(whoWords({ actor: 'Claude Code', via: 'Laptop (admin token)' }), 'Claude Code, using the access token “Laptop” (admin level)');
  assert.equal(whoWords({ actor: 'Claude Code', via: 'My (old) PC (drafts token)' }), 'Claude Code, using the access token “My (old) PC” (drafts only)');
  assert.equal(whoWords({ actor: 'Claude Code', via: ' (full token)' }), 'Claude Code, using an access token (full level)');
});

test('history: codes inside recorded sentences are worded, other text is left alone', () => {
  const link = (summary: string) => summaryWords({ action: 'link', summary });
  assert.equal(link('Linked: "Search" ↔ "Login" (depends_on)'), 'Linked: "Search" needs "Login"');
  assert.equal(link('Possible link: "A (new)" ↔ "B" (phase_feature)'), 'Possible (not confirmed): "A (new)" is planned in "B"');
  assert.equal(link('Linked: "A" ↔ "B" (some_code)'), 'Linked: "A" and "B"');
  assert.equal(link('Removed a relationship'), 'Removed a relationship');
  assert.equal(summaryWords({ action: 'token', summary: 'PUT /api/things/1' }), 'Made a change with an access token');
  assert.equal(summaryWords({ action: 'edited', summary: 'Edited feature "GET /home": Purpose' }), 'Edited feature "GET /home": Purpose');
});

test('history: search looks through the words on screen, in any order', () => {
  const items = [
    item({ summary: 'Created feature "Search recipes"' }),
    item({ action: 'approved', summary: 'You approved decision "Database"', at: at(9, 10) }),
    item({ action: 'edited', summary: 'Edited task "Login"', actor: 'Claude Code', via: 'Laptop (admin token)' }),
  ];
  const find = (query: string) => entries(historyView(items, { query, now }));
  assert.deepEqual(find('  RECIPES search '), ['Created feature "Search recipes"']);
  assert.deepEqual(find('laptop'), ['Edited task "Login"']);
  assert.deepEqual(find('yesterday'), ['You approved decision "Database"']);
  assert.deepEqual(find('approved database'), ['You approved decision "Database"']);
  assert.deepEqual(find('nothing like this'), []);
  assert.equal(find('').length, 3);
  assert.deepEqual(entries(historyView(items, { query: 'login', filter: 'created', now })), []);
});

test('history: team reports fold into one line per day and leave your changes alone', () => {
  const items = [
    report({ at: at(10, 17) }), item({ summary: 'mine today', at: at(10, 16) }), report({ at: at(10, 15) }), report({ at: at(10, 9) }),
    report({ at: at(9, 20) }), item({ action: 'token', summary: 'Changed the password', actor: 'Claude Code', at: at(9, 12) }), report({ at: at(9, 8), via: 'other (full token)' }),
    report({ at: at(8, 8) }),
  ];
  const days = historyView(items, { now });
  assert.deepEqual(days.map((d) => d.entries.map((e) => e.text)), [
    ['Received 3 AI team reports', 'mine today'], ['Received 2 AI team reports', 'Changed the password'], ['Received an AI team report'],
  ]);
  assert.equal(days[0].entries[0].at, at(10, 17));
  assert.equal(days[0].entries[0].who, 'Claude Code, using the access token “loop” (admin level)');
  assert.equal(days[1].entries[0].who, 'Claude Code, using more than one access token');
  assert.equal(entries(historyView(items, { query: 'team reports', now })).length, 3);
  assert.deepEqual(entries(historyView(items, { query: 'other', now })), ['Received an AI team report']);
  assert.equal(items.length, 8); // the loaded history is not changed
});

test('history: an entry links to its item only while the item exists', () => {
  const things = [entity('p1', 'project'), entity('c', 'part'), entity('f', 'feature'), entity('t', 'task'), entity('d', 'decision'), entity('o', 'doc'), entity('x', 'debt'), entity('i', 'issue'),
    entity('b', 'brief', { source_id: 'f' }), entity('lost', 'brief', { source_id: 'gone' }), entity('g', 'page', { part_id: 'c' })];
  const path = (entity_id: string) => historyEntries([item({ entity_id })], things)[0].path;
  assert.equal(path('p1'), '/p/p1/definition');
  assert.equal(path('c'), '/p/p1/n/c');
  assert.equal(path('f'), '/p/p1/features/f');
  assert.equal(path('t'), '/p/p1/tasks?item=t');
  assert.equal(path('d'), '/p/p1/decisions?item=d');
  assert.equal(path('o'), '/p/p1/docs?item=o');
  assert.equal(path('x'), '/p/p1/debt?item=x');
  assert.equal(path('i'), '/p/p1/issues?issue=i');
  assert.equal(path('b'), '/p/p1/features/f');
  assert.equal(path('g'), '/p/p1/n/c/design?item=g');
  for (const gone of ['gone', 'lost', '']) assert.equal(path(gone), undefined, gone);
});

test('history: the Tasks, Decisions, Documentation and Technical debt pages open the linked record', () => {
  const read = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
  assert.match(read('planning.tsx'), /useLinkedItem\(tasks\.data, /);
  assert.match(read('pages-misc.tsx'), /useLinkedItem\(items\.data, /);
  assert.match(read('pages-misc.tsx'), /<HistoryList [^>]*items=\{h\.data\}/);
});

const html = (items: HistoryItem[], entities: Entity[] = []) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(HistoryList, { items, entities })));

test('history page: a search box and a filter, day headings, plain words and links', () => {
  const page = html([item({ action: 'comment removed', summary: 'Removed a comment by You', entity_id: 'f', at: new Date().toISOString() }), report({ at: new Date().toISOString() })], [entity('f', 'feature')]);
  assert.match(page, /<input type="search" aria-label="Search the history"/);
  assert.match(page, /<select aria-label="Show which changes"/);
  assert.match(page, /<option value="comment removed">Comment removed<\/option>/);
  assert.match(page, /<h2 [^>]*>Today<\/h2>/);
  assert.match(page, /<a class="[^"]*pointer-coarse:min-h-11[^"]*" href="\/p\/p1\/features\/f"[^>]*>Removed a comment by You<\/a>/);
  assert.match(page, />Claude Code, using the access token “loop” \(admin level\)</);
  assert.ok(!page.includes('admin token'));
});

test('history page: says when there is nothing, and when only the newest changes are listed', () => {
  assert.match(html([]), /Nothing recorded yet\./);
  const many = Array.from({ length: HISTORY_LIMIT }, () => item());
  assert.match(html(many), /lists the 200 newest changes/);
  assert.ok(!html(many.slice(1)).includes('newest changes'));
});

test('history: recent activity sends enough for your changes to stay visible among team reports', async () => {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  store.create({ kind: 'project', data: { name: 'Mine' } });
  await new Promise((r) => setTimeout(r, 5)); // so the reports are newer
  for (let i = 0; i < 80; i++) store.log(null, null, null, 'token', 'Received an AI team report', 'Claude Code');
  const res = await app.request('/api/history', { headers: { ...headers, cookie: login.headers.get('set-cookie')!.split(';')[0] } });
  const shown = historyEntries(await res.json() as HistoryItem[]).slice(0, 10).map((e) => e.text);
  assert.ok(shown.includes('Created project "Mine"'), String(shown));
  assert.ok(shown.some((t) => /^Received \d+ AI team reports$/.test(t)));
  // At midnight the reports may fall on two days.
  assert.ok(shown.length <= 3);
});
