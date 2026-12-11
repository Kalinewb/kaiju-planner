// The Chat number in the menu and the words on the Chat page agree: drafts you added yourself are counted and
// explained without naming Claude, and drafts Claude added keep the wording that says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { PLACE_LINKS, needsHint, needsRow, placeLinks } from '../web/src/places.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { MoreLinks, AttentionContext } = await import('../web/src/place-links.tsx');

const PLAIN = PLACE_LINKS.chat[0].hint;
const attn = (o: Record<string, unknown>) => ({ decide: [], drafts: [], retest: [], count: 0, issues_open: 0, ...o }) as never;
/** The Chat page's Needs you box, as the page draws it with these numbers. */
const box = (a: unknown) => renderToStaticMarkup(createElement(AttentionContext.Provider, { value: a as never }, createElement(MemoryRouter, { initialEntries: ['/p/x/chat'] }, createElement(MoreLinks, { pid: 'x', links: PLACE_LINKS.chat, badges: { needs: needsRow(a as never).badge } }))));
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('drafts you added yourself: the box says how many wait for your OK and does not name Claude', () => {
  const a = attn({ count: 3, from_claude: 0, chat_waiting: [] });
  assert.equal(needsHint(a, PLAIN), '3 drafts wait for your OK');
  assert.equal(needsHint(attn({ count: 1, from_claude: 0, chat_waiting: [] }), PLAIN), '1 draft waits for your OK');
  const html = box(a);
  assert.match(text(html), /Needs you 3 drafts wait for your OK 3/);
  assert.match(html, /<span class="[^"]*text-xs[^"]*">3<\/span>/, 'the number is shown');
  assert.doesNotMatch(html, /Claude/);
});

test('the number in the box is part of the Chat number in the menu', () => {
  const a = attn({ count: 3, from_claude: 0, chat_waiting: [{}], issues_open: 0 });
  assert.equal(placeLinks('x', { chat: true }, a, { unread: 2 })[0].badge, 1 + 2 + 3);
  assert.equal(needsRow(a).badge, 3);
  assert.equal(needsRow(attn({ count: 0, from_claude: 0, chat_waiting: [] })).badge, undefined);
  assert.equal(needsRow(null).badge, undefined);
});

test('drafts Claude added keep the Claude wording', () => {
  assert.equal(needsHint(attn({ count: 2, from_claude: 2, chat_waiting: [] }), PLAIN), PLAIN);
  assert.match(PLAIN, /Claude added/);
  assert.match(box(attn({ count: 2, from_claude: 2, chat_waiting: [] })), /Things Claude added, waiting for you to look at them/);
  // A mix says how many are Claude's, and counts all of them.
  assert.equal(needsHint(attn({ count: 4, from_claude: 1, chat_waiting: [] }), PLAIN), '4 drafts wait for your OK. Claude added 1.');
  assert.equal(needsHint(attn({ count: 4, from_claude: 3, chat_waiting: [] }), PLAIN), '4 drafts wait for your OK. Claude added 3.');
  // Nothing known (numbers not loaded, or Chat's counts absent): the plain line stays.
  assert.equal(needsHint(null, PLAIN), PLAIN);
  assert.equal(needsHint(attn({ count: 2 }), PLAIN), PLAIN);
});

test('end to end: only the owner\'s drafts, then a draft from a token', async () => {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const as = (extra: Record<string, string>) => async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(res.ok, `${method} ${path}: ${res.status}`);
    return (await res.json()) as any;
  };
  const owner = as({ cookie });
  await owner('POST', '/api/experimental', { chat: true, four_places: true });
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } })).id;
  await owner('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'My bench' } });
  await owner('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'My pond' } });

  let a = await owner('GET', `/api/projects/${pid}/attention`);
  assert.equal(a.from_claude, 0);
  assert.ok(a.count >= 2);
  assert.equal(needsHint(a, PLAIN), `${a.count} drafts wait for your OK`);
  assert.doesNotMatch(box(a), /Claude/);
  assert.equal(needsRow(a).badge, a.count);

  const token = (await owner('POST', '/api/tokens', { name: 'agent', scope: 'drafts', password: 'correct horse battery' })).token;
  await as({ authorization: `Bearer ${token}` })('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'Their gate' } });
  const before = a.count;
  a = await owner('GET', `/api/projects/${pid}/attention`);
  assert.equal(a.count, before + 1);
  assert.equal(a.from_claude, 1);
  assert.equal(needsHint(a, PLAIN), `${a.count} drafts wait for your OK. Claude added 1.`);
});
