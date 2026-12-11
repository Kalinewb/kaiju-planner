// The brief as a page, on screen: drawn from the saved text with nothing in it able to run,
// and read, edited and approved on the feature page against a real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement, Fragment } from 'react';
import type { FunctionComponent, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { api } from '../web/src/api.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { ScopeContext } = await load('../web/src/scope.tsx');
const { BriefPage, FeatureDetail } = await load('../web/src/features.tsx');
const { ToastHost } = await load('../web/src/toast.tsx');
const { buttonClass } = await load('../web/src/ui.tsx');

class Node_ extends FakeNode {
  contains(n: FakeNode) { return n === this || this.all().includes(n); }
  scrollIntoView() {}
}
const doc: any = new Node_(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new Node_(3, '#text', doc); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });
const copied: string[] = [];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'node', clipboard: { writeText: async (text: string) => { copied.push(text); } } } });

type T = { after(f: () => unknown): void };

/** A real, logged-in server with one project and a feature, nothing approved,, which the web app's requests go to. */
async function server(t: T, setting: 'on' | 'off' | 'failing') {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => setting === 'failing' && String(url) === '/api/experimental'
    ? new Response(JSON.stringify({ error: 'Not now' }), { status: 500 })
    : app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  if (setting === 'on') await api.setExperimental({ brief_page: true });
  const project = await api.create({ kind: 'project', data: { name: 'P' } });
  const feature = await api.create({ kind: 'feature', project_id: project.id, data: { name: 'Alerts', description: 'Tell me', expected_result: 'I know', requirements: 'Send an email', acceptance: 'It arrives', testing_plan: 'Send one' } });
  return { project, feature };
}

/** Draws the feature page, inside the project, and lets you use it. */
async function open(t: T, project: object, featureId: string) {
  const { createRoot } = await import('react-dom/client');
  const scope = { nodeId: null, includeInside: false, ids: null, base: '', projectBase: '' };
  const frame: ReactNode = createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } }));
  const page = FeatureDetail as FunctionComponent;
  const router = createMemoryRouter([{ element: frame, children: [{ path: '/features/:fid', element: createElement(Fragment, null, createElement(page), createElement(ToastHost)) }] }], { initialEntries: [`/features/${featureId}`] });
  const box = doc.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(createElement(RouterProvider, { router })));
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const find = async (what: (n: any) => boolean): Promise<any> => {
    for (let i = 0; i < 200; i++) {
      const n = box.all().find(what); if (n) return n;
      await settle();
    }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  const all = (name: string): any[] => box.all().filter((n: any) => n.nodeName === name);
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const button = (label: string) => (n: any) => n.nodeName === 'BUTTON' && n.textContent === label;
  // The copy button holds its label and the hidden word "Copied".
  const copyButton = (n: any) => n.nodeName === 'BUTTON' && n.textContent === 'Copy for Claude CodeCopied';
  const press = async (what: string | ((n: any) => boolean)) => {
    const n = await find(typeof what === 'string' ? button(what) : what);
    await act(async () => props(n).onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: n }));
  };
  const type = async (text: string) => { const n = await find((x) => x.attributes.id === 'brief-text'); await act(async () => props(n).onChange({ target: { value: text } })); };
  const byId = (id: string) => box.all().find((n: any) => n.attributes.id === id) as any;
  const article = () => all('ARTICLE')[0];
  const headings = () => article().all().filter((n: any) => n.nodeName === 'H3' || n.nodeName === 'H4').map((n: any) => n.textContent as string);
  return { box, find, all, props, press, type, byId, article, headings, copyButton, settle, button, text: () => box.textContent as string };
}

const html = (markdown: string) => renderToStaticMarkup(createElement(BriefPage as FunctionComponent<{ markdown: string }>, { markdown }));

