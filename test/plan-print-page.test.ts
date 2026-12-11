// The printable plan: the page, what keeps the app's menus off paper, and the links and switch that lead to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { FunctionComponent } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { FakeNode, draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// App.tsx looks for a page and a screen query as it loads.
Object.assign(globalThis, { document: new FakeNode(9, '#document', null), matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const file = (name: string): string => `../web/src/${name}`;
const { PlanPrintPage, isAppleTouch } = await import(file('plan-print.tsx'));
const { ProjectPage } = await import(file('project-page.tsx'));
const { ProjectDashboard } = await import(file('pages-projects.tsx'));
const { PrintPlanSwitch } = await import(file('pages-misc.tsx'));
const src = (name: string) => readFileSync(new URL(file(name), import.meta.url), 'utf8');

const ON = { four_places: true, print_plan: true };

/** Draws a project's pages from a real store, at /p/<id>/<path>, with the setting as given. */
async function drawAt(t: TestContext, path: string, exp: unknown, fail = '') {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner' } });
  store.create({ kind: 'feature', project_id: project.id, status: 'Idea', data: { name: 'Seed list', description: 'What to sow' }, prov: { description: 'ai' } });
  store.create({ kind: 'phase', project_id: project.id, data: { name: 'First beds', start: '2027-03-01' } });
  const asked: string[] = [];
  const box = await draw(t, createElement(MemoryRouter, { initialEntries: [`/p/${project.id}/${path}`] }, createElement(Routes, null,
    createElement(Route, { path: 'p/:pid', element: createElement(Outlet, { context: { project, reload() {}, error: null, expState: exp } }) },
      createElement(Route, { index: true, element: createElement('p', null, 'FIRST PAGE') }),
      createElement(Route, { path: 'plan', element: createElement(PlanPrintPage) }),
      createElement(Route, { path: 'project', element: createElement(ProjectPage) }),
      createElement(Route, { path: 'dashboard', element: createElement(ProjectDashboard) })))),
  (url) => {
    asked.push(url);
    const { pathname, searchParams } = new URL(url, 'http://planner');
    const kind = searchParams.get('kind');
    if (fail && kind === fail) throw new Error('down');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: kind! });
    return [];
  });
  const nodes = (name: string): any[] => box.all().filter((n: any) => n.nodeName === name);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const printButton = () => nodes('BUTTON').find((n) => n.textContent === 'Print or save as PDF');
  const press = () => act(async () => props(printButton()).onClick());
  const link = () => nodes('A').find((n) => n.textContent === 'Print or save as PDF');
  return { box, nodes, props, printButton, press, link, asked, project, text: (): string => box.textContent, heads: (): string[] => nodes('H2').map((n) => n.textContent) };
}

test('plan page: the name, the definition, the groups and the phases, and the button opens printing once', async (t) => {
  const p = await drawAt(t, 'plan', ON);
  assert.deepEqual(p.nodes('H1').map((n) => n.textContent), ['Garden']);
  assert.deepEqual(p.heads(), ['Project definition', 'Ideas (1)', 'Roadmap']);
  assert.match(p.text(), /A garden planner/);
  assert.match(p.text(), /Project definition not approved yet/);
  assert.match(p.text(), /Seed list \(suggested by Claude, not approved yet\)/);
  assert.match(p.text(), /First bedsNot started · Mar 1, 2027 → …/);
  let printed = 0;
  (window as any).print = () => { printed++; };
  await p.press();
  assert.equal(printed, 1);
  assert.ok(!p.text().includes('cannot print'));
  const classes: string = p.props(p.printButton()).className;
  for (const c of ['print:hidden', 'min-h-11']) assert.ok(classes.split(' ').includes(c), c);
});

