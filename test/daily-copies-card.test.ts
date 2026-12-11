// The "Safety copies" card in Settings: hidden while the switch is off, and what it says when it is on.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/daily-copies.tsx';
const { DailyCopiesCard } = await import(file);
const toastFile: string = '../web/src/toast.tsx';
const { ToastHost } = await import(toastFile);

const card = (t: TestContext, info: object, on = true) => draw(t, createElement(DailyCopiesCard, { settings: { data: { daily_copies: on }, error: null } }), () => info);
const NONE = { on: true, available: true, copies: [], last_error: null };
const copy = (made: Date, bytes: number) => ({ name: 'kaiju-2026-06-01.db', day: '2026-06-01', bytes, made: made.toISOString() });
const named = (box: FakeNode, name: string) => box.all().filter((n) => n.nodeName === name);

test('daily copies card: hidden while off or while the settings are not read, and asks the planner nothing', async (t) => {
  let asked = 0;
  for (const settings of [{ data: { daily_copies: false }, error: null }, { data: null, error: null }, { data: { daily_copies: true }, error: 'offline' }]) {
    const box = await draw(t, createElement(DailyCopiesCard, { settings }), () => { asked++; return NONE; });
    assert.equal(box.textContent, '');
  }
  assert.equal(asked, 0);
});

test('daily copies card: the last copy, how many are kept and their size together', async (t) => {
  const now = new Date();
  const box = await card(t, { ...NONE, copies: [copy(now, 8 * 1024 * 1024), copy(new Date(2020, 0, 2, 9, 0), 6 * 1024 * 1024)] });
  const time = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  assert.ok(box.textContent.includes(`Last copy: today ${time} · 2 kept · 14 MB`), box.textContent);
  assert.equal(named(box, 'H2')[0].textContent, 'Safety copies');
  assert.doesNotMatch(box.textContent, /first copy/);
});

test('daily copies card: the warning is shown beside the copies that were kept', async (t) => {
  const box = await card(t, { ...NONE, copies: [copy(new Date(2020, 0, 2, 9, 0), 100)], last_error: 'The disk may be full.' });
  assert.equal(box.all().find((n) => n.attributes.role === 'alert')?.textContent, 'The disk may be full.');
  assert.match(box.textContent, /Last copy: .*2020.* · 1 kept · 0\.1 MB/);
});

test('daily copies card: before the first copy, and on a planner that cannot keep them', async (t) => {
  assert.match((await card(t, NONE)).textContent, /The first copy is made within an hour\./);
  const box = await card(t, { ...NONE, available: false });
  assert.match(box.textContent, /This planner cannot keep safety copies here\./);
  assert.doesNotMatch(box.textContent, /first copy/);
});

test('daily copies card: only pages-misc.tsx imports it, so the first screen does not grow', () => {
  const src = new URL('../web/src/', import.meta.url);
  const importers = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && /['"]\.\/daily-copies\.tsx['"]/.test(readFileSync(new URL(f, src), 'utf8')));
  assert.deepEqual(importers, ['pages-misc.tsx']);
});

test('daily copies card: says that bringing a project back replaces nothing', async (t) => {
  const box = await card(t, { ...NONE, copies: [copy(new Date(2020, 0, 2, 9, 0), 100)] });
  assert.match(box.textContent, /Bringing a project back adds it beside your current one\. Nothing is replaced: copy what you need, then delete the one you don't want\./);
});

/** Settings with the card, its messages and a project page, answering as a planner with one copy that holds "My app". */
async function restoring(t: TestContext, now: string | null) {
  const asked: string[] = [];
  const answer = (url: string) => {
    asked.push(url);
    if (url === '/api/daily-copies') return { ...NONE, copies: [copy(new Date(2020, 0, 2, 9, 0), 100)] };
    if (url.endsWith('/projects')) return [{ id: 'p1', title: 'My app', features: 3, now }];
    if (url.endsWith('/restore')) return { imported: 5, pictures: 0, without_picture: 0, projects: ['new-id'], project_id: 'new-id', skipped: 0, safetyCopy: null };
    throw new Error(`not expected: ${url}`);
  };
  function ProjectPage() { return createElement('p', null, `Project page ${useParams().pid}`); }
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: ['/settings'] }, createElement(Routes, null,
    createElement(Route, { path: '/settings', element: createElement(Fragment, null,
      createElement(DailyCopiesCard, { settings: { data: { daily_copies: true }, error: null } }), createElement(ToastHost)) }),
    createElement(Route, { path: '/p/:pid', element: createElement(ProjectPage) }))), answer);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const press = async (text: string) => {
    const button = box.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === text);
    assert.ok(button, `no button "${text}" on screen: ${box.textContent}`);
    assert.ok(!('disabled' in button.attributes), `the button "${text}" is greyed out`);
    await act(async () => { await props(button).onClick(); });
    await act(async () => new Promise<void>((done) => setTimeout(done, 0)));
  };
  return { box, asked, press };
}

