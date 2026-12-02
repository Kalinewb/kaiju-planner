import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/read-decision.tsx';
const { DecisionRead, decisionMode, ownerAnswered, startEditing } = await import(file);
const { unsaved } = await import('../web/src/unsaved.ts');

const draw = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, el as never));
const decision = (status: string, data: Record<string, string> = {}) => ({
  id: 'd1', project_id: 'p1', kind: 'decision', status, title: 'Which layout?', prov: {}, flags: {}, approved: null, approved_at: null,
  created_at: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-01T10:00:00.000Z',
  data: { name: 'Which layout?', question: 'Pick one.', options: '- Simple chat\n- Full form', ...data },
});
const read = (mode: string, d: ReturnType<typeof decision>, owner = false) => draw(createElement(DecisionRead, { mode, decision: d, pid: 'p1', owner }));

test('decision mode: it needs Read first, and Chat for the answer card', () => {
  const waiting = decision('Proposed');
  const settled = decision('Approved', { chosen: 'Full form' });
  assert.equal(decisionMode(false, true, waiting), 'form');
  assert.equal(decisionMode(false, false, waiting), 'form');
  assert.equal(decisionMode(true, true, waiting), 'waiting');
  assert.equal(decisionMode(true, true, decision('Not decided')), 'waiting');
  assert.equal(decisionMode(true, true, settled), 'settled');
  assert.equal(decisionMode(true, false, waiting), 'plain');
  assert.equal(decisionMode(true, false, settled), 'plain');
});

test('read decision, Chat on and waiting: the answer card, one min-h-11 button per option, and nothing said twice', () => {
  const html = read('waiting', decision('Proposed'));
  const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 3, 'two options and the write box');
  for (const b of buttons) assert.match(b, /min-h-11/);
  assert.match(html, />Simple chat<\/button>/);
  assert.match(html, />Full form<\/button>/);
  assert.match(html, />Or write your answer…<\/button>/);
  assert.match(html, /Question from Claude Code/);
  assert.doesNotMatch(html, /Open the full question/);
  assert.doesNotMatch(html, /Answer in Chat/);
  assert.doesNotMatch(html, /<ul/, 'no second list of the options');
  assert.equal(html.match(/Pick one\./g)?.length, 1, 'the question is on the card only');
});

test('read decision, Chat on and waiting with a suggestion: Agree comes first, and the suggestion is not shown as chosen', () => {
  const html = read('waiting', decision('Proposed', { chosen: 'Full form' }));
  assert.match(html, /Claude suggests: <strong>Full form<\/strong>/);
  assert.ok(html.indexOf('>Agree<') < html.indexOf('>Simple chat<'));
  assert.doesNotMatch(html, /What was chosen/);
  assert.doesNotMatch(html, /<ul/);
});

test('read decision, Chat on and answered: the question, the options as a list, what was chosen and why, and the way to change it', () => {
  const html = read('settled', decision('Approved', { chosen: 'Full form', reason: 'Fits phones' }), true);
  assert.match(html, /The question/);
  assert.match(html, /<ul[^>]*>.*<li[^>]*>Simple chat<\/li><li[^>]*>Full form<\/li>/);
  assert.match(html, /What was chosen/);
  assert.match(html, /Full form/);
  assert.match(html, /Fits phones/);
  assert.match(html, /href="\/p\/p1\/chat"[^>]*>Change my answer in Chat</);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /Open the full question/);
});

test('read decision, Chat on and answered by someone else: no link to change an answer that was never given in Chat', () => {
  const html = read('settled', decision('Approved', { chosen: 'Full form' }), false);
  assert.doesNotMatch(html, /Change my answer in Chat/);
  assert.doesNotMatch(html, /<button/);
});

test('read decision, Chat off: the options are a plain list and there is no answer control', () => {
  const html = read('plain', decision('Proposed'));
  assert.match(html, /<ul[^>]*>.*Simple chat.*Full form/);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /<textarea/);
  assert.doesNotMatch(html, /Change my answer/);
  assert.doesNotMatch(html, /Question from Claude Code/);
});

test('read decision: an empty decision says what to do next, and long words wrap', () => {
  const html = read('plain', decision('Not decided', { question: '', options: '', name: 'x' }));
  assert.match(html, /Nothing is written yet\. Press Edit/);
  assert.match(read('plain', decision('Approved', { chosen: 'x'.repeat(200) })), /whitespace-pre-wrap break-words/);
});

test('read decision: an answer is "Chose: …" from you, nothing else', () => {
  assert.equal(ownerAnswered([{ author: 'You', body: 'Chose: A\nbecause' }]), true);
  assert.equal(ownerAnswered([{ author: 'Claude Code', body: 'Chose: A' }]), false);
  assert.equal(ownerAnswered([{ author: 'You', body: 'Phone first, please' }]), false);
  assert.equal(ownerAnswered([]), false);
});

test('read decision: a card with no buttons keeps the options on the page, so the owner sees the choices', () => {
  const nine = Array.from({ length: 9 }, (_, i) => `- Choice ${i + 1}`).join('\n');
  const html = read('waiting', decision('Proposed', { options: nine }));
  assert.match(html, /Or write your answer|Write your answer/);
  assert.match(html, /The options/);
  assert.match(html, /<li[^>]*>Choice 1<\/li>/);
  assert.match(html, /<li[^>]*>Choice 9<\/li>/);
  const long = read('waiting', decision('Proposed', { options: `- Short\n- ${'long '.repeat(40)}` }));
  assert.match(long, /The options/);
  assert.match(long, /<li[^>]*>Short<\/li>/);
});

test('read decision: Edit asks before it throws away an answer that was typed on the card', () => {
  const form = { panel: null, dirty: true };
  const remove = unsaved.add(form);
  try {
    let opened = 0;
    startEditing(() => { opened++; });
    assert.equal(opened, 0, 'nothing opens while an answer is typed');
    assert.ok(unsaved.pending(), 'the question is shown');
    unsaved.pending()!.stay();
    assert.equal(opened, 0, 'Keep editing keeps the card');
    startEditing(() => { opened++; });
    unsaved.pending()!.leave();
    assert.equal(opened, 1, 'Discard changes opens the form');
    form.dirty = false;
    startEditing(() => { opened++; });
    assert.equal(opened, 2, 'nothing typed: it opens at once');
    assert.equal(unsaved.pending(), null);
  } finally { remove(); }
});
