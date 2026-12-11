// A comment added on screen, and the earlier approved versions read on screen.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const page: any = new FakeNode(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', page); n.nodeValue = text; return n; };
page.querySelectorAll = () => [];
(FakeNode.prototype as any).scrollIntoView = () => {}; // the comment box brings its message into view
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];

/** Draws a screen against `fetcher`. `until` waits for something to be on screen, however long the planner takes. */
async function draw(t: TestContext, screen: ReactElement, fetcher: (path: string, init: RequestInit) => Response) {
  const { createRoot } = await import('react-dom/client');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => fetcher(new URL(url, 'http://planner').pathname, init)) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(screen));
  const all = (): any[] => box.all();
  return {
    all,
    named: (name: string) => all().filter((n) => n.nodeName === name),
    async until(what: string, there: () => boolean) {
      const end = Date.now() + 5000;
      while (!there()) {
        assert.ok(Date.now() < end, `never on screen: ${what}`);
        await act(async () => new Promise<void>((done) => setImmediate(done)));
      }
    },
  };
}

/** The comments of one record, on a faked planner that keeps what is posted to it. */
async function comments(t: TestContext) {
  const path = '/api/entities/f1/comments';
  const row = (id: string, body: string) => ({ id, entity_id: 'f1', author: 'You', body, at: '2026-01-01T00:00:00.000Z' });
  const planner = { refuse: '', rows: [row('c1', 'First thought')], posts: [] as { path: string; body: unknown }[] };
  const { Comments } = await import('../web/src/comments.tsx' as string);
  const screen = await draw(t, createElement(Comments, { entityId: 'f1' }), (asked, init) => {
    if (init.method !== 'POST') return new Response(JSON.stringify(asked === path ? planner.rows : []));
    const sent = JSON.parse(init.body as string);
    planner.posts.push({ path: asked, body: sent });
    if (planner.refuse) return new Response(JSON.stringify({ error: planner.refuse }), { status: 503 });
    const added = row(`c${planner.rows.length + 1}`, sent.body);
    planner.rows = [...planner.rows, added];
    return new Response(JSON.stringify(added));
  });
  const box = () => screen.named('TEXTAREA')[0];
  const button = () => screen.named('BUTTON').find((n) => n.textContent === 'Add comment')!;
  const summary = () => screen.named('SUMMARY')[0].textContent;
  await screen.until('the list', () => summary() === 'Comments (1)');
  return {
    planner,
    path,
    until: screen.until,
    summary,
    box,
    disabled: () => 'disabled' in button().attributes,
    rows: () => screen.named('LI').map((n) => n.textContent),
    alerts: () => screen.all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent),
    async type(text: string) {
      await act(async () => { box().value = text; props(box()).onChange({ target: box() }); });
    },
    async press() {
      assert.equal('disabled' in button().attributes, false, 'a disabled button cannot be pressed');
      await act(async () => { props(button()).onClick({}); });
    },
  };
}

test('Add comment is disabled while the box is empty or holds only spaces', async (t) => {
  const screen = await comments(t);
  assert.equal(screen.disabled(), true);
  await screen.type('   \n  ');
  assert.equal(screen.disabled(), true);
  await screen.type('Hello');
  assert.equal(screen.disabled(), false);
  await screen.type('');
  assert.equal(screen.disabled(), true);
});

test('Add comment sends one POST with the typed text, empties the box and lists the new comment', async (t) => {
  const screen = await comments(t);
  await screen.type('Second thought');
  await screen.press();
  await screen.until('the new count', () => screen.summary() === 'Comments (2)');
  assert.deepEqual(screen.planner.posts, [{ path: screen.path, body: { body: 'Second thought' } }]);
  assert.equal(screen.box().value, '');
  assert.equal(screen.disabled(), true);
  assert.equal(screen.rows().filter((r) => r.includes('Second thought')).length, 1);
  assert.deepEqual(screen.alerts(), []);
});

test('when the planner refuses a comment, it says why, keeps the text and pressing again sends it', async (t) => {
  const screen = await comments(t);
  screen.planner.refuse = 'The planner is busy. Try again in a moment.';
  await screen.type('Second thought');
  await screen.press();
  await screen.until('the message', () => screen.alerts().length > 0 && !screen.disabled());
  assert.deepEqual(screen.alerts(), ['Your comment was not added. Check your connection and try again.']);
  assert.equal(screen.box().value, 'Second thought');
  assert.equal(screen.summary(), 'Comments (1)');

  screen.planner.refuse = '';
  await screen.press();
  await screen.until('the new count', () => screen.summary() === 'Comments (2)');
  const sent = { path: screen.path, body: { body: 'Second thought' } };
  assert.deepEqual(screen.planner.posts, [sent, sent]);
  assert.equal(screen.box().value, '');
  assert.deepEqual(screen.alerts(), []);
});

/** The versions of one feature. The planner has no turned-down edits for it. */
async function versions(t: TestContext, approved_at: string | null, revisions: { id: string; approved_at: string; data: Record<string, string> }[]) {
  const { ApprovedVersions } = await import('../web/src/read-view.tsx' as string);
  const entity = { id: 'f1', kind: 'feature', approved: approved_at ? { name: 'Export' } : null, approved_at, updated_at: '2026-03-01T00:00:00.000Z' };
  return draw(t, createElement(ApprovedVersions, { entity, revisions }), () => new Response('[]'));
}

test('an approved feature shows each earlier version under plain field labels, without empty fields', async (t) => {
  const { fmtDate } = await import('../web/src/ui.tsx' as string);
  const newer = { id: 'r2', approved_at: '2026-02-01T12:00:00.000Z', data: { name: 'Export', expected_result: 'A file is saved.', problem: '' } };
  const older = { id: 'r1', approved_at: '2026-01-01T12:00:00.000Z', data: { name: 'Export draft', behavior: 'Press a button.', users: '' } };
  const screen = await versions(t, '2026-03-01T12:00:00.000Z', [newer, older]);
  await screen.until('the earlier versions', () => screen.named('DETAILS').length === 2);

  assert.equal(screen.named('P')[0].textContent, `Current: approved ${fmtDate('2026-03-01T12:00:00.000Z')}`);
  const earlier = screen.named('DETAILS').map((d) => d.all().filter((n: any) => n.nodeName === 'SUMMARY' || n.nodeName === 'PRE').map((n: any) => n.textContent));
  assert.deepEqual(earlier, [
    [`Earlier: ${fmtDate(newer.approved_at)}`, 'Feature name: Export\n\nExpected result: A file is saved.'],
    [`Earlier: ${fmtDate(older.approved_at)}`, 'Feature name: Export draft\n\nHow you imagine it working: Press a button.'],
  ]);
});

test('a feature never approved says so and lists no versions', async (t) => {
  const screen = await versions(t, null, []);
  await screen.until('the line', () => screen.named('P').length > 0);
  assert.deepEqual(screen.named('P').map((n) => n.textContent), ['Not approved yet.']);
  assert.equal(screen.named('DETAILS').length, 0);
});
