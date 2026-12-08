// Revoke (Settings) and Delete (a comment), drawn and pressed: each asks first, sends one request, and when that
// fails says so on screen and keeps what was there.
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
(FakeNode.prototype as any).scrollIntoView = () => {}; // the screens bring their message into view
Object.assign(globalThis, {
  document: page, window: { document: page, HTMLIFrameElement: class {}, isSecureContext: true, addEventListener() {}, removeEventListener() {} },
  location: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' }, IS_REACT_ACT_ENVIRONMENT: true,
});

/** How the planner takes the next delete. */
type Mode = 'ok' | 'refused' | 'lost';

/** Draws a screen with timers held still and a faked planner that holds `rows`, listed at `list`, deleted at `remove/<id>`. */
async function draw<Row extends { id: string }>(t: TestContext, screen: ReactElement, list: string, remove: string, rows: Row[]) {
  const { createRoot } = await import('react-dom/client');
  const planner = { mode: 'ok' as Mode, rows, deletes: [] as string[] };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url, 'http://planner').pathname;
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (init.method === 'DELETE') {
      planner.deletes.push(path);
      if (planner.mode === 'lost') throw new TypeError('fetch failed');
      if (planner.mode === 'refused') return reply({ error: 'The planner is busy.' }, 503);
      planner.rows = planner.rows.filter((r) => `${remove}/${r.id}` !== path);
      return reply({ ok: true, trash_id: 'bin1' });
    }
    if (path === list) return reply(planner.rows);
    if (path === '/api/auth/status') return reply({ passwordSet: true, loggedIn: true, minPassword: 12 });
    if (path === '/api/ai/status') return reply({ enabled: false, hasKey: false, keyHint: '', model: 'm', models: ['m'] });
    if (path === '/api/experimental') return reply({ team_page: false });
    return reply([]);
  }) as typeof fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] }); // list reloads and the undo message wait on timers
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  const pass = (ms = 0) => act(async () => { t.mock.timers.tick(ms); for (let i = 0; i < 8; i++) await new Promise((done) => setImmediate(done)); });
  await act(async () => root.render(screen));
  await pass();
  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const press = async (button: any) => { await act(async () => props(button).onClick({})); await pass(100); };
  const dialogs = () => all().filter((n) => n.attributes.role === 'dialog');
  return {
    planner,
    press,
    asking: () => dialogs().length > 0,
    /** Presses a button of the question on screen. */
    async answer(label: string) {
      assert.equal(dialogs().length, 1, 'one question on screen');
      const button = dialogs()[0].all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === label);
      assert.ok(button, `the question has no ${label} button`);
      await press(button);
    },
    /** The rows of the lists on screen, and the button of the one that says `what`. */
    rows: () => all().filter((n) => n.nodeName === 'LI').map((n) => n.textContent as string),
    button(what: string, label: string) {
      const row = all().find((n) => n.nodeName === 'LI' && n.textContent.includes(what));
      assert.ok(row, `not on screen: ${what}`);
      const button = row.all().find((n: any) => n.nodeName === 'BUTTON' && n.textContent === label);
      assert.ok(button, `no ${label} button beside ${what}`);
      return button;
    },
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
  };
}

const token = (id: string, name: string) => ({ id, name, scope: 'drafts', created_at: '2026-01-01T00:00:00.000Z', last_used: null });
const comment = (id: string, body: string) => ({ id, entity_id: 'f1', author: 'You', body, at: '2026-01-01T00:00:00.000Z' });

const cases = [
  {
    what: 'a token', press: 'Revoke', confirm: 'Revoke', path: '/api/tokens/t2', kept: 'Old laptop', other: 'Desk computer',
    failed: (why: string) => `Could not revoke 'Old laptop'. ${why} Press Revoke to try again.`,
    async open(t: TestContext) {
      const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
      return draw(t, createElement(SettingsPage), '/api/tokens', '/api/tokens', [token('t1', 'Desk computer'), token('t2', 'Old laptop')]);
    },
  },
  {
    what: 'a comment', press: 'Delete', confirm: 'Delete comment', path: '/api/comments/c2', kept: 'Second thought', other: 'First thought',
    failed: (why: string) => `Could not delete the comment. ${why} Press Delete to try again.`,
    async open(t: TestContext) {
      const { Comments } = await import('../web/src/comments.tsx' as string);
      return draw(t, createElement(Comments, { entityId: 'f1' }), '/api/entities/f1/comments', '/api/comments', [comment('c1', 'First thought'), comment('c2', 'Second thought')]);
    },
  },
];

for (const c of cases) {
  const shown = (rows: string[], what: string) => rows.some((r) => r.includes(what));

  test(`${c.what}: it asks first, and Cancel sends nothing`, async (t) => {
    const screen = await c.open(t);
    assert.equal(screen.asking(), false);
    await screen.press(screen.button(c.kept, c.press));
    assert.equal(screen.asking(), true);
    assert.deepEqual(screen.planner.deletes, []);
    await screen.answer('Cancel');
    assert.equal(screen.asking(), false);
    assert.deepEqual(screen.planner.deletes, []);
    assert.ok(shown(screen.rows(), c.kept));
    assert.deepEqual(screen.alerts(), []);
  });

  test(`${c.what}: confirming sends one DELETE for that one, and it leaves the list`, async (t) => {
    const screen = await c.open(t);
    await screen.press(screen.button(c.kept, c.press));
    await screen.answer(c.confirm);
    assert.deepEqual(screen.planner.deletes, [c.path]);
    assert.equal(screen.asking(), false);
    assert.equal(shown(screen.rows(), c.kept), false);
    assert.ok(shown(screen.rows(), c.other));
    assert.deepEqual(screen.alerts(), []);
  });

  for (const [mode, how, why] of [
    ['refused', 'the planner refuses', 'The planner is busy.'],
    ['lost', 'the connection is lost', "Can't reach your planner right now. Check your connection, then try again."],
  ] as const) {
    test(`${c.what}: when ${how}, it says so, keeps it listed and can be tried again`, async (t) => {
      const screen = await c.open(t);
      screen.planner.mode = mode;
      await screen.press(screen.button(c.kept, c.press));
      await screen.answer(c.confirm);
      assert.deepEqual(screen.planner.deletes, [c.path]);
      assert.deepEqual(screen.alerts(), [c.failed(why)]);
      assert.ok(shown(screen.rows(), c.kept));
      screen.planner.mode = 'ok';
      await screen.press(screen.button(c.kept, c.press));
      await screen.answer(c.confirm);
      assert.deepEqual(screen.planner.deletes, [c.path, c.path]);
      assert.deepEqual(screen.alerts(), []);
      assert.equal(shown(screen.rows(), c.kept), false);
    });
  }
}