test('nothing written in a brief can run or become a link', () => {
  const out = html('# <script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n- [x](javascript:alert(1))\n- **<img src=x onerror=alert(1)>**\n\n```\n<script>alert(1)</script>\n```');
  assert.doesNotMatch(out, /<script|<img|<a[ >]|href=/i);
  assert.match(out, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(out, /\(javascript:alert\(1\)\)/);
  for (const file of ['brief-page.ts', 'features.tsx']) assert.doesNotMatch(readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8'), /dangerouslySetInnerHTML/);
});

test('headings, notes, lists, task boxes and extra lines are drawn as a page', () => {
  const out = html('# Title\n\n> **Note:** read this\n\n## Part\n\n- [x] **Done** _thing_\n  - Notes: one\n    two\n- [ ] Left\n\n1. First?\n2. Second?\n\n---');
  assert.match(out, /^<article class="[^"]*break-words[^"]*"><h3[^>]*>Title<\/h3>/);
  assert.match(out, /<div class="[^"]*border-line bg-panel[^"]*"><strong>Note:<\/strong> read this<\/div>/);
  assert.match(out, /<h4[^>]*>Part<\/h4>/);
  assert.match(out, /<span aria-hidden="true">✓ <\/span><span class="sr-only">done <\/span><strong>Done<\/strong> <em>thing<\/em><ul[^>]*><li>Notes: one<br\/>two<\/li><\/ul><\/li>/);
  assert.match(out, /<span aria-hidden="true">☐ <\/span><span class="sr-only">not done <\/span>Left/);
  assert.match(out, /<ol start="1"[^>]*><li>First\?<\/li><li>Second\?<\/li><\/ol><hr/);
});

test('with the setting on, a generated brief is a page that can be edited, copied and approved', async (t) => {
  const { project, feature } = await server(t, 'on');
  const made = await api.brief(feature.id);
  assert.ok(made.questions.length > 0);
  const page = await open(t, project, feature.id);
  await page.press('Generate brief');
  await page.find((n) => n.nodeName === 'ARTICLE');
  assert.equal(page.byId('brief-text'), undefined);
  assert.ok(page.headings().some((h: string) => h.includes('Acceptance criteria')), page.headings().join(' | '));

  const nodes: any[] = page.box.all();
  const question = nodes.findIndex((n) => n.nodeName === 'LI' && n.textContent === made.questions[0]);
  assert.ok(question >= 0 && question < nodes.indexOf(page.article()), 'the open questions come before the page');

  // The feature's own form above has its Save; the count is for the brief's card.
  const card: FakeNode = page.all('H2').find((n) => n.textContent === 'Instructions for Claude Code').parentNode;
  const primary = (card.all() as any[]).filter((n) => n.nodeName === 'BUTTON').filter((n) => n.attributes.class.includes('bg-accent '));
  assert.ok(buttonClass('primary').includes('bg-accent '));
  assert.deepEqual(primary.map((n) => n.textContent), ['Approve this brief']);
  assert.match(primary[0].attributes.class, /\bmin-h-11 w-full sm:w-auto\b/);
  for (const label of ['Regenerate (discards edits)', 'Download as a file', 'Save draft', 'Edit the text']) {
    assert.match((await page.find(page.button(label))).attributes.class, /\bmin-h-11\b/, label);
  }
  assert.match((await page.find(page.copyButton)).attributes.class, /\bmin-h-11\b/);

  await page.press('Edit the text');
  const field = page.byId('brief-text');
  assert.equal(page.props(field).value, made.markdown);
  assert.equal(page.article(), undefined);

  const edited = `${made.markdown}\n\nAlso **on phones**.  \n`;
  await page.type(edited);
  await page.press('Done editing');
  assert.equal(page.byId('brief-text'), undefined);
  assert.match(page.article().textContent, /Also on phones\./);

  await page.press(page.copyButton);
  assert.equal(copied.at(-1), edited);
  await page.press('Approve this brief');
  await page.find((n) => n.textContent === 'Brief approved and saved.');
  const [saved] = await api.list({ project: project.id, kind: 'brief' });
  assert.equal(saved.data.text, edited);
  assert.equal(saved.status, 'Approved');
});

test('an old saved brief opens as a page, and Regenerate there draws a fresh one', async (t) => {
  const { project, feature } = await server(t, 'on');
  await api.create({ kind: 'brief', project_id: project.id, data: { name: 'Old brief', text: '# An older brief', source_id: feature.id } });
  const page = await open(t, project, feature.id);
  await page.press('Open');
  await page.find((n) => n.nodeName === 'ARTICLE');
  assert.deepEqual(page.headings(), ['An older brief']);
  assert.equal(page.byId('brief-text'), undefined);
  assert.match(page.text(), /may not be complete\. Press "Regenerate"/);

  await page.press('Regenerate (discards edits)');
  await page.find((n) => n.nodeName === 'H4' && n.textContent.includes('Acceptance criteria'));
  const made = await api.brief(feature.id);
  for (const q of made.questions) await page.find((n) => n.nodeName === 'LI' && n.textContent === q);
  assert.doesNotMatch(page.text(), /An older brief|may not be complete/);

  // Opening a saved brief while editing goes back to the page.
  await page.press('Edit the text');
  await page.press('Open');
  await page.find((n) => n.nodeName === 'ARTICLE');
  assert.equal(page.byId('brief-text'), undefined);
});

for (const setting of ['off', 'failing'] as const) {
  test(`with the setting ${setting}, the brief is the text box it always was`, async (t) => {
    const { project, feature } = await server(t, setting);
    const page = await open(t, project, feature.id);
    await page.press('Generate brief');
    await page.find((n) => n.attributes.id === 'brief-text');
    await page.settle();
    assert.equal(page.article(), undefined);
    assert.ok(!page.all('BUTTON').some((n) => n.textContent === 'Edit the text'));
    assert.equal((await page.find(page.button('Approve this brief'))).attributes.class, buttonClass('primary'));
    assert.equal((await page.find(page.button('Save draft'))).attributes.class, buttonClass());
  });
}
