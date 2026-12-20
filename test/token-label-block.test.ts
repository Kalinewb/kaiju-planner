// Settings: a token's access label is one block (not two strips when it wraps) and the dates sit in their own block below.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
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

const tokens = [
  { id: 'a', name: 'Build machine', scope: 'admin', created_at: '2026-05-06T12:00:00.000Z', last_used: null },
  { id: 'b', name: 'Everything', scope: 'full', created_at: '2026-03-04T10:30:00.000Z', last_used: '2026-06-07T09:00:00.000Z' },
];

async function settings(t: TestContext) {
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  return draw(t, createElement(SettingsPage), (url) => {
    const path = new URL(url, 'http://planner').pathname;
    if (path === '/api/tokens') return tokens;
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
}

const classes = (n: any) => String(n.attributes?.class ?? '').split(/\s+/);

test('each token shows its access label as one inline-block, with the dates in a separate block', async (t) => {
  const box = await settings(t);
  const { TOKEN_LEVELS } = await import('../web/src/connect-claude.tsx' as string);
  const rows = box.all().filter((n: any) => n.nodeName === 'LI' && /Revoke/.test(n.textContent));
  assert.equal(rows.length, 2, 'both tokens are listed');
  for (const [row, scope] of [[rows[0], 'admin'], [rows[1], 'full']] as const) {
    const inside = row.all();
    const wording = TOKEN_LEVELS.find((l: any) => l.scope === scope).label;
    const badge = inside.find((n) => n.nodeName === 'SPAN' && n.textContent === wording)!;
    assert.ok(badge, `the ${scope} label keeps its wording`);
    assert.ok(classes(badge).includes('bg-bad-soft') && classes(badge).includes('text-bad'), 'the label keeps its colour');
    assert.ok(classes(badge).includes('inline-block'), 'the label is one block that wraps as a whole');
    const dates = inside.find((n) => n.nodeName === 'DIV' && /^created /.test(n.textContent));
    assert.ok(dates, 'the dates are in their own block element');
    assert.ok(!badge.all().includes(dates) && !dates.all().includes(badge), 'label and dates are not nested');
    assert.ok(!inside.some((n) => n.nodeName === 'DIV' && n.all().includes(badge) && n.all().includes(dates) && /^created /.test(n.textContent)), 'the dates block does not hold the label');
  }
  assert.match(rows[0].textContent, /created [^·]*2026[^·]* · never used/);
  assert.match(rows[1].textContent, /last used .*2026/);
});
