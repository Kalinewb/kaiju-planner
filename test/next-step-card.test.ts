// The "Next step" card: what it draws, when it stays away, and what it keeps on this device.
// The loading card is drawn by React into just enough of a page, and it talks to a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { nextSteps } from '../web/src/next-step.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const file: string = '../web/src/next-step-card.tsx';
const { NextStepCard, NextStepView } = await import(file);

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} });
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });

type T = { after(f: () => unknown): void };

function useStorage(t: T, value: unknown) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'localStorage', before); else delete (globalThis as any).localStorage; });
}
function memory(t: T, start: [string, string][] = []) {
  const saved = new Map(start);
  useStorage(t, { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v); } });
  return saved;
}

/** A real, logged-in server with an approved project, which the web app's requests go to. */
async function server(t: T, refuse?: string) {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  const answered: string[] = [];
  globalThis.fetch = async (url, init) => {
    const res = refuse && String(url).startsWith(refuse)
      ? new Response(JSON.stringify({ error: 'Only the owner can see this.' }), { status: 403 })
      : await app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
    answered.push(String(url));
    return res;
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  await api.approve(project.id);
  return { app, from, project, answered };
}

const wait = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });

/** Draws the card and waits until the planner has answered everything it asked. */
async function mount(t: T, pid: string, approved: boolean, answered: string[]) {
  const { createRoot } = await import('react-dom/client');
  const box = doc.createElement('div');
  const root = createRoot(box);
  let drawn = true;
  const close = async () => { if (drawn) { drawn = false; await act(async () => root.unmount()); } };
  t.after(close);
  const from = answered.length;
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(NextStepCard, { pid, approved }))));
  const asks = () => answered.slice(from).filter((u) => /\/api\/(entities\?|tokens)/.test(u)).length;
  // Nothing to wait for when the card asks for nothing, so give it a few turns either way.
  for (let i = 0; i < 100 && (i < 5 || (asks() > 0 && asks() < 3)); i++) await wait();
  await wait();
  const press = async (label: string) => {
    const n = box.all().find((x: any) => x.nodeName === 'BUTTON' && x.textContent === label);
    assert.ok(n, `no "${label}" button: ${box.textContent}`);
    const props = (n as any)[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
    await act(async () => props.onClick({ preventDefault() {}, stopPropagation() {} }));
  };
  return { text: () => box.textContent as string, press, close };
}

const view = (result: ReturnType<typeof nextSteps>) => renderToStaticMarkup(
  createElement(MemoryRouter, null, createElement(NextStepView, { pid: 'p1', result, onHide() {}, onQuickAdd() {} })));
const feature = { id: 'f1', status: 'Idea', approved: null } as any;
const inLink = /<a\b(?:(?!<\/a>)[\s\S])*<button/;

test('next step card: one primary control leads to the next step, with its number', () => {
  const html = view(nextSteps({ projectApproved: true, features: [feature], briefs: [], tokens: [] }));
  assert.equal(html.match(/bg-accent text-accent-fg/g)?.length, 1);
  assert.match(html, /<a class="[^"]*bg-accent[^"]*min-h-11[^"]*" href="\/p\/p1\/features\/f1"[^>]*>Approve a feature<\/a>/);
  assert.match(html, /<p[^>]*>Step 3 of 5<\/p>/);
  assert.doesNotMatch(html, inLink);
});

test('next step card: the Quick add step is a button, and every step is listed in words', () => {
  const html = view(nextSteps({ projectApproved: true, features: [], briefs: [], tokens: [] }));
  assert.match(html, /<button class="[^"]*bg-accent[^"]*min-h-11[^"]*">Write down your first idea<\/button>/);
  assert.match(html, /Step 2 of 5/);
  const list = html.match(/<details>.*<summary[^>]*>See all steps<\/summary><ol[^>]*>(.*)<\/ol><\/details>/)?.[1] ?? '';
  assert.equal(list.match(/<li>/g)?.length, 5);
  assert.equal(list.match(/>done</g)?.length, 1);
  assert.equal(list.match(/>not done yet</g)?.length, 4);
  assert.match(html, /<button class="[^"]*min-h-11[^"]*">Hide this guide<\/button>/);
  assert.doesNotMatch(html, inLink);
});

test('next step card: connecting leads to Settings, and a finished guide says so', () => {
  const done = { id: 'f1', status: 'Idea', approved: {} } as any;
  assert.match(view(nextSteps({ projectApproved: true, features: [done], briefs: [{}], tokens: [] })), /href="\/settings"/);
  const html = view(nextSteps({ projectApproved: true, features: [done], briefs: [{}], tokens: [{ last_used: '2026-01-01' }] }));
  assert.match(html, /You have done every first step\./);
  assert.match(html, />Hide this guide<\/button>/);
  assert.doesNotMatch(html, /<a\b|See all steps/);
});

