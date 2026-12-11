// The brief as a page: parseBrief reads what buildBrief writes and drops nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';
import { parseBrief } from '../web/src/brief-page.ts';
import type { Block, Item, Span } from '../web/src/brief-page.ts';

const plain = (spans: Span[]) => spans.map((s) => s.text).join('');
const flatten = (items: Item[]): Item[] => items.flatMap((i) => [i, ...flatten(i.children)]);
const allSpans = (blocks: Block[]): Span[][] => blocks.flatMap((b) =>
  b.type === 'list' ? flatten(b.items).map((i) => i.spans) : b.type === 'divider' ? [] : [b.spans]);
const items = (blocks: Block[]) => blocks.flatMap((b) => (b.type === 'list' ? flatten(b.items) : []));
const words = (s: string) => s.match(/[\p{L}\p{N}]+/gu) ?? [];
const written = (markdown: string) =>
  words(markdown.split('\n').map((l) => l.replace(/^\s*(#{1,3} |> |- \[[ x]\] |- |\d+\. )/, '')).join('\n'));
const shown = (blocks: Block[]) => words(allSpans(blocks).map(plain).join('\n'));

function brief(approve: boolean) {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App', description: 'Keeps plans', objectives: 'Be simple\nBe safe' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Mailer', type: 'Plugin', purpose: 'Sends mail' } });
  const f = store.create({ kind: 'feature', project_id: pid, data: {
    name: 'Alerts', part_id: part.id, description: 'Tell people', expected_result: 'A mail arrives', requirements: 'Send a mail\nOnly once',
    acceptance: 'One mail per event', testing_plan: 'Try it', docs_notes: 'Say how',
  } });
  const task = (data: Record<string, string>) => store.create({ kind: 'task', project_id: pid, data: { feature_id: f.id, ...data } });
  const done = task({ name: 'Wire it up', description: 'Send the mail', technical_notes: 'Use the queue\nRetry twice' });
  task({ name: 'Try it' });
  store.setStatus(done.id, 'Completed', true);
  if (approve) { store.approve(pid); store.approve(part.id); store.approve(f.id); }
  const all = store.list({ project_id: pid });
  return buildBrief({
    project: store.get(pid), target: store.get(f.id), parts: all.filter((e) => e.kind === 'part'),
    features: all.filter((e) => e.kind === 'feature'), tasks: all.filter((e) => e.kind === 'task'),
    decisions: [], links: store.links(pid),
  });
}

for (const approve of [true, false]) {
  test(`brief page: every word of ${approve ? 'an approved, complete' : 'an unapproved'} brief is shown, in order`, () => {
    const { markdown, complete, questions } = brief(approve);
    assert.equal(complete, approve, questions.join('; '));
    const blocks = parseBrief(markdown);
    assert.deepEqual(shown(blocks), written(markdown));

    const at = blocks.findIndex((b) => b.type === 'heading' && plain(b.spans).startsWith('14.'));
    const after = blocks[at + 1];
    if (approve) assert.equal(after.type, 'paragraph');
    else {
      assert.ok(after.type === 'list' && after.ordered && after.start === 1);
      assert.deepEqual(after.items.map((i) => plain(i.spans)), questions);
    }
    const boxes = items(blocks).filter((i) => i.done !== undefined);
    assert.deepEqual(boxes.map((i) => [plain(i.spans).split(':')[0], i.done]), [['Wire it up', true], ['Try it', false]]);
    for (const spans of allSpans(blocks)) assert.doesNotMatch(plain(spans), /^>/);
    assert.ok(blocks.some((b) => b.type === 'divider'));
  });
}

test('brief page: the opening notes are note blocks and NOT COMPLETE is bold', () => {
  const blocks = parseBrief(brief(false).markdown);
  const notes = blocks.flatMap((b) => (b.type === 'note' ? [b] : []));
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0].spans[0], { text: 'Status: NOT COMPLETE.', bold: true });
  assert.deepEqual(parseBrief('> one\n> two'), [{ type: 'note', spans: [{ text: 'one\ntwo' }] }]);
});

test('brief page: bold and italic count only at word boundaries', () => {
  const spans = (s: string) => allSpans(parseBrief(s))[0];
  for (const s of ['set expected_result and my_file_name.ts', 'a**b', 'an unmatched ** stays', '**not closed', 'def __init__(self)', '2 ** 8 and 2 ** 9'])
    assert.deepEqual(spans(s), [{ text: s }]);
  assert.deepEqual(spans('_Not provided._'), [{ text: 'Not provided.', italic: true }]);
  assert.deepEqual(spans('**Title**: desc'), [{ text: 'Title', bold: true }, { text: ': desc' }]);
  assert.deepEqual(spans('see (_this_), then'), [{ text: 'see (' }, { text: 'this', italic: true }, { text: '), then' }]);
});

test('brief page: technical notes with several lines stay inside their item', () => {
  const blocks = parseBrief(brief(true).markdown);
  const task = items(blocks).find((i) => i.done === true)!;
  assert.equal(task.children.length, 1);
  assert.equal(plain(task.children[0].spans), 'Technical notes (from the owner): Use the queue\nRetry twice');
  // A gap or a dash inside the notes does not end the item either.
  assert.deepEqual(parseBrief('- a\n  - n: one\n    \n    - two\n- b'), [{ type: 'list', ordered: false, items: [
    { spans: [{ text: 'a' }], children: [{ spans: [{ text: 'n: one\n\n- two' }], children: [] }] },
    { spans: [{ text: 'b' }], children: [] },
  ] }]);
});

test('brief page: bold around italic keeps every word', () => {
  assert.deepEqual(allSpans(parseBrief('- [ ] **Fix _bad_ thing**: now'))[0], [
    { text: 'Fix ', bold: true }, { text: 'bad', bold: true, italic: true }, { text: ' thing', bold: true }, { text: ': now' },
  ]);
});

test('brief page: tables, code fences, links and HTML stay as typed', () => {
  const typed = '| a | **b** |\n|---|---|\n```\n# not a heading\n\n- **not** a list\n```\n[x](javascript:alert(1)) <img src=x onerror=alert(1)>';
  const blocks = parseBrief(typed);
  assert.ok(blocks.every((b) => b.type === 'paragraph'));
  assert.equal(allSpans(blocks).map(plain).join('\n'), typed);
  assert.ok(allSpans(blocks).flat().every((s) => !s.bold && !s.italic));
  assert.deepEqual(parseBrief('```\n## Kept'), [
    { type: 'paragraph', spans: [{ text: '```' }] },
    { type: 'heading', level: 2, spans: [{ text: 'Kept' }] },
  ]);
});

test('brief page: the parser never writes HTML', () => {
  assert.doesNotMatch(readFileSync(new URL('../web/src/brief-page.ts', import.meta.url), 'utf8'), /dangerouslySetInnerHTML|innerHTML/);
});
