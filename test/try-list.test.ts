// "Try it" (experimental): the pure rule behind the cards. What is ready to try and in what order, what waits for a fix
// first, how the order is kept while lists are read again, what Claude Code said, and the name of an issue made from typed words.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { ISSUE_NAME_MAX, builtLine, claudeSaid, closingSentence, issueName, keepOrder, readyToTry, tryList } from '../shared/try-list.ts';
import type { TryRecord } from '../shared/try-list.ts';

let n = 0;
const rec = (kind: string, status: string, data: Record<string, string> = {}, updated_at = `2026-12-0${(n % 9) + 1}T10:00:00.000Z`): TryRecord =>
  ({ id: `${kind}${++n}`, kind, status, data, updated_at });
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test('try list: fixes come first, worst severity first, then the oldest change first; features follow, oldest first', () => {
  const low = rec('issue', 'Fixed (needs retest)', { severity: 'Low' }, '2026-12-01T00:00:00.000Z');
  const blockerNew = rec('issue', 'Fixed (needs retest)', { severity: 'Blocker' }, '2026-12-05T00:00:00.000Z');
  const blockerOld = rec('issue', 'Fixed (needs retest)', { severity: 'Blocker' }, '2026-12-02T00:00:00.000Z');
  const unset = rec('issue', 'Fixed (needs retest)', {}, '2026-11-01T00:00:00.000Z');
  const high = rec('issue', 'Fixed (needs retest)', { severity: 'High' }, '2026-12-09T00:00:00.000Z');
  const featNew = rec('feature', 'Testing', {}, '2026-12-08T00:00:00.000Z');
  const featOld = rec('feature', 'Testing', {}, '2026-11-20T00:00:00.000Z');
  const { ready, waiting } = tryList({ issues: [low, blockerNew, unset, high, blockerOld], features: [featNew, featOld] });
  assert.deepEqual(ids(ready), ids([blockerOld, blockerNew, high, low, unset, featOld, featNew]));
  assert.deepEqual(waiting, []);
});

test('try list: only fixes waiting for a retest and features in Testing are offered', () => {
  const issues = ['Open', 'Confirmed', 'In progress', 'Verified', "Won't fix", 'Duplicate'].map((s) => rec('issue', s));
  const features = ['Idea', 'Proposed', 'Approved', 'Planned', 'In development', 'Completed', 'Rejected', 'On hold'].map((s) => rec('feature', s));
  assert.deepEqual(tryList({ issues, features }), { ready: [], waiting: [] });
});

test('try list: a feature with an open issue, or one waiting for a retest, waits for a fix first, with its count', () => {
  const held = rec('feature', 'Testing');
  const free = rec('feature', 'Testing');
  const open = rec('issue', 'Open', { feature_id: held.id });
  const retest = rec('issue', 'Fixed (needs retest)', { feature_id: held.id });
  const { ready, waiting } = tryList({ issues: [open, retest], features: [held, free] });
  assert.deepEqual(ids(ready), [retest.id, free.id]);
  assert.deepEqual(waiting.map((w) => [w.feature.id, w.issues]), [[held.id, 2]]);
  // Ready again once all its issues are Verified, Won't fix or Duplicate.
  for (const [i, s] of [[open, 'Verified'], [retest, "Won't fix"]] as const) i.status = s;
  const dup = rec('issue', 'Duplicate', { feature_id: held.id });
  const after = tryList({ issues: [open, retest, dup], features: [held, free] });
  assert.ok(ids(after.ready).includes(held.id));
  assert.deepEqual(after.waiting, []);
});

test('keepOrder: the order stays when lists are read again; gone items drop out and new ones join at the end', () => {
  const [a, b, c, d] = [rec('issue', 'x'), rec('issue', 'x'), rec('issue', 'x'), rec('issue', 'x')];
  // The list itself now sorts c first (say its severity changed), but the person started with a, b, c.
  assert.deepEqual(ids(keepOrder([a.id, b.id, c.id], [c, a, b])), [a.id, b.id, c.id]);
  assert.deepEqual(ids(keepOrder([a.id, b.id, c.id], [c, d, a])), [a.id, c.id, d.id]);
  assert.deepEqual(ids(keepOrder([], [b, a])), [b.id, a.id]);
});

