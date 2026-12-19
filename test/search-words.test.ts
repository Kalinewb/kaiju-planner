import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesSearch } from '../shared/search.ts';

const rec = (kind: string, title: string, data: Record<string, string> = {}) => ({ kind, title, data });

test('Search finds a record when the words are typed in another order', () => {
  const part = rec('part', 'Receipt printer');
  assert.equal(matchesSearch(part, 'printer receipt'), true);
  assert.equal(matchesSearch(part, 'receipt printer'), true);
  assert.equal(matchesSearch(part, 'PRINTER   Receipt'), true);
});

test('Search finds a record when a word is left out', () => {
  const issue = rec('issue', 'Receipt printer cuts off the total');
  assert.equal(matchesSearch(issue, 'receipt total'), true);
  assert.equal(matchesSearch(issue, 'total cuts'), true);
});

test('Search needs every word, and a word that is not there finds nothing', () => {
  const issue = rec('issue', 'Receipt printer cuts off the total');
  assert.equal(matchesSearch(issue, 'receipt scanner'), false);
  assert.equal(matchesSearch(issue, 'receipt total scanner'), false);
});

test('Search lets the words be in different places of one record', () => {
  const feature = rec('feature', 'Login', { description: 'Lets people sign in with a passphrase' });
  assert.equal(matchesSearch(feature, 'passphrase login'), true);
  assert.equal(matchesSearch(feature, 'login sign'), true);
  const qa = rec('qa', 'Checks', { items: JSON.stringify([{ id: 'abcd1234', text: 'Reset the code', state: 'fail', note: 'Mail came late' }]) });
  assert.equal(matchesSearch(qa, 'late checks reset'), true);
  assert.equal(matchesSearch(qa, 'late fail'), false);
});

test('Search ignores extra white space, tabs and new lines between words, and an empty query matches everything', () => {
  const part = rec('part', 'Receipt printer');
  assert.equal(matchesSearch(part, '  printer \t\n receipt  '), true);
  assert.equal(matchesSearch(part, '   '), true);
  assert.equal(matchesSearch(part, ''), true);
});

test('Search still reads every character of a word literally', () => {
  const part = rec('part', '100% done, snake_case name');
  assert.equal(matchesSearch(part, 'done 100%'), true);
  assert.equal(matchesSearch(part, 'name snake_case'), true);
  assert.equal(matchesSearch(part, 'snakeXcase'), false);
  assert.equal(matchesSearch(part, '% _'), true);
  assert.equal(matchesSearch(part, '.* name'), false);
  assert.equal(matchesSearch(rec('part', 'Ärger melden'), 'MELDEN ärger'), true);
});

test('Search with several words still never reads ids, keys or check states', () => {
  const feature = rec('feature', 'Login', { description: 'Sign in', part_id: 'part-abc12345' });
  assert.equal(matchesSearch(feature, 'login description'), false);
  assert.equal(matchesSearch(feature, 'login part_id'), false);
  assert.equal(matchesSearch(feature, 'sign abc12345'), false);
  const qa = rec('qa', 'Checks', { items: JSON.stringify([{ id: 'abcd1234', text: 'Log out', state: 'pass', note: '' }]) });
  assert.equal(matchesSearch(qa, 'log pass'), false);
  assert.equal(matchesSearch(qa, 'checks abcd1234'), false);
});

test('Search finds words spread over a screen page, and never its element types or ids', () => {
  const elements = JSON.stringify([
    { id: 'el-xyz1', type: 'header', props: { title: 'Welcome back', icon: 'house', style: 'title' } },
    { id: 'el-xyz2', type: 'button', props: { label: 'Continue', kind: 'primary', opens: 'Settings page' } },
  ]);
  const page = rec('page', 'Home screen', { elements });
  assert.equal(matchesSearch(page, 'continue welcome'), true);
  assert.equal(matchesSearch(page, 'back home'), true);
  assert.equal(matchesSearch(page, 'continue primary'), false);
  assert.equal(matchesSearch(page, 'welcome el-xyz1'), false);
});

// The words in the Search box: what it says it finds, and which keys the hint names.
import { searchNote, searchPlaceholder } from '../web/src/search-note.ts';
import { selectPlatform } from '../web/src/select-hint.ts';

const idle = { query: '', busy: false, failed: false, count: 0 };

test('Search box says it finds issues and projects, on a computer and on a phone', () => {
  for (const touch of [false, true]) {
    const words = searchPlaceholder(touch);
    assert.match(words, /issues/);
    assert.match(words, /projects/);
  }
  assert.ok(searchPlaceholder(true).length < searchPlaceholder(false).length);
});

test('Search hint keeps the arrow keys and Enter for a keyboard', () => {
  const hint = 'Type at least two letters. Arrow keys to choose, Enter to open.';
  assert.equal(searchNote(idle), hint);
  assert.equal(searchNote({ ...idle, touch: false }), hint);
  assert.equal(searchNote({ ...idle, query: 'a' }), hint);
});

test('Search hint on a touch screen says to tap and names no keys', () => {
  for (const query of ['', 'a', '  ']) {
    const hint = searchNote({ ...idle, query, touch: true });
    assert.match(hint ?? '', /tap a result/i);
    assert.doesNotMatch(hint ?? '', /arrow|enter|key/i);
  }
  assert.equal(selectPlatform({ coarse: true, userAgent: 'Mozilla/5.0 (Linux; Android 14)' }), 'touch');
});

test('Search notes other than the hint are the same on touch and keyboard', () => {
  for (const touch of [false, true]) {
    assert.equal(searchNote({ query: 'ab', busy: true, failed: false, count: 0, touch }), 'Searching…');
    assert.match(searchNote({ query: 'ab', busy: false, failed: true, count: 0, touch }) ?? '', /not working/);
    assert.equal(searchNote({ query: 'ab', busy: false, failed: false, count: 0, touch }), 'Nothing found.');
    assert.equal(searchNote({ query: 'ab', busy: false, failed: false, count: 3, touch }), null);
  }
});
