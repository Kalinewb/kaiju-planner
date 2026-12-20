// Settings: the token name box stops at the 60 characters the planner keeps, and says so once it is full.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import { openDb } from '../server/db.ts';
import { ApiTokens } from '../server/auth.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

async function settings(t: TestContext) {
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = await draw(t, createElement(SettingsPage), (url) => {
    const path = new URL(url, 'http://planner').pathname;
    if (path === '/api/tokens') return [];
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const field = () => box.all().find((n: any) => n.nodeName === 'INPUT' && props(n)['aria-label'] === 'Token name');
  return {
    field, props,
    type: (v: string) => act(async () => props(field()).onChange({ target: { value: v } })),
    /** The line by the box that says how long a name can be ('' while it is not shown). */
    note: () => (box.all().find((n: any) => n.nodeName === 'P' && props(n).id === 'token-name-limit')?.textContent ?? '') as string,
  };
}

test('the server keeps 60 characters of a token name', () => {
  const tokens = new ApiTokens(openDb(':memory:'));
  const { token } = tokens.create('x'.repeat(80), 'drafts');
  assert.equal(tokens.verify(token)?.name.length, 60);
});

test('the token name box stops at 60 characters', async (t) => {
  const s = await settings(t);
  assert.equal(s.props(s.field()).maxLength, 60);
});

test('the line about the limit shows once 60 characters are typed, and not before', async (t) => {
  const s = await settings(t);
  assert.equal(s.note(), '', 'nothing about a limit while the name is short');
  await s.type('x'.repeat(59));
  assert.equal(s.note(), '');
  await s.type('x'.repeat(60));
  assert.equal(s.note(), 'Names can be up to 60 characters.');
  await s.type('Laptop');
  assert.equal(s.note(), '', 'the line goes when the name is shorter again');
});

test('the line is tied to the box for a screen reader', async (t) => {
  const s = await settings(t);
  assert.equal(s.props(s.field())['aria-describedby'], 'token-name-limit');
});
