// "Read your plans without a connection": when the saver asks the planner, saves, removes and stops.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import type { PlanCopy } from '../web/src/plan-copies.ts';
import { COPIES, KEEPING } from '../web/src/plan-keys.ts';
import { keepPlans } from '../web/src/plan-saver.ts';

const MINUTE = 60_000;
const START = Date.parse('2026-12-11T14:02:00Z');
const FOUR = ['feature', 'task', 'issue', 'phase'];

/** A device that keeps plans, with two projects on a planner whose answers can be held back or made to fail. */
function setup(t: TestContext, { keeping = true } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: START });
  const store = new Store(openDb(':memory:'));
  const garden = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner' } });
  const shed = store.create({ kind: 'project', data: { name: 'Shed' } });
  store.create({ kind: 'feature', project_id: garden.id, data: { name: 'Seed list' } });

  const kept = new Map<string, string>(keeping ? [[KEEPING, '1']] : []);
  const asked: string[] = [];
  const ctl = { hidden: false, fail: '', gone: [] as string[], hold: '' };
  let release = () => {};
  const before = { localStorage: (globalThis as any).localStorage, document: (globalThis as any).document, fetch: globalThis.fetch };
  const put = (o: Record<string, unknown>) => { for (const [k, value] of Object.entries(o)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true }); };
  put({
    localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } },
    document: { get hidden() { return ctl.hidden; } },
    fetch: async (url: string) => {
      const q = new URL(url, 'http://planner').searchParams; const kind = q.get('kind')!;
      asked.push(kind);
      if (ctl.hold === kind) await new Promise<void>((go) => { release = go; });
      if (ctl.fail === kind) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(store.list({ kind, project_id: q.get('project') ?? undefined }).filter((e) => !ctl.gone.includes(e.id))));
    },
  });
  const stops: (() => void)[] = [];
  t.after(() => { for (const stop of stops) stop(); put(before); });
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done)); };
  return {
    store, garden, shed, kept, ctl, settle,
    /** Opens a project, or a page outside one, and waits for what the saver does. */
    open: async (pid?: string) => { const stop = keepPlans(pid); stops.push(stop); await settle(); return stop; },
    release: async () => { release(); await settle(); },
    pass: async (ms: number) => { t.mock.timers.tick(ms); await settle(); },
    /** What was asked for since the last look. */
    asked: () => asked.splice(0),
    copies: () => JSON.parse(kept.get(COPIES) ?? '[]') as PlanCopy[],
    titles: () => (JSON.parse(kept.get(COPIES) ?? '[]') as PlanCopy[]).map((c) => c.title),
  };
}

test('plan saver: opening a project saves its plan, with the time it was read', async (t) => {
  const d = setup(t);
  await d.open(d.garden.id);
  assert.deepEqual(d.asked(), ['project', ...FOUR]);
  const [c] = d.copies();
  assert.deepEqual([c.project_id, c.title, c.saved_at], [d.garden.id, 'Garden', new Date(START).toISOString()]);
  assert.deepEqual(c.plan.definition.map((x) => x.text), ['A garden planner']);
  assert.equal(c.plan.groups.flatMap((g) => g.rows)[0].name, 'Seed list');
});

test('plan saver: opened again within 10 minutes only the project list is read; after that the plan is saved again', async (t) => {
  const d = setup(t);
  (await d.open(d.garden.id))(); d.asked();
  d.store.create({ kind: 'feature', project_id: d.garden.id, data: { name: 'Pond' } });
  await d.pass(9 * MINUTE);
  (await d.open(d.garden.id))();
  assert.deepEqual(d.asked(), ['project']);
  assert.doesNotMatch(d.kept.get(COPIES)!, /Pond/);
  await d.pass(2 * MINUTE);
  await d.open(d.garden.id);
  assert.deepEqual(d.asked(), ['project', ...FOUR]);
  assert.match(d.kept.get(COPIES)!, /Pond/);
  assert.equal(d.copies().length, 1);
});

