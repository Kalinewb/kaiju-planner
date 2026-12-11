// Settings: each new token starts with a name no token has yet, a typed name is kept, and Revoke says level and date.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import { freshTokenName } from '../web/src/token-names.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

test('the default name skips names already in the list', () => {
  assert.equal(freshTokenName([]), 'Claude Code');
  assert.equal(freshTokenName(['Laptop']), 'Claude Code');
  assert.equal(freshTokenName(['Claude Code']), 'Claude Code 2');
  assert.equal(freshTokenName(['Claude Code', 'Claude Code 2']), 'Claude Code 3');
  assert.equal(freshTokenName(['Claude Code 2']), 'Claude Code', 'the first free number is used');
  assert.equal(freshTokenName(['  claude code ']), 'Claude Code 2', 'case and spaces do not make a name new');
});

const tokens = [
  { id: 'a', name: 'Claude Code', scope: 'drafts', created_at: '2026-03-04T10:30:00.000Z', last_used: null },
  { id: 'b', name: 'Build machine', scope: 'admin', created_at: '2026-05-06T12:00:00.000Z', last_used: null },
];

async function settings(t: TestContext, list = tokens) {
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = await draw(t, createElement(SettingsPage), (url) => {
    const path = new URL(url, 'http://planner').pathname;
    if (path === '/api/tokens') return list;
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const field = () => box.all().find((n: any) => n.nodeName === 'INPUT' && props(n)['aria-label'] === 'Token name');
  return {
    box, props,
    value: () => props(field()).value as string,
    type: (v: string) => act(async () => props(field()).onChange({ target: { value: v } })),
    buttons: (label: string) => box.all().filter((n: any) => n.nodeName === 'BUTTON' && n.textContent === label),
  };
}

test('the name box starts with a name no token has', async (t) => {
  const s = await settings(t);
  assert.equal(s.value(), 'Claude Code 2');
});

test('a name the person typed is not replaced', async (t) => {
  const s = await settings(t);
  await s.type('Laptop');
  assert.equal(s.value(), 'Laptop');
  await s.type('');
  assert.equal(s.value(), '', 'an emptied box stays empty');
});

test('Revoke asks with the token level and the day it was made', async (t) => {
  const s = await settings(t);
  const [, revokeAdmin] = s.buttons('Revoke');
  await act(async () => s.props(revokeAdmin).onClick());
  const text = s.box.textContent as string;
  const at = text.indexOf('Revoke this token?');
  assert.ok(at >= 0, 'the question is shown');
  const question = text.slice(at);
  assert.match(question, /Admin: almost everything you can do/);
  assert.match(question, /Created [^.]*2026/);
  assert.match(question, /Anything using 'Build machine' stops working at once/);
});
