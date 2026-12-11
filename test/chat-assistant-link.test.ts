// The line under the Chat heading names the page "Planning assistant" and links to it, with Four places on or off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { CHAT_INTRO } = await import('../web/src/chat.tsx');
const { PageHeader } = await import('../web/src/ui.tsx');
const { ScopeContext } = await import('../web/src/scope.tsx');

const scope = (projectBase: string) => ({ nodeId: null, includeInside: false, ids: null, base: projectBase, projectBase });
const header = (projectBase: string, help: string = CHAT_INTRO) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ScopeContext.Provider, { value: scope(projectBase) }, createElement(PageHeader, { title: 'Chat', help }))));
const src = (name: string) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

test('chat intro: the page is called Planning assistant, in that spelling', () => {
  assert.match(CHAT_INTRO, /Planning assistant\.$/);
  assert.ok(!/Planning Assistant/.test(CHAT_INTRO));
});

test('chat intro: the name is a link to the project\'s Planning assistant, and the rest is text', () => {
  const html = header('/p/x');
  assert.match(html, /<a [^>]*href="\/p\/x\/assistant"[^>]*>Planning assistant<\/a>\./);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.equal(html.replace(/<[^>]+>/g, ''), `Chat${CHAT_INTRO}`);
});

test('chat intro: the link is the same address whether Four places is on or off', () => {
  // The address is the project's own and the route is always there, so the setting does not change it.
  const app = src('App.tsx');
  assert.match(app, /<Route path="assistant" element=\{<Assistant \/>\} \/>/);
  assert.ok(!/four_places[^\n]*assistant/.test(src('chat.tsx')), 'Chat decides on Four places for the link');
  const chat = src('chat.tsx');
  const page = chat.slice(chat.indexOf('export function ChatPage'));
  // Every screen that has the intro (loading or failed, and the conversation) uses the header that links the name.
  assert.equal(page.split('<PageHeader title="Chat" help={CHAT_INTRO} />').length - 1, 2);
});

test('chat intro: outside a project the name stays plain text', () => {
  const html = header('');
  assert.ok(!html.includes('<a '));
  assert.match(html, /Planning assistant\./);
});

test('chat intro: only the first name is linked and a line without it is untouched', () => {
  assert.equal(header('/p/x', 'Nothing to link.').includes('<a '), false);
  assert.equal(header('/p/x', 'Planning assistant, or Planning assistant.').match(/<a /g)?.length, 1);
});
