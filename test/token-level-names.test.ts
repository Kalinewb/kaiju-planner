// Settings calls each token level by the name the level list shows (a short form is the start of it).
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

const SCOPES = ['drafts', 'manager', 'admin', 'full'];

/** The Settings page with one token of every level. */
async function settings(t: TestContext) {
  const tokens = SCOPES.map((scope) => ({ id: scope, name: `Token ${SCOPES.indexOf(scope) + 1}`, scope, created_at: '2026-01-01T00:00:00.000Z', last_used: null }));
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = await draw(t, createElement(SettingsPage), (url) => {
    const path = new URL(url, 'http://planner').pathname;
    if (path === '/api/tokens') return tokens;
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const select: any = box.all().find((n: any) => n.nodeName === 'SELECT' && props(n)['aria-label'] === 'What this token may do');
  let card = select; while (!card.textContent.includes('Claude Code access')) card = card.parentNode;
  const names: Record<string, string> = Object.fromEntries(select.options.map((o: any) => [props(o).value, o.textContent]));
  return {
    names,
    text: () => card.textContent as string,
    badge: (scope: string) => (card.all().find((n: any) => n.nodeName === 'STRONG' && n.textContent === `Token ${SCOPES.indexOf(scope) + 1}`).parentNode.childNodes.filter((n: any) => n.nodeName === 'SPAN')[0].textContent as string),
    choose: (scope: string) => act(async () => props(select).onChange({ target: { value: scope } })),
  };
}

test('the token list calls each level what the level list calls it', async (t) => {
  const card = await settings(t);
  assert.deepEqual(Object.keys(card.names), SCOPES);
  for (const scope of SCOPES) assert.equal(card.badge(scope), card.names[scope]);
});

test('the explanation and the warnings use the level names, and none says "manager" level', async (t) => {
  const card = await settings(t);
  const [drafts, changes] = [card.names.drafts, card.names.manager];
  const everywhere = () => assert.doesNotMatch(card.text(), /manager|drafts-only|drafts or|\b(an? )(admin|full) token/);
  assert.ok(card.text().includes(`A token with the level “${drafts}” cannot change statuses, comment or delete; one with “${changes}” can.`));
  assert.ok(card.text().includes('Only an Admin or Full token can approve or change settings'));
  for (const scope of SCOPES) {
    await card.choose(scope);
    everywhere();
    if (scope !== 'admin' && scope !== 'full') continue;
    assert.ok(card.text().includes(scope === 'admin' ? 'An Admin token can do almost everything you can.' : 'A Full token is the same as giving someone your password.'));
    assert.ok(card.text().includes(`a token with the level “${drafts}” or “${changes}” is enough`));
  }
  for (const short of ['Admin', 'Full']) assert.ok(Object.values(card.names).some((n) => n.startsWith(`${short}:`)), short);
});
