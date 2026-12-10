// "Ask Claude Code from a question": the setting reaches the question card from Chat and the decision panel,
// and its switch in Settings waits for Chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const miscPath: string = '../web/src/pages-misc.tsx';
const { QuickAnswersSwitch } = await import(miscPath);
const read = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('the Chat wrapper forwards quick and onAsked, and ChatPage passes both', () => {
  const chat = read('chat.tsx');
  assert.match(chat, /<AnswerCard [^\n]*quick=\{quick\} onAsked=\{onAsked\}/);
  assert.match(chat, /const quick = typeof expState === 'object' && expState\.chat === true && expState\.quick_answers === true;/);
  assert.match(chat, /const asked = \(\) => \{ scroll\.current = true; load\(\); \};/);
  assert.match(chat, /<QuestionCard key=[^\n]*quick=\{quick\} onAsked=\{asked\}/);
});

test('the decision panel forwards quick to the question card, and is passed it only with Chat on', () => {
  const view = read('read-decision.tsx');
  assert.match(view, /<QuestionCard card=\{card\}[^\n]*quick=\{quick\}/);
  assert.match(view, /<DecisionRead [^\n]*quick=\{quick\}/);
  assert.match(read('pages-misc.tsx'), /<DecisionPanel [^\n]*quick=\{exp\.data\?\.chat === true && exp\.data\?\.quick_answers === true\}/);
});

const draw = (on: boolean, chat: boolean) => renderToStaticMarkup(createElement(QuickAnswersSwitch, { on, chat, busy: false, onChange() {} }));

test('with Chat off the switch is disabled, shows as off and says what to do', () => {
  const html = draw(true, false);
  assert.match(html, /<input[^>]*role="switch"[^>]*disabled=""/);
  assert.doesNotMatch(html, /checked=""/);
  assert.match(html, /Turn on Chat first\./);
  assert.match(html, /min-h-11/);
});

test('with Chat on the switch can be used and shows what is saved', () => {
  const html = draw(true, true);
  assert.doesNotMatch(html, /disabled=""|Turn on Chat first/);
  assert.match(html, /checked=""/);
  assert.match(html, /Ask Claude Code from a question:/);
  assert.doesNotMatch(draw(false, true), /checked=""/);
});

test('Settings saves the switch under quick_answers', () => {
  assert.match(read('pages-misc.tsx'), /<QuickAnswersSwitch on=\{st\.data\.quick_answers\} chat=\{st\.data\.chat\}[^\n]*saveSwitch\(\{ quick_answers \}/);
});
