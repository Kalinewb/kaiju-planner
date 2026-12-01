// A project's Dashboard uses plain words and real dates, and Settings says nothing about backups that is only true on Proxmox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import type { TestContext } from 'node:test';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { draw } from './fake-page.ts';

// West of Greenwich, a date read as midnight UTC would show as the day before.
process.env.TZ = 'America/Los_Angeles';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const projectsFile: string = '../web/src/pages-projects.tsx';
const { ProjectDashboard } = await import(projectsFile);
const uiFile: string = '../web/src/ui.tsx';
const { fmtDay } = await import(uiFile);
const urlFile: string = '../web/src/item-url.ts';
const { openUrl } = await import(urlFile);

/** Draws the Dashboard of a project with a dated phase, a task in progress and a new relationship. */
async function dashboard(t: TestContext) {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const make = (kind: string, data: Record<string, string>) => store.create({ kind, project_id: project.id, data });
  const first = make('feature', { name: 'Sign in' });
  const second = make('feature', { name: 'Profile' });
  store.addLink({ project_id: project.id, from_id: second.id, to_id: first.id, type: 'depends_on' });
  make('phase', { name: 'First release', end: '2999-03-05' });
  const task = make('task', { name: 'Draw the login screen' });
  store.approve(first.id);
  store.setStatus(task.id, 'In progress', true);
  const box = await draw(t, createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project, reload() {} } }) }, createElement(Route, { path: '*', element: createElement(ProjectDashboard) })))),
  (url) => {
    const { pathname, searchParams } = new URL(url, 'http://planner');
    if (pathname.endsWith('/summary')) return store.summary(project.id);
    if (pathname === '/api/entities') return store.list({ project_id: project.id, kind: searchParams.get('kind')! });
    return [];
  });
  /** The words in the card with this heading. */
  const card = (heading: string): string => box.all().find((n: any) => n.nodeName === 'H2' && n.textContent === heading)!.parentNode!.textContent;
  const links: any[] = box.all().filter((n: any) => n.nodeName === 'A');
  return { task, card, links, text: (): string => box.textContent };
}

test('overview: recent activity says a relationship in words, with no internal code', async (t) => {
  const s = await dashboard(t);
  const recent = s.card('Recent activity');
  assert.match(recent, /Linked: "Profile" needs "Sign in"/);
  assert.doesNotMatch(recent, /depends_on|↔|\([a-z]+_[a-z_]+\)/);
});

test('overview: a milestone shows its date as words, on the day that was entered', async (t) => {
  const s = await dashboard(t);
  const day = new Date(2999, 2, 5).toLocaleDateString(undefined, { dateStyle: 'medium' });
  assert.ok(s.card('Upcoming milestones').includes(`First release: ends ${day}`), s.card('Upcoming milestones'));
  assert.ok(!s.text().includes('2999-03-05'));
});

test('overview: a task in progress is a tap-link that opens that task', async (t) => {
  const s = await dashboard(t);
  assert.match(s.card('Needs your attention'), /Task in progress: Draw the login screen/);
  const link = s.links.find((a) => a.textContent === 'Draw the login screen');
  assert.equal(link?.attributes.href, openUrl(s.task));
  assert.match(link.attributes.class, /\btap-link\b/);
});

test('overview: a date that is not a real day is shown as written', () => {
  for (const written of ['next spring', '2999-02-31', '2999-3-5', '']) assert.equal(fmtDay(written), written);
});

test('overview: Settings does not tell everyone that Proxmox backs up their server', () => {
  const settings = readFileSync(new URL('../web/src/pages-misc.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(settings, /Proxmox/);
  assert.match(settings, /use your server’s own backups if it has them/);
});
