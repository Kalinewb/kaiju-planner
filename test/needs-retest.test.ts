import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const page: string = '../web/src/needs.tsx';
const { RetestList } = await import(page);

const mk = () => { const store = new Store(openDb(':memory:')); const pid = store.create({ kind: 'project', data: { name: 'P' } }).id; return { store, pid }; };

test('retest: only this project\'s issues marked "Fixed (needs retest)" are listed, and they are counted', () => {
  const { store, pid } = mk();
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' } });
  const issue = (name: string, status: string, project_id = pid, part_id = '') => { const i = store.create({ kind: 'issue', project_id, data: { name, part_id } }); store.setStatus(i.id, status); return i; };
  const before = store.attention(pid);
  assert.deepEqual(before.retest, []);
  const fixed = issue('Fixed one', 'Fixed (needs retest)', pid, part.id);
  for (const s of ['Open', 'Confirmed', 'In progress', 'Verified', "Won't fix", 'Duplicate']) issue(s, s);
  const other = store.create({ kind: 'project', data: { name: 'Other' } }).id;
  issue('Elsewhere', 'Fixed (needs retest)', other);
  const a = store.attention(pid);
  assert.deepEqual(a.retest, [{ id: fixed.id, kind: 'issue', title: 'Fixed one', status: 'Fixed (needs retest)', why: 'Marked as fixed, waiting for your retest', part_id: part.id }]);
  assert.deepEqual(a.decide, before.decide);
  assert.deepEqual(a.drafts, before.drafts);
  assert.equal(a.count, a.decide.length + a.drafts.length + 1);
  assert.equal(a.issues_open, 3);
});

test('retest: every token level can read the list, but only the owner and admin or full tokens can set Verified', async () => {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => { const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) }); const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], json: t ? JSON.parse(t) : null }; };
  const cookie = (await call('POST', '/api/auth/login', { password: 'correct horse battery' })).cookie!;
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'P' } })).json.id;
  for (const [scope, allowed] of [['drafts', false], ['manager', false], ['admin', true], ['full', true]] as const) {
    const token = (await owner('POST', '/api/tokens', { name: scope, scope })).json.token;
    const as = (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
    const id = (await owner('POST', '/api/entities', { kind: 'issue', project_id: pid, data: { name: scope } })).json.id;
    await owner('POST', `/api/entities/${id}/status`, { status: 'Fixed (needs retest)' });
    const waiting = async () => (await as('GET', `/api/projects/${pid}/attention`)).json.retest.some((r: { id: string }) => r.id === id);
    assert.equal(await waiting(), true, scope);
    assert.equal((await as('POST', `/api/entities/${id}/status`, { status: 'Verified', note: 'checked it' })).status, allowed ? 200 : 403, scope);
    assert.equal(await waiting(), !allowed, scope);
    if (!allowed) { assert.equal((await owner('POST', `/api/entities/${id}/status`, { status: 'Verified' })).status, 200); assert.equal(await waiting(), false); }
  }
});

const render = (items: unknown[]) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RetestList, { items, to: (d: { id: string }) => `/p/p1/issues?issue=${d.id}`, where: (id: string) => (id ? 'App › Core' : '') })));

test('retest group: explains itself and says when nothing is waiting', () => {
  const html = render([]);
  assert.match(html, /Fixes to retest/);
  assert.match(html, /marked as fixed, but not checked yet/);
  assert.match(html, /Anyone who has tried it can set its status to Verified if it works now, or back to Open if it does not\. Nothing else waits on this\./);
  assert.match(html, /No fixes are waiting for your retest\./);
  assert.ok(!html.includes('<a '));
});

test('retest group: each issue is a finger-sized link that opens it, with no id shown as text', () => {
  const html = render([{ id: 'i1', kind: 'issue', title: 'Crash on start', status: 'Fixed (needs retest)', why: '', part_id: 'c1' }, { id: 'i2', kind: 'issue', title: '', status: 'Fixed (needs retest)', why: '', part_id: '' }]);
  assert.equal(html.match(/<a [^>]*min-h-11/g)?.length, 2);
  assert.match(html, /href="\/p\/p1\/issues\?issue=i1"/);
  assert.match(html, /href="\/p\/p1\/issues\?issue=i2"/);
  const text = html.replace(/<[^>]*>/g, ' ');
  assert.match(text, /Crash on start/); assert.match(text, /App › Core/); assert.match(text, /Untitled/);
  assert.ok(!/\b(i1|i2|c1)\b/.test(text));
  assert.ok(!html.includes('No fixes are waiting'));
});

test('retest group: Needs you shows it, and the Issues page opens the issue a link names', async (t) => {
  const { store, pid } = mk();
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Core' } });
  const issue = (name: string, status: string, part_id: string) => { const i = store.create({ kind: 'issue', project_id: pid, data: { name, part_id } }); store.setStatus(i.id, status); return i; };
  const inPart = issue('Crash on start', 'Fixed (needs retest)', part.id);
  const loose = issue('Typo on login', 'Fixed (needs retest)', '');
  issue('Still broken', 'Open', part.id);
  const { NeedsYou } = await import(page);
  const screen = createElement(MemoryRouter, null, createElement(Routes, null,
    createElement(Route, { element: createElement(Outlet, { context: { project: store.get(pid) } }) }, createElement(Route, { path: '*', element: createElement(NeedsYou) }))));
  const box = await draw(t, screen, (url) => (url.includes('/attention') ? store.attention(pid) : store.list({ project_id: pid, kind: 'part' })));
  const group = box.all().find((n) => n.attributes['aria-labelledby'] === 'retest-heading');
  assert.ok(group, 'Needs you shows the retest group');
  const links = group.all().filter((n) => n.nodeName === 'A');
  assert.deepEqual(links.map((n) => n.attributes.href).sort(), [inPart, loose].map((i) => `/p/${pid}/issues?issue=${i.id}`).sort());
  assert.match(links.find((n) => n.attributes.href.endsWith(inPart.id))!.textContent, /Crash on start.*Core/);
  const src = (f: string) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');
  assert.match(src('issues.tsx'), /search\.get\('issue'\)/);
  assert.match(src('issues.tsx'), /setDrawer\(found\)/);
});
