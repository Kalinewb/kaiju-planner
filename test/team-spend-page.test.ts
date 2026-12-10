import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { validateLoopUsage } from '../shared/loopUsage.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/team.tsx', misc: string = '../web/src/pages-misc.tsx';
const { Usage } = await import(page);
const { TeamSpendSwitch } = await import(misc);

const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
const row = (handle: string, usd: number[]) => ({ handle, usd, runs: usd.map((v) => (v > 0 ? 1 : 0)) });
const daily = { days: DAYS, agents: [row('qa', [0, 0, 0, 0, 0, 0, 1]), row('engineer', [1, 4.1, 0, 0, 3, 2, 2.3]), row('designer', [0]), row('polish', [0])] };
const at = '2026-01-31T14:55:00Z';
const shown = (more: Record<string, unknown> = {}, props: object = {}) => renderToStaticMarkup(createElement(Usage as FunctionComponent<any>, {
  view: { state: 'usage', received_at: at, usage: validateLoopUsage({ generated_at: at, ...more }) }, error: null, onRetry: () => {}, now: Date.parse('2026-01-31T15:00:00Z'), ...props,
}));

test('team spend page: one card per helper, highest first, with a labelled chart and each day', () => {
  const html = shown({ daily, plan: { week_pct_per_usd: 0.73 } }, { spendOn: true });
  assert.ok(html.indexOf('By agent') < html.indexOf('Day by day (last 7 days)'));
  const cards = html.slice(html.indexOf('Day by day')).match(/<h4 [\s\S]*?<\/details>/g)!;
  assert.equal(cards.length, 2);
  assert.match(cards[0], />Engineers</);
  assert.match(cards[1], />QA</);
  for (const s of ['Last 7 days: $12.40, about 9% of your weekly limit', 'Busiest: Tuesday, $4.10']) assert.ok(cards[0].includes(s), s);
  assert.match(cards[0], /role="img" aria-label="Last 7 days: \$12\.40, about 9% of your weekly limit\. Busiest: Tuesday, \$4\.10\."/);
  const chart = cards[0].match(/<figure>[\s\S]*<\/figure>/)![0];
  assert.equal(chart.match(/style="height:/g)!.length, 7);
  assert.deepEqual([...chart.matchAll(/text-center">([^<]*)</g)].map((m) => m[1]), ['M', 'T', 'W', 'T', 'F', 'S', 'Today']);
  assert.match(cards[0], /<summary class="[^"]*\bmin-h-11\b[^"]*">See each day<\/summary>/);
  assert.equal(cards[0].match(/<li /g)!.length, 7);
  for (const s of ['>Tuesday<', '>$4.10, 1 run<', '>$0.00, 0 runs<', '>Today<', '>$2.30, 1 run<']) assert.ok(cards[0].includes(s), s);
  assert.match(html, /grid-cols-1 gap-3 sm:grid-cols-2/);
  assert.ok(html.includes('>No spend in the last 7 days: Designer, Polish<'));
  assert.ok(html.includes('Dollar figures are estimates at API prices, not a bill.'));
  assert.ok(!html.includes('No day-by-day figures yet'));
});

test('team spend page: helpers are named as on the Team cards, and a long name wraps', () => {
  const roles = [{ handle: '@qa', name: 'Q'.repeat(80), job: '', model: '', now: '', last_result: '', last_at: '' }];
  assert.match(shown({ daily }, { roles }), /\[overflow-wrap:anywhere\]">Q{80}<\/span><\/h4>/);
});

test('team spend page: nobody spent anything', () => {
  const html = shown({ daily: { days: DAYS, agents: [] } });
  assert.ok(html.includes('>No spend in the last 7 days.<'));
  assert.ok(!html.includes('See each day'));
});

test('team spend page: switched on with nothing sent says so, and switched off says nothing', () => {
  assert.ok(shown({}, { spendOn: true }).includes('No day-by-day figures yet. When your build loop sends them, they appear here.'));
  for (const props of [{}, { spendOn: false }]) assert.doesNotMatch(shown({}, props), /[Dd]ay.by.day|See each day/);
});

test('team spend page: the hourly chart is drawn as it was before the bars were shared', () => {
  const before = readFileSync(new URL('./fixtures/hourly-chart.html', import.meta.url), 'utf8').trimEnd();
  assert.equal(shown({ hourly_usd: [0, 1.5, 24.02, 3, 12] }).match(/<figure>.*?<\/figure>/)![0], before);
});

test('team spend page: the Settings switch has its words and waits for the AI team page', () => {
  const html = (on: boolean, teamPage: boolean) => renderToStaticMarkup(createElement(TeamSpendSwitch as FunctionComponent<any>, { on, teamPage, busy: false, onChange: () => {} }));
  const enabled = html(false, true);
  assert.match(enabled, /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(enabled, /<strong>AI team spend by day:<\/strong> shows what each AI helper spent on each of the last 7 days, on the AI team page\. Needs the AI team page turned on too\./);
  assert.doesNotMatch(enabled, /checked|disabled=""|first\./);
  assert.match(html(true, true), /checked=""/);
  const off = html(true, false);
  assert.match(off, /disabled=""/);
  assert.match(off, />Turn on the AI team page first\.<\/span>/);
  assert.doesNotMatch(off, /checked=""/);
});
