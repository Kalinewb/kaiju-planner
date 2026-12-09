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