test('daily copies card: a project comes back only after a question that names both projects', async (t) => {
  const { box, asked, press } = await restoring(t, 'My app');
  await press('Bring a project back');
  assert.match(box.textContent, /My app · 3 features/);
  assert.ok(asked.includes('/api/daily-copies/kaiju-2026-06-01.db/projects'), asked.join());
  await press('Add as a new project');
  const question = box.all().find((n) => n.attributes.role === 'dialog');
  assert.ok(question, box.textContent);
  assert.equal(question.attributes['aria-label'], 'Add as a new project?');
  assert.match(question.textContent, /This adds "My app \(as on 1 Jun\)" as a new project\. Your current "My app" is not changed\./);
  assert.ok(!asked.some((u) => u.endsWith('/restore')), 'nothing is sent before the answer');
  await press('Cancel');
  assert.equal(box.all().find((n) => n.attributes.role === 'dialog'), undefined);
  assert.ok(!asked.some((u) => u.endsWith('/restore')), 'Cancel sends nothing');
});

test('daily copies card: a project that is gone today is named once, and nothing else is said to change', async (t) => {
  const { box, press } = await restoring(t, null);
  await press('Bring a project back');
  await press('Add as a new project');
  const question = box.all().find((n) => n.attributes.role === 'dialog')!;
  assert.match(question.textContent, /This adds "My app \(as on 1 Jun\)" as a new project\. Nothing else is changed\./);
  assert.doesNotMatch(question.textContent, /Your current/);
});

test('daily copies card: after adding it, the message says so and "Open it" goes to the new project', async (t) => {
  const { box, asked, press } = await restoring(t, 'My app');
  await press('Bring a project back');
  await press('Add as a new project');
  await press('Add it');
  assert.deepEqual(asked.filter((u) => u.endsWith('/restore')), ['/api/daily-copies/kaiju-2026-06-01.db/restore']);
  const message = box.all().find((n) => n.attributes.role === 'status' && /Added/.test(n.textContent));
  assert.ok(message, box.textContent);
  assert.match(message.textContent, /Added "My app \(as on 1 Jun\)" as a new project, with 5 records\. Safety copy kept on the server\./);
  await press('Open it');
  assert.match(box.textContent, /^Project page new-id$/);
});

test('daily copies card: a project that cannot be brought back says why and what to do next', async () => {
  const { bringBackFailed } = await import('../web/src/import-message.ts');
  const { ApiError } = await import('../web/src/api.ts');
  assert.equal(bringBackFailed(new ApiError(404, { error: 'This safety copy is no longer there. Reload the page to see the copies you have.' })),
    'Could not bring the project back. This safety copy is no longer there. Reload the page to see the copies you have.');
  assert.equal(bringBackFailed(new ApiError(409, { error: 'Turn on Daily safety copies first.' })), 'Could not bring the project back. Turn on Daily safety copies first.');
  assert.equal(bringBackFailed(new ApiError(500, { error: 'Something broke' })), 'Could not bring the project back. Something broke. Reload the page, then try again.');
  assert.equal(bringBackFailed(new TypeError('')), 'Could not bring the project back. Reload the page, then try again.');
});

test('daily copies switch: promises the last 7 copies, not 7 days, as the card and README say', () => {
  const misc = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(misc, /Kaiju keeps the last 7 copies of your projects, made about once a day on your planner, so you can bring a project back as it was\./);
  assert.doesNotMatch(misc, /each of the last 7 days on your planner/);
  assert.match(readme, /keeps the newest 7\. A new copy is made once the last one is 20 hours old/);
  assert.match(readme, /press \*\*Bring a project back\*\* under the day you want/);
});
