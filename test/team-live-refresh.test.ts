import test from 'node:test';
import type { TestContext } from 'node:test';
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
const teamPage: string = '../web/src/team.tsx';
const miscPage: string = '../web/src/pages-misc.tsx';
const { keepAsking, newestOnly, loadLive } = await import(teamPage);
const { TeamLiveSwitch } = await import(miscPage);
const { ApiError } = await import('../web/src/api.ts');

function fakeDocument() {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_: string, f: () => void) => { listeners.add(f); },
    removeEventListener: (_: string, f: () => void) => { listeners.delete(f); },
    set(state: DocumentVisibilityState) { doc.visibilityState = state; for (const f of listeners) f(); },
    listeners,
  };
  return doc;
}

/** Counts how often the report, the usage and the activity are each asked for. */
function threeLoads() {
  const asked = [0, 0, 0];
  const loads = asked.map((_, i) => newestOnly(async () => ++asked[i], () => {}, () => {}));
  return { asked, all: () => { for (const l of loads) l.load(); } };
}

const clock = (t: TestContext) => t.mock.timers.enable({ apis: ['setInterval', 'Date'] });

test('live refresh: all three are asked for every 30 seconds, only while the page is on screen', (t) => {
  clock(t);
  const doc = fakeDocument();
  const { asked, all } = threeLoads();
  const stop = keepAsking(true, all, doc);
  t.mock.timers.tick(29_999);
  assert.deepEqual(asked, [0, 0, 0]);
  t.mock.timers.tick(1);
  assert.deepEqual(asked, [1, 1, 1]);
  doc.set('hidden');
  t.mock.timers.tick(300_000);
  assert.deepEqual(asked, [1, 1, 1]);
  doc.set('visible');
  doc.set('visible'); // a second notice must not start a second interval
  t.mock.timers.tick(30_000);
  assert.deepEqual(asked, [2, 2, 2]);
  stop();
  assert.equal(doc.listeners.size, 0);
  t.mock.timers.tick(300_000);
  assert.deepEqual(asked, [2, 2, 2]);
});

test('live refresh: a page opened out of sight waits until it is on screen', (t) => {
  clock(t);
  const doc = fakeDocument();
  doc.visibilityState = 'hidden';
  let ticks = 0;
  const stop = keepAsking(true, () => ticks++, doc);
  t.mock.timers.tick(90_000);
  assert.equal(ticks, 0);
  doc.set('visible');
  t.mock.timers.tick(30_000);
  assert.equal(ticks, 1);
  stop();
});

test('live refresh off: the timer stays at 60 seconds, as before', (t) => {
  clock(t);
  const doc = fakeDocument();
  const ticks: number[] = [];
  const stop = keepAsking(false, (now: number) => ticks.push(now), doc);
  t.mock.timers.tick(59_999);
  assert.deepEqual(ticks, []);
  t.mock.timers.tick(1);
  assert.deepEqual(ticks, [60_000]);
  doc.set('hidden');
  t.mock.timers.tick(60_000);
  assert.equal(ticks.length, 2);
  assert.equal(doc.listeners.size, 0);
  stop();
  t.mock.timers.tick(120_000);
  assert.equal(ticks.length, 2);
});

test('live refresh: a late answer or a late failure never replaces a newer one', async () => {
  const waiting: { resolve: (v: string) => void; reject: (e: Error) => void }[] = [];
  const shown: string[] = [];
  const asking = newestOnly(() => new Promise<string>((resolve, reject) => waiting.push({ resolve, reject })), (v: string) => shown.push(v), (m: string) => shown.push(`failed: ${m}`));
  const first = asking.load(), second = asking.load();
  waiting[1].resolve('new');
  waiting[0].resolve('old');
  await Promise.all([first, second]);
  assert.deepEqual(shown, ['new']);
  const third = asking.load(), fourth = asking.load();
  waiting[3].resolve('newer');
  waiting[2].reject(new Error('old trouble'));
  await Promise.all([third, fourth]);
  assert.deepEqual(shown, ['new', 'newer']);
  const left = asking.load();
  asking.stop(); // the page was closed
  waiting[4].resolve('after');
  await left;
  assert.deepEqual(shown, ['new', 'newer']);
});

test('live refresh: it is on unless the planner says it is switched off', async () => {
  const refused = (status: number, code: string) => async () => { throw new ApiError(status, { error: 'x', code }); };
  assert.deepEqual(await loadLive(refused(404, 'off')), { on: false, view: null });
  assert.deepEqual(await loadLive(refused(404, 'nothing_yet')), { on: true, view: null });
  const view = { received_at: '2026-12-10T14:00:00Z', activity: { generated_at: '2026-12-10T14:00:00Z', helpers: [] } };
  assert.deepEqual(await loadLive(async () => view), { on: true, view });
  await assert.rejects(loadLive(refused(500, 'broken')));
});

test('live refresh: the Settings switch has its words, a finger-sized row and shows its state', () => {
  const html = (on: boolean, teamPage: boolean) => renderToStaticMarkup(createElement(TeamLiveSwitch, { on, teamPage, busy: false, onChange: () => {} }));
  const enabled = html(false, true);
  assert.match(enabled, /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(enabled, /<strong>AI team right now:<\/strong> the AI team page updates every 30 seconds and shows what each helper is doing at this moment\. Needs the AI team page turned on too\./);
  assert.doesNotMatch(enabled, /checked|disabled=""|first\./);
  assert.match(html(true, true), /checked=""/);
  const off = html(true, false);
  assert.match(off, /^<label class="[^"]*\bmin-h-11\b/);
  assert.match(off, /disabled=""/);
  assert.match(off, />Turn on the AI team page first\.<\/span>/);
  assert.doesNotMatch(off, /checked=""/);
});
