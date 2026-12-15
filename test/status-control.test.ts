// The status picker: asks before Completed, says when a change fails, and says why a status is locked.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { HttpError, Store } from '../server/store.ts';
import type { Entity } from '../shared/schema.ts';
import { draw } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const statusFile: string = '../web/src/status.tsx';
const { StatusControl } = await import(statusFile);

const MESSAGE = 'Could not mark "Login" as completed. Check your connection and try again.';

/** A real in-memory planner with one feature called Login (approved or not). */
function setup(approved: boolean, kind = 'feature') {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  let feature = store.create({ kind, project_id: project.id, data: { name: 'Login' } });
  if (approved) feature = store.approve(feature.id);
  return { store, feature };
}

/** Draws the picker. Requests reach the real store; while `broken` is set, every request fails in that way. */
async function show(t: TestContext, { store, feature }: ReturnType<typeof setup>, guard?: (go: () => void) => void, more: Record<string, unknown> = {}) {
  const net = { broken: null as null | 'offline' | 'error', sent: [] as { status: string; confirmed: boolean }[], changed: [] as Entity[] };
  const view = await draw(t, createElement(StatusControl, { entity: feature, onChanged: (e: Entity) => net.changed.push(e), ...(guard ? { guard } : {}), ...more }), () => ({}));
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body));
    assert.equal(url, `/api/entities/${feature.id}/status`);
    net.sent.push({ status: body.status, confirmed: body.confirmed });
    if (net.broken === 'offline') throw new TypeError('fetch failed');
    if (net.broken === 'error') return new Response(JSON.stringify({ error: 'SQLITE_BUSY: database is locked' }), { status: 500 });
    try { return new Response(JSON.stringify(store.setStatus(feature.id, body.status, body.confirmed))); }
    catch (x) { if (x instanceof HttpError) return new Response(JSON.stringify({ error: x.message, ...(x.extra as object | undefined) }), { status: x.status }); throw x; }
  }) as typeof fetch;
  const all = (): any[] => view.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  const select = () => all().find((n) => n.nodeName === 'SELECT');
  return {
    net, store, feature,
    text: () => view.textContent as string,
    alerts: () => all().filter((n) => n.attributes.role === 'alert').map((n) => n.textContent as string),
    select,
    options: () => select().options.map((o: any) => ({ text: o.textContent as string, disabled: !!props(o).disabled })),
    asking: () => all().some((n) => n.nodeName === 'H2' && n.textContent === 'Mark as completed?'),
    async choose(value: string) { await act(async () => { await props(select()).onChange({ target: { value } }); }); await settle(); },
    async press(name: string) {
      const button = all().find((n) => n.nodeName === 'BUTTON' && n.textContent === name);
      assert.ok(button, `no button "${name}"`);
      await act(async () => { await props(button).onClick({}); });
      await settle();
    },
  };
}

test('choosing Completed asks first: the request is not confirmed and nothing changes', async (t) => {
  const v = await show(t, setup(true));
  await v.choose('Completed');
  assert.deepEqual(v.net.sent, [{ status: 'Completed', confirmed: false }]);
  assert.ok(v.asking());
  assert.match(v.text(), /Please confirm that "Login" is really finished/);
  assert.deepEqual(v.net.changed, []);
  assert.deepEqual(v.alerts(), []);
  assert.notEqual(v.store.get(v.feature.id).status, 'Completed');
});

test('Cancel closes the question and sends nothing more', async (t) => {
  const v = await show(t, setup(true));
  await v.choose('Completed');
  await v.press('Cancel');
  assert.equal(v.net.sent.length, 1);
  assert.ok(!v.asking());
  assert.deepEqual(v.net.changed, []);
  assert.notEqual(v.store.get(v.feature.id).status, 'Completed');
});

test('“Yes, it is completed” completes it and closes the question', async (t) => {
  const v = await show(t, setup(true));
  await v.choose('Completed');
  await v.press('Yes, it is completed');
  assert.deepEqual(v.net.sent, [{ status: 'Completed', confirmed: false }, { status: 'Completed', confirmed: true }]);
  assert.ok(!v.asking());
  assert.deepEqual(v.alerts(), []);
  assert.deepEqual(v.net.changed.map((e) => e.status), ['Completed']);
  assert.equal(v.store.get(v.feature.id).status, 'Completed');
});

for (const how of ['offline', 'error'] as const) {
  test(`a failed confirmed request closes the question, says so and keeps the status (${how})`, async (t) => {
    const data = setup(true);
    const before = data.feature.status;
    const v = await show(t, data);
    await v.choose('Completed');
    assert.ok(v.asking());
    v.net.broken = how;
    await v.press('Yes, it is completed');
    assert.deepEqual(v.net.sent.map((s) => s.confirmed), [false, true]);
    assert.ok(!v.asking());
    assert.deepEqual(v.alerts(), [MESSAGE]);
    assert.doesNotMatch(v.text(), /SQLITE|fetch failed/);
    assert.deepEqual(v.net.changed, []);
    assert.equal(v.store.get(v.feature.id).status, before);
  });
}