test('claudeSaid: the newest comment by Claude Code, without the sentence a real status change writes', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const issue = store.create({ kind: 'issue', project_id: pid, data: { name: 'Save does nothing' } });
  assert.equal(claudeSaid(store.comments(issue.id)), null, 'nothing said yet');
  store.addComment(issue.id, 'It happens on my phone too.', 'You');
  assert.equal(claudeSaid(store.comments(issue.id)), null, 'the owner\'s comments are not what Claude Code said');
  store.addComment(issue.id, 'Looking at it.', 'Claude Code');
  store.setStatus(issue.id, 'Fixed (needs retest)', false, 'Claude Code', 'The Save button now saves.\nOpen Settings, change the name and press Save.');
  store.addComment(issue.id, 'Thanks!', 'You');
  const said = claudeSaid(store.comments(issue.id));
  assert.equal(said, 'The Save button now saves.\nOpen Settings, change the name and press Save.');
  assert.doesNotMatch(said!, /Status|→|Reason/);
  // A plain comment that is newer wins and is kept whole.
  assert.equal(claudeSaid([{ author: 'Claude Code', body: 'Old', at: '2026-12-01' }, { author: 'Claude Code', body: 'Status set by hand → x', at: '2026-12-02' }]), 'Status set by hand → x');
});

test('issueName: the first line, at most 80 characters, cut at a word', () => {
  assert.equal(issueName('  The button is grey  \nand nothing happens'), 'The button is grey');
  assert.equal(issueName('\n\n  Second line only'), 'Second line only');
  assert.equal(issueName(''), '');
  const long = 'When I press Save on the Settings page the name I typed goes away and the old one comes back again after a moment';
  const name = issueName(long);
  assert.ok(name.length <= ISSUE_NAME_MAX, `${name.length} characters`);
  assert.ok(name.endsWith('…'));
  const words = name.slice(0, -1);
  assert.ok(long.startsWith(words) && long[words.length] === ' ', `cut at a word: "${name}"`);
  assert.equal(issueName('x'.repeat(80)), 'x'.repeat(80), 'exactly 80 is kept whole');
});

test('issueName: one very long word is cut, and never in the middle of an emoji', () => {
  const word = issueName('a'.repeat(200));
  assert.equal(word, `${'a'.repeat(79)}…`);
  // A family emoji is 11 UTF-16 units made of several parts; a cut may only fall between whole emoji.
  const family = '👨‍👩‍👧‍👦';
  const name = issueName(family.repeat(20));
  assert.ok(name.length <= ISSUE_NAME_MAX);
  const body = name.slice(0, -1);
  assert.equal(body.length % family.length, 0, 'whole emoji only');
  assert.equal(body, family.repeat(body.length / family.length));
  const mixed = issueName(`It crashes ${'😀'.repeat(60)}`);
  assert.ok(mixed.length <= ISSUE_NAME_MAX);
  assert.ok(!/[\uD800-\uDBFF]…$/.test(mixed), 'no half of an emoji before the …');
});

test('closing sentence: counts for one and for several', () => {
  assert.equal(closingSentence(0, 0), 'You did not try anything this time.');
  assert.equal(closingSentence(1, 0), 'You tried 1 thing. It works.');
  assert.equal(closingSentence(0, 1), 'You tried 1 thing. It went back to be fixed.');
  assert.equal(closingSentence(3, 1), 'You tried 4 things. 3 work, 1 went back to be fixed.');
  assert.equal(closingSentence(1, 2), 'You tried 3 things. 1 works, 2 went back to be fixed.');
  assert.equal(closingSentence(2, 0), 'You tried 2 things. 2 work.');
  assert.equal(closingSentence(0, 2), 'You tried 2 things. 2 went back to be fixed.');
});

test('starting points: the words for one and for several', () => {
  assert.equal(readyToTry(1), '1 thing is ready to try');
  assert.equal(readyToTry(5), '5 things are ready to try');
  assert.equal(builtLine(0, 0), 'No built features can be tried yet.');
  assert.equal(builtLine(1, 0), '1 built feature can be tried.');
  assert.equal(builtLine(2, 1), '2 built features can be tried. 1 more waits for a fix first.');
  assert.equal(builtLine(0, 3), 'No built features can be tried yet: 3 wait for a fix first.');
});
