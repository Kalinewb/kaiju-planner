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
const { QuestionCard, Bubble, ChatOff, ChatWaitingLine, chatBadge, loadChat, CHAT_INTRO } = await import(chatPage);
const { ChatSwitch } = await import(miscPage);

const draw = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, el as never));
const card = (over: Record<string, unknown> = {}) => ({ type: 'card', decision_id: 'd1', title: 'Which layout?', question: 'Pick one.\nSecond line', options: ['Simple chat', 'Full form'], buttons: true, state: 'waiting', chosen: '', at: '2026-12-01T10:00:00.000Z', ...over });
const show = (entry: unknown) => draw(createElement(QuestionCard, { entry, pid: 'p1', onAnswer: async () => true }));

test('chat card: one min-h-11 button per option, full width on a phone, and the write box button', () => {
  const html = show(card());
  const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 3);
  for (const b of buttons) assert.match(b, /min-h-11/);
  assert.match(html, /w-full sm:w-auto/);
  assert.match(html, />Simple chat<\/button>/);
  assert.match(html, />Or write your answer…<\/button>/);
  assert.match(html, /href="\/p\/p1\/decisions\?item=d1"[^>]*>Open the full question</);
  assert.match(html, /whitespace-pre-wrap/);
});

test('chat card: a suggested card says what Claude suggests and puts Agree first', () => {
  const html = show(card({ state: 'suggested', chosen: 'Full form' }));
  assert.match(html, /Claude suggests: <strong>Full form<\/strong>/);
  assert.ok(html.indexOf('>Agree<') < html.indexOf('>Simple chat<'));
  assert.equal(html.match(/>Full form<\/button>/g), null);
});

test('chat card: with too many or too long options only the write box is offered', () => {
  const html = show(card({ buttons: false, options: ['x'.repeat(130)] }));
  assert.match(html, /<textarea/);
  assert.match(html, /Write your answer/);
  assert.doesNotMatch(html, /Or write your answer/);
  assert.doesNotMatch(html, /xxxxxxxxxx/);
});

test('chat card: an answered card shows what you chose, the time and Change my answer', () => {
  const html = show({ ...card(), type: 'answered', state: 'answered', chosen: 'Simple chat', note: 'Because phones', latest: true, at: '2026-12-01T10:05:00.000Z' });
  assert.match(html, /You chose: <strong>Simple chat<\/strong>/);
  assert.match(html, /<time dateTime="2026-12-01T10:05:00.000Z"/);
  assert.match(html, /Because phones/);
  assert.match(html, />Change my answer<\/button>/);
  assert.doesNotMatch(html, />Full form<\/button>/);
  const older = show({ ...card(), type: 'answered', state: 'answered', chosen: 'Full form', note: '', latest: false });
  assert.doesNotMatch(older, /Change my answer/);
});

test('chat bubbles are marked Claude Code or You', () => {
  const b = (author: string) => draw(createElement(Bubble, { entry: { type: 'comment', author, body: 'Hi\nthere', at: '2026-12-01T10:00:00.000Z' } }));
  assert.match(b('You'), />You<\/div>/);
  assert.match(b('Claude Code'), />Claude Code<\/div>/);
  assert.match(b('some token'), />Claude Code<\/div>/);
  assert.match(b('You'), /whitespace-pre-wrap/);
});

test('chat off: the page says it is turned off and links to Settings', () => {
  const html = draw(createElement(ChatOff));
  assert.match(html, /Chat is turned off/);
  assert.match(html, /href="\/settings"[^>]*>Open Settings</);
});

test('chat: the intro tells it apart from the Planning Assistant', () => {
  assert.match(CHAT_INTRO, /^Messages between you and Claude Code\..*Planning Assistant\.$/);
});

test('chat: the waiting line, the menu number', () => {
  assert.match(draw(createElement(ChatWaitingLine, { pid: 'p1', count: 3 })), /3 questions are waiting in Chat.*href="\/p\/p1\/chat"[^>]*>Open Chat</);
  assert.match(draw(createElement(ChatWaitingLine, { pid: 'p1', count: 1 })), /1 question is waiting in Chat/);
  assert.equal(draw(createElement(ChatWaitingLine, { pid: 'p1', count: 0 })), '');
  assert.equal(chatBadge({ waiting: 2, unread: 3 }), 5);
  assert.equal(chatBadge({ waiting: 0, unread: 0 }), undefined);
  assert.equal(chatBadge(null), undefined);
});

test('chat: Settings switch is labelled, min-h-11, role switch, and shows its state', () => {
  const html = (on: boolean) => renderToStaticMarkup(createElement(ChatSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /<strong>Chat\.<\/strong>/);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
});

test('chat: loadChat reads earlier pages back to the oldest message on screen, and treats "off" as an answer', async () => {
  const e = (at: string) => ({ type: 'comment', author: 'You', body: at, at });
  const pages: Record<string, unknown> = {
    '': { entries: [e('d'), e('e')], has_more: true, waiting: 1, unread: 0 },
    e: { entries: [e('b'), e('c')], has_more: true, waiting: 1, unread: 0 },
    b: { entries: [e('a')], has_more: false, waiting: 1, unread: 0 },
  };
  const asked: string[] = [];
  const v = await loadChat(async (before?: string) => { asked.push(before ?? ''); return pages[before === undefined ? '' : before === 'd' ? 'e' : before === 'b' ? 'b' : ''] as never; }, 'b');
  assert.equal(v.state, 'chat');
  assert.deepEqual(v.entries.map((x: { at: string }) => x.at), ['b', 'c', 'd', 'e']);
  assert.equal(v.has_more, true);
  const { ApiError } = await import('../web/src/api.ts');
  const off = await loadChat(async () => { throw new ApiError(404, { error: 'x', code: 'off' }); });
  assert.deepEqual(off, { state: 'off' });
  await assert.rejects(loadChat(async () => { throw new ApiError(500, { error: 'x' }); }));
});

test('chat: the page is wired in, one route and the menu link first', () => {
  const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /<Route path="chat" element=\{<ChatPage \/>\} \/>/);
  const nav = app.indexOf('aria-label="Project"');
  const link = app.indexOf('/chat`}');
  assert.ok(nav >= 0, 'the Project nav was not found');
  assert.ok(link > nav, 'the Chat link must sit inside the Project nav');
  assert.ok(app.indexOf('>Dashboard</NavLink>') > link, 'the Chat link must come before Dashboard');
  assert.match(app.slice(app.lastIndexOf('\n', link), link), /\{chatOn && <NavLink/, 'the Chat link shows only when Chat is on');
});