test('plan saver: a project left open is saved again every 10 minutes, until it is stopped', async (t) => {
  const d = setup(t);
  const stop = await d.open(d.garden.id); d.asked();
  for (const turn of [1, 2]) {
    await d.pass(10 * MINUTE);
    assert.deepEqual(d.asked(), ['project', ...FOUR], `turn ${turn}`);
    assert.equal(d.copies()[0].saved_at, new Date(START + turn * 10 * MINUTE).toISOString());
  }
  stop();
  await d.pass(30 * MINUTE);
  assert.deepEqual(d.asked(), []);
});

test('plan saver: a device that keeps no plans asks nothing', async (t) => {
  const d = setup(t, { keeping: false });
  await d.open(d.garden.id);
  await d.pass(10 * MINUTE);
  assert.deepEqual(d.asked(), []);
  assert.equal(d.kept.size, 0);
});

test('plan saver: a hidden tab asks nothing, and carries on once it is seen again', async (t) => {
  const d = setup(t);
  d.ctl.hidden = true;
  await d.open(d.garden.id);
  await d.pass(10 * MINUTE);
  assert.deepEqual(d.asked(), []);
  d.ctl.hidden = false;
  await d.pass(10 * MINUTE);
  assert.deepEqual(d.titles(), ['Garden']);
});

test('plan saver: outside a project it asks nothing without copies, and only for the projects with them', async (t) => {
  const d = setup(t);
  (await d.open())();
  assert.deepEqual(d.asked(), []);
  (await d.open(d.garden.id))(); d.asked();
  await d.open();
  assert.deepEqual(d.asked(), ['project']);
  assert.deepEqual(d.titles(), ['Garden']);
});

test('plan saver: a list that fails keeps the earlier copy, and the next turn saves', async (t) => {
  const d = setup(t);
  await d.open(d.garden.id);
  const before = d.kept.get(COPIES);
  for (const kind of ['project', 'issue']) {
    d.ctl.fail = kind;
    await d.pass(10 * MINUTE);
    assert.equal(d.kept.get(COPIES), before, kind);
  }
  d.ctl.fail = '';
  await d.pass(10 * MINUTE);
  assert.notEqual(d.kept.get(COPIES), before);
});

test('plan saver: a project missing from the list loses its copy, and the others stay', async (t) => {
  const d = setup(t);
  (await d.open(d.garden.id))(); (await d.open(d.shed.id))();
  assert.deepEqual(d.titles(), ['Garden', 'Shed']);
  d.ctl.gone = [d.garden.id];
  (await d.open())();
  assert.deepEqual(d.titles(), ['Shed']);
  d.asked();
  await d.open(d.garden.id);
  assert.deepEqual(d.asked(), ['project'], 'a project that is gone is not read');
  assert.deepEqual(d.titles(), ['Shed']);
});

for (const [how, end] of [
  ['stopped', (_: ReturnType<typeof setup>, stop: () => void) => stop()],
  ['told in another tab to stop keeping plans', (d: ReturnType<typeof setup>) => { d.kept.delete(KEEPING); d.kept.delete(COPIES); }],
] as const) {
  test(`plan saver: ${how} while a save is under way, it writes nothing`, async (t) => {
    const d = setup(t);
    d.ctl.hold = 'phase';
    const stop = await d.open(d.garden.id);
    assert.ok(d.asked().includes('phase'), 'the save had begun');
    end(d, stop);
    await d.release();
    assert.equal(d.kept.has(COPIES), false);
  });

  test(`plan saver: ${how} while the projects are read, it removes nothing and asks no more`, async (t) => {
    const d = setup(t);
    (await d.open(d.garden.id))(); d.asked();
    const before = d.kept.get(COPIES)!;
    d.ctl.gone = [d.garden.id]; d.ctl.hold = 'project';
    const stop = await d.open(d.shed.id);
    end(d, stop);
    d.kept.set(COPIES, before);
    await d.release();
    assert.deepEqual(d.asked(), ['project']);
    assert.equal(d.kept.get(COPIES), before);
  });
}