test('an unapproved feature has the approval-only statuses disabled, marked and explained', async (t) => {
  const v = await show(t, setup(false));
  const options = v.options();
  for (const status of ['Approved', 'Planned', 'In development', 'Testing', 'Completed']) {
    const o = options.find((x: any) => x.text.startsWith(status));
    assert.ok(o, status);
    assert.equal(o.disabled, true, `${status} is disabled`);
    assert.equal(o.text, `${status} (approve first)`);
  }
  assert.ok(options.some((o: any) => !o.disabled), 'the others stay open');
  assert.match(v.text(), /Some statuses unlock once you approve this feature\. Nothing is approved automatically\./);
});

test('an approved feature has nothing locked and no unlock note', async (t) => {
  const v = await show(t, setup(true));
  assert.ok(v.options().every((o: any) => !o.disabled && !o.text.includes('approve first')));
  assert.doesNotMatch(v.text(), /unlock once you approve/);
});

test('a failed ordinary change shows an alert and changes nothing', async (t) => {
  const data = setup(true);
  const before = data.feature.status;
  const v = await show(t, data);
  v.net.broken = 'offline';
  await v.choose('Testing');
  assert.equal(v.net.sent.length, 1);
  assert.equal(v.alerts().length, 1);
  assert.ok(v.alerts()[0].length > 0);
  assert.ok(!v.asking());
  assert.deepEqual(v.net.changed, []);
  assert.equal(v.store.get(v.feature.id).status, before);
});

test('when guard does not call go, no request is sent', async (t) => {
  const v = await show(t, setup(true), () => {});
  await v.choose('Completed');
  assert.deepEqual(v.net.sent, []);
  assert.ok(!v.asking());
  assert.deepEqual(v.alerts(), []);
});

test('on its own the picker is called Status, is never off, and keeps its message under itself', async (t) => {
  const v = await show(t, setup(true));
  assert.equal(v.select().attributes['aria-label'], 'Status');
  assert.equal(v.select().attributes.id, `status-${v.feature.id}`);
  assert.ok(!('disabled' in v.select().attributes));
  v.net.broken = 'offline';
  await v.choose('Testing');
  assert.equal(v.alerts().length, 1);
  assert.ok(!('disabled' in v.select().attributes));
});

test('a page can name the picker, turn it off and show its message somewhere else', async (t) => {
  const said: string[] = [];
  const v = await show(t, setup(true), undefined, { name: 'Status of Login', label: false, disabled: true, onError: (text: string) => said.push(text) });
  assert.equal(v.select().attributes['aria-label'], 'Status of Login');
  assert.ok('disabled' in v.select().attributes);
  await v.choose('Completed');
  assert.deepEqual(said, [''], 'the question is not a failure');
  v.net.broken = 'error';
  await v.press('Yes, it is completed');
  assert.deepEqual(said, ['', '', MESSAGE], 'an earlier message is cleared as each change starts');
  assert.deepEqual(v.alerts(), [], 'and nothing is said twice');
});

test('a page can refuse to send a change, also the confirmed one, and is told whether it was made', async (t) => {
  let refuse = false;
  const made: boolean[] = [];
  const v = await show(t, setup(true), undefined, { request: async (send: () => Promise<boolean>) => { if (!refuse) made.push(await send()); } });
  await v.choose('Completed');
  assert.deepEqual(made, [false]);
  refuse = true;
  await v.press('Yes, it is completed');
  assert.equal(v.net.sent.length, 1);
  assert.ok(v.asking(), 'the question stays until it is answered');
  refuse = false;
  await v.press('Yes, it is completed');
  assert.deepEqual(made, [false, true]);
  assert.equal(v.store.get(v.feature.id).status, 'Completed');
});

test('the Tasks board, the Roadmap and the Features pages have no completed question of their own', () => {
  const read = (file: string) => readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
  for (const file of ['planning.tsx', 'features.tsx']) {
    assert.doesNotMatch(read(file), /Mark [^'"`<]*as completed\?|Yes, (it is )?completed|confirmDone/, file);
    assert.doesNotMatch(read(file), /needsConfirmation/, file);
  }
  const planning = read('planning.tsx');
  assert.match(planning, /import \{ StatusControl \} from '\.\/status\.tsx'/);
  for (const name of ['Move ${t.title}', 'Status of ${p.title}']) assert.ok(planning.split('<StatusControl').slice(1).some((use) => use.slice(0, use.indexOf('/>')).includes(`name={\`${name}\`}`)), name);
});
