import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_STATUSES, KINDS } from '../shared/schema.ts';
import { featureMode, readSections, statusLine, STATUS_WORDS } from '../shared/readView.ts';

const feature = (data: Record<string, string>) => ({ data });
const titles = (v: ReturnType<typeof readSections>) => v.sections.map((s) => s.title);

test('readSections: a full feature gives the six sections in order', () => {
  const v = readSections('feature', feature({
    name: 'N', original_input: 'I want it', description: 'Does a thing', problem: 'Because', users: 'Owners',
    behavior: 'Press a button', expected_result: 'It works', acceptance: '- First\n2. Second\n\nThird',
  }));
  assert.deepEqual(titles(v), ['Your words', 'What it does', 'Why', 'Who it is for', 'How it should work', "How you'll know it works"]);
  assert.equal(v.sections[4].text, 'Press a button\n\nIt works');
  assert.deepEqual(v.sections[5].list, ['First', 'Second', 'Third']);
  assert.deepEqual(v.missingImportant, []);
});

test('readSections: empty and blank fields are left out and the important gaps are named', () => {
  const v = readSections('feature', feature({ name: 'N', description: '  ', users: 'Owners', expected_result: 'Only this' }));
  assert.deepEqual(titles(v), ['Who it is for', 'How it should work']);
  assert.equal(v.sections[1].text, 'Only this');
  assert.deepEqual(v.missingImportant, ['What it does', 'Why', "How you'll know it works"]);
});

test('readSections: every non-empty feature field lands in a section or in details', () => {
  const data: Record<string, string> = {};
  for (const f of KINDS.feature.fields) if (!f.hidden && f.type !== 'ref' && f.key !== 'name') data[f.key] = f.type === 'select' ? f.options![1] : `text of ${f.key}`;
  const v = readSections('feature', feature(data));
  const shown = [...v.sections.map((s) => (s.text ?? '') + (s.list ?? []).join(' ')), ...v.details.map((d) => d.text)].join('\n');
  for (const [k, val] of Object.entries(data)) assert.ok(shown.includes(val), `${k} is shown`);
  const keys = v.details.map((d) => d.key);
  for (const k of ['docs_notes', 'affected', 'needs_new', 'may_change', 'decisions_needed', 'requirements', 'must_not_change', 'testing_plan', 'technical_notes', 'priority', 'complexity'])
    assert.ok(keys.includes(k), `${k} is in details`);
});

test('readSections: priority and complexity that are not set stay out of details', () => {
  const v = readSections('feature', feature({ priority: 'Not set', complexity: 'Not estimated' }));
  assert.deepEqual(v.details, []);
});

test('readSections: a decision gives question, options, chosen, reason and consequences', () => {
  const v = readSections('decision', feature({
    name: 'D', question: 'Which one?', options: '- Alpha\n- Beta\n- Alpha\n1. Gamma', chosen: 'Beta', reason: 'Simple', consequences: 'Less code',
  }));
  assert.deepEqual(titles(v), ['The question', 'The options', 'What was chosen', 'Why', 'What follows from it']);
  assert.deepEqual(v.sections[1].list, ['Alpha', 'Beta', 'Gamma']);
  assert.deepEqual(readSections('decision', feature({ name: 'D' })).sections, []);
});

test('statusLine: every feature status has words and the open-issue count is appended', () => {
  assert.equal(FEATURE_STATUSES.length, 11);
  for (const status of FEATURE_STATUSES) {
    const words = STATUS_WORDS[status];
    assert.ok(words, `"${status}" needs words in STATUS_WORDS`);
    assert.equal(statusLine({ status }, 0), words);
    assert.equal(statusLine({ status }, 1), `${words} · 1 open issue`);
    assert.equal(statusLine({ status }, 3), `${words} · 3 open issues`);
  }
  assert.deepEqual(Object.keys(STATUS_WORDS).sort(), [...FEATURE_STATUSES].sort());
  assert.equal(statusLine({ status: 'In development' }, 1), 'Being built · 1 open issue');
});

test('featureMode: reads only with the setting on and no ?edit=1', () => {
  assert.equal(featureMode(true, ''), 'read');
  assert.equal(featureMode(true, '?tab=x'), 'read');
  assert.equal(featureMode(true, '?edit=1'), 'edit');
  assert.equal(featureMode(true, '?a=1&edit=1'), 'edit');
  assert.equal(featureMode(true, '?edit=0'), 'read');
  assert.equal(featureMode(false, ''), 'edit');
  assert.equal(featureMode(false, '?edit=1'), 'edit');
});