test('next step card: shows for an approved project, and the first idea button opens Quick add', async (t) => {
  const { project, answered } = await server(t);
  memory(t);
  let opened = 0;
  const count = () => { opened++; };
  win.addEventListener('kaiju-quick-add', count);
  t.after(() => win.removeEventListener('kaiju-quick-add', count));
  const card = await mount(t, project.id, true, answered);
  await card.press('Write down your first idea');
  assert.equal(opened, 1);
});

test('next step card: nothing for an unapproved project', async (t) => {
  const { project, answered } = await server(t);
  memory(t);
  assert.equal((await mount(t, project.id, false, answered)).text(), '');
});

test('next step card: nothing when the list of connections is refused', async (t) => {
  const { project, answered } = await server(t, '/api/tokens');
  memory(t);
  assert.equal((await mount(t, project.id, true, answered)).text(), '');
  assert.ok(answered.includes('/api/tokens'));
});

test('next step card: Hide is remembered for this project on this device', async (t) => {
  const { project, answered } = await server(t);
  const saved = memory(t);
  const card = await mount(t, project.id, true, answered);
  await card.press('Hide this guide');
  assert.equal(card.text(), '');
  assert.equal(saved.get(`kaiju-next-step-hidden:${project.id}`), '1');
  await card.close();
  assert.equal((await mount(t, project.id, true, answered)).text(), '');
});

test('next step card: the all-done message shows once', async (t) => {
  const { app, from, project, answered } = await server(t);
  const saved = memory(t);
  const f = await api.create({ kind: 'feature', project_id: project.id, data: { name: 'Alerts' } });
  await api.approve(f.id);
  await api.create({ kind: 'brief', project_id: project.id, data: { name: 'Brief', content: 'x', feature_id: f.id } });
  const { token } = await api.createToken('Claude');
  assert.equal((await app.request('/api/entities?kind=project', { headers: { ...from, authorization: `Bearer ${token}` } })).status, 200);
  const first = await mount(t, project.id, true, answered);
  assert.match(first.text(), /You have done every first step\./);
  assert.equal(saved.get(`kaiju-next-step-done:${project.id}`), '1');
  await first.close();
  assert.equal((await mount(t, project.id, true, answered)).text(), '');
});

test('next step card: a browser that refuses storage still shows and hides the card', async (t) => {
  const { project, answered } = await server(t);
  const refuse = () => { throw new Error('denied'); };
  useStorage(t, { getItem: refuse, setItem: refuse });
  const card = await mount(t, project.id, true, answered);
  assert.match(card.text(), /Your next step/);
  await card.press('Hide this guide');
  assert.equal(card.text(), '');
});

/** The source of one top-level function, so that one page cannot pass on another's code. */
function page(name: string, from: string) {
  const source = ts.createSourceFile(from, readFileSync(new URL(`../web/src/${from}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(found, `${name} is in ${from}`);
  return found.getText();
}

test('next step card: each page draws it only with the setting on, below what is already there', () => {
  const progressCard = '<FeatureBar stats={s} />';
  const places: [string, string, string[], string][] = [
    ['ProjectDashboard', 'pages-projects.tsx', ['<QuickAdd', progressCard], 'component{s.parts'],
    ['Definition', 'pages-projects.tsx', ['Not approved yet.'], '<EntityEditor'],
    ['ProgressPage', 'progress-page.tsx', [progressCard, '<QuickAdd'], 'More about progress'],
  ];
  for (const [name, from, above, below] of places) {
    const body = page(name, from);
    assert.equal(body.match(/<NextStepCard/g)?.length, 1, name);
    assert.match(body, /\{typeof expState === 'object' && expState\.next_step && <NextStepCard /, name);
    const at = body.indexOf('<NextStepCard');
    for (const a of above) assert.ok(body.includes(a) && body.indexOf(a) < at, `${name}: below ${a}`);
    assert.ok(body.indexOf(below) > at, `${name}: above ${below}`);
  }
});

test('Settings shows the Next step switch', () => {
  const body = page('ExperimentalSettings', 'pages-misc.tsx');
  assert.match(body, /<NextStepSwitch on=\{st\.data\.next_step\} [^>]*onChange=\{\(next_step\) => save\(\{ next_step \}, 'Next step'\)\}/);
});
