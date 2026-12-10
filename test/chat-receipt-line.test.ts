// Read and done marks as the owner sees them: the line under a message or an answer, the line under the page title
// and the switch in Settings.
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
const chatPage: string = '../web/src/chat.tsx';
const miscPage: string = '../web/src/pages-misc.tsx';
const { Bubble, QuestionCard, ReceiptLine, LastRead } = await import(chatPage);
const { ChatReceiptsSwitch } = await import(miscPage);

const draw = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, el as never));
const now = new Date(2026, 11, 10, 15, 0).getTime();
const at = (h: number, m: number) => new Date(2026, 11, 10, h, m).toISOString();
const line = (entry: Record<string, unknown>) => draw(createElement(ReceiptLine, { entry, now }));
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
const exact = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const label = (html: string) => /aria-label="([^"]*)"/.exec(html)?.[1];
const seen = (html: string) => /<span[^>]*>([^<]*)<\/span>/.exec(html)?.[1];

const MARKS = [
  ['sent', at(14, 0), () => 'Sent', () => 'Sent. Claude Code has not read this message yet.'],
  ['read', at(14, 2), (t: string) => `Read by Claude Code · ${clock(t)}`, (t: string) => `Claude Code has read this message. It last read this chat on ${exact(t)}.`],
  ['working', at(14, 5), (t: string) => `Claude Code is working on it · ${clock(t)}`, (t: string) => `Claude Code is working on it, marked on ${exact(t)}.`],
  ['done', at(14, 30), (t: string) => `Done · ${clock(t)}`, (t: string) => `Claude Code marked this as done on ${exact(t)}.`],
] as const;

for (const [mark, when, words, sentence] of MARKS) {
  test(`receipt line: ${mark} has its words, an icon, a full sentence and the exact time`, () => {
    const html = line({ mark, mark_at: when, mark_note: '' });
    assert.equal(seen(html), words(when));
    assert.equal(label(html), sentence(when));
    assert.ok(html.includes(`title="${exact(when)}"`));
    assert.match(html, /<svg[^>]*aria-hidden="true"/);
    assert.match(html, /\btext-xs\b/);
    assert.doesNotMatch(html, /Claude Code says/);
  });
}

test('receipt line: no state is told by colour alone: each has its own icon and words in the same colour', () => {
  const all = MARKS.map(([mark, when]) => line({ mark, mark_at: when, mark_note: '' }));
  assert.equal(new Set(all.map((h) => /<svg[^>]*>(.*)<\/svg>/.exec(h)![1])).size, 4);
  assert.equal(new Set(all.map((h) => seen(h)!.split(' · ')[0])).size, 4);
  assert.equal(new Set(all.map((h) => /^<div class="([^"]*)"/.exec(h)![1])).size, 1);
});

test('receipt line: a done note is on its own line, said to be Claude Code’s words, and shown as plain text', () => {
  const html = line({ mark: 'done', mark_at: at(14, 30), mark_note: 'Fixed the <gate>' });
  assert.match(html, /<\/div><div class="whitespace-pre-wrap">Claude Code says: Fixed the &lt;gate&gt;<\/div>/);
  assert.match(html, /\[overflow-wrap:anywhere\]/);
});

test('receipt line: another day shows the date with the time', () => {
  const old = new Date(2026, 11, 2, 9, 15).toISOString();
  assert.equal(seen(line({ mark: 'done', mark_at: old, mark_note: '' })), `Done · ${exact(old)}`);
});

test('receipt line: a missing or malformed mark shows no line at all', () => {
  for (const entry of [{}, { mark: 'read' }, { mark: 'sent', mark_at: 'soon' }, { mark: 'lost', mark_at: at(14, 0) }, { mark: 'toString', mark_at: at(14, 0) }, { mark_at: at(14, 0) }])
    assert.equal(line(entry), '', JSON.stringify(entry));
});

const message = (author: string) => ({ type: 'comment', author, body: 'Hi', at: at(14, 0), mark: 'read', mark_at: at(14, 2), mark_note: '' });
const answered = { type: 'answered', decision_id: 'd1', title: 'Which gate?', question: '', options: ['Iron'], buttons: true, state: 'answered', chosen: 'Iron', note: '', latest: true, at: at(14, 0), mark: 'working', mark_at: at(14, 5), mark_note: '' };

test('receipt line: only your messages and answers have one, and only with the marks on', () => {
  const bubble = (author: string, receipts: boolean) => draw(createElement(Bubble, { entry: message(author), receipts }));
  assert.match(bubble('You', true), /Read by Claude Code/);
  assert.doesNotMatch(bubble('You', false), /Read by Claude Code/);
  assert.doesNotMatch(bubble('Claude Code', true), /Read by Claude Code/);
  const card = (entry: unknown, receipts: boolean) => draw(createElement(QuestionCard, { entry, pid: 'p1', receipts, onAnswer: async () => true }));
  assert.match(card(answered, true), /Claude Code is working on it/);
  assert.doesNotMatch(card(answered, false), /working on it/);
  assert.doesNotMatch(card({ ...answered, type: 'card', state: 'waiting' }, true), /working on it/);
});

test('last read: says how long ago, or that it has not read the chat, or nothing when the time is unreadable', () => {
  const top = (read: unknown) => draw(createElement(LastRead, { at: read, now })).replace(/<[^>]*>/g, '');
  assert.equal(top(at(14, 55)), 'Claude Code last read this chat 5 minutes ago');
  assert.equal(top(at(15, 20)), 'Claude Code last read this chat just now'); // this device's clock is behind
  assert.equal(top(null), 'Claude Code has not read this chat since you turned on read marks');
  assert.equal(top(undefined), '');
  assert.equal(top('yesterday'), '');
});

test('read and done marks: the switch in Settings is labelled, finger-sized and shows its state', () => {
  const html = (on: boolean) => draw(createElement(ChatReceiptsSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*\bitems-start\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false).replace(/<[^>]*>/g, ''), /Read and done marks in Chat: see when Claude Code has read your reply and when it has acted on it\./);
  assert.doesNotMatch(html(false), /checked=""/);
  assert.match(html(true), /checked=""/);
});