test('plan page: a browser that cannot print says what to do', async (t) => {
  const p = await drawAt(t, 'plan', ON);
  await p.press(); // the test page has no window.print
  const status = p.box.all().find((n: any) => n.attributes.role === 'status')!;
  assert.equal(status.textContent, 'Your browser cannot print from here. Open your planner in Safari, Chrome, Edge or Firefox and try again.');
});

test('plan page: one list that fails shows Try again, and nothing that could be printed', async (t) => {
  const p = await drawAt(t, 'plan', ON, 'phase');
  assert.ok(p.nodes('BUTTON').some((n) => n.textContent === 'Try again'));
  assert.equal(p.printButton(), undefined);
  assert.deepEqual(p.nodes('H1'), []);
});

test('plan page: waits for the setting, and leaves when it is off or could not be read', async (t) => {
  const waiting = await drawAt(t, 'plan', 'loading');
  assert.match(waiting.text(), /Loading…/);
  assert.deepEqual(waiting.asked, []);
  for (const exp of ['failed', { four_places: true }, { four_places: false, print_plan: false }]) {
    const p = await drawAt(t, 'plan', exp);
    assert.equal(p.text(), 'FIRST PAGE', JSON.stringify(exp));
    assert.deepEqual(p.asked, []);
  }
});

test('which devices are told about Share: iPhones and iPads, not Macs or Windows', () => {
  assert.equal(isAppleTouch('iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5), true);
  assert.equal(isAppleTouch('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.equal(isAppleTouch('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
  assert.equal(isAppleTouch('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10), false);
});

test('Project page: the link is there only with Print your plan on, and adds no heading', async (t) => {
  const on = await drawAt(t, 'project', ON);
  const off = await drawAt(t, 'project', { four_places: true });
  assert.equal(on.link().attributes.href, `/p/${on.project.id}/plan`);
  assert.ok(on.props(on.link()).className.split(' ').includes('min-h-11'));
  assert.equal(off.link(), undefined);
  assert.deepEqual(on.heads(), off.heads());
});

test('Dashboard: the link is there only with Print your plan on and Four places off', async (t) => {
  const on = await drawAt(t, 'dashboard', { four_places: false, print_plan: true });
  assert.equal(on.link().attributes.href, `/p/${on.project.id}/plan`);
  assert.ok(on.props(on.link()).className.split(' ').includes('min-h-11'));
  for (const exp of [ON, { four_places: false }, 'failed']) assert.equal((await drawAt(t, 'dashboard', exp)).link(), undefined, JSON.stringify(exp));
});

test('Settings switch: off or on, finger sized, and on the page', () => {
  const html = renderToStaticMarkup(createElement(PrintPlanSwitch as FunctionComponent<any>, { on: false, busy: false, onChange() {} }));
  assert.match(html, /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html, /Print your plan\./);
  assert.match(src('pages-misc.tsx'), /<PrintPlanSwitch on=\{st\.data\.print_plan\} busy=\{busy\} onChange=\{\(print_plan\) => saveSwitch\(\{ print_plan \}, 'Print your plan'\)\} \/>/);
});

test('on paper: the menus and bars are left out, and the page is black on white', () => {
  const app = src('App.tsx');
  const line = (needle: string) => app.split('\n').find((l) => l.includes(needle)) ?? '';
  for (const needle of ['<aside', '<header className=', '>Skip to content</a>', 'onClick={closeMenu} />}']) assert.match(line(needle), /print:hidden/, needle);
  assert.match(line('<main id="main"'), /print:max-w-none print:p-0/);
  assert.match(app, /<div className="contents print:hidden">\s*<CommandPalette [^\n]*\n\s*<ToastHost \/>\s*<\/div>/);
  assert.match(app, /<div className="contents print:hidden">\s*<OfflineBanner \/>\s*<HeldNotesBar \/>\s*<\/div>/);
  assert.match(src('places-bar.tsx'), /aria-label="Project places" className="[^"]*print:hidden/);
  assert.match(src('index.css'), /@media print \{[\s\S]*\.plan-row \{ break-inside: avoid; \}/);
});
