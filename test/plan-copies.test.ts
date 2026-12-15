// "Read your plans without a connection": the plans kept on this device, with a storage and a clock made for the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { NO_ROOM, copyCount, lastRefusal, pruneCopies, readCopies, saveCopy, startKeeping, stopKeeping, tooLong } from '../web/src/plan-copies.ts';
import type { PlanCopy } from '../web/src/plan-copies.ts';
import { planDocument } from '../web/src/plan-document.ts';
import type { PlanDocument } from '../web/src/plan-document.ts';
import { COPIES, KEEPING } from '../web/src/plan-keys.ts';

const NOW = Date.parse('2026-12-11T14:02:00Z');
const DAY = 24 * 60 * 60_000;
const now = () => NOW;

/** Storage in memory. `refuse(value)` says whether a write is turned down, as a full device does. */
function fakeStorage(refuse: (value: string, key: string) => boolean = () => false) {
  const kept = new Map<string, string>();
  let writes = 0;
  return {
    kept, writes: () => writes,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => { writes++; if (refuse(v, k)) throw new Error('QuotaExceededError'); kept.set(k, v); },
    removeItem: (k: string) => { writes++; kept.delete(k); },
  };
}
const blocked = { getItem: (): never => { throw new Error('blocked'); }, setItem: (): never => { throw new Error('blocked'); }, removeItem: (): never => { throw new Error('blocked'); } };

const plan = (title: string, text = 'A garden planner'): PlanDocument => ({
  title, dateLine: 'December 11, 2026', approved: true,
  definition: [{ label: 'Vision', text, byClaude: false }],
  groups: [{ title: 'Ideas', count: 1, rows: [{ name: 'Seed list', statusLine: 'Idea', description: '', byClaude: true }] }],
  phases: [{ name: 'First beds', status: 'Not started', dates: 'Mar 1, 2027', byClaude: false }, { name: 'Later', status: 'Not started', byClaude: false }],
});
const copy = (id: string, o: { at?: number; text?: string } = {}): PlanCopy => ({ project_id: id, title: `Plan ${id}`, saved_at: new Date(o.at ?? NOW).toISOString(), plan: plan(`Plan ${id}`, o.text) });
const ids = (s: ReturnType<typeof fakeStorage>) => (JSON.parse(s.kept.get(COPIES) ?? '[]') as PlanCopy[]).map((c) => c.project_id);

test('plan copies: a plan is saved, read back as it was, and replaced by the next save', () => {
  const s = fakeStorage();
  assert.deepEqual(readCopies(s, now), { copies: [], expired: 0 });
  assert.deepEqual(saveCopy(copy('a', { at: NOW - DAY }), s, now), { ok: true });
  saveCopy(copy('b', { at: NOW - 1000 }), s, now);
  assert.deepEqual(readCopies(s, now).copies, [copy('a', { at: NOW - DAY }), copy('b', { at: NOW - 1000 })]);
  saveCopy(copy('a', { text: 'Now with a pond' }), s, now);
  assert.deepEqual(readCopies(s, now).copies, [copy('b', { at: NOW - 1000 }), copy('a', { text: 'Now with a pond' })], 'one copy per project, the newest last');
});

test('plan copies: an 11th project drops the oldest, and saving one of ten again drops none', () => {
  const s = fakeStorage();
  const ten = Array.from({ length: 10 }, (_, i) => `p${i}`);
  for (const id of ten) saveCopy(copy(id), s, now);
  saveCopy(copy('p3'), s, now);
  assert.deepEqual(ids(s).toSorted(), ten);
  saveCopy(copy('p10'), s, now);
  assert.deepEqual(ids(s), ['p1', 'p2', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p3', 'p10']);
});

test('plan copies: a copy over 300,000 characters is refused with its reason, and the earlier one stays', () => {
  const s = fakeStorage();
  const room = 300_000 - JSON.stringify(copy('a', { text: '' })).length;
  assert.deepEqual(saveCopy(copy('a', { text: 'x'.repeat(room) }), s, now), { ok: true });
  assert.equal(lastRefusal(), null);
  const before = s.kept.get(COPIES);
  assert.deepEqual(saveCopy(copy('a', { text: 'x'.repeat(room + 1) }), s, now), { ok: false, message: '“Plan a” is too long to keep on this device' });
  assert.equal(s.kept.get(COPIES), before);
  assert.equal(lastRefusal(), tooLong('Plan a'), 'kept for the Settings card');
  saveCopy(copy('b'), s, now);
  assert.equal(lastRefusal(), null, 'a save that works clears it');
});

test('plan copies: a full device is tried once more without the oldest', () => {
  let full = false;
  const s = fakeStorage(() => { const no = full; full = false; return no; });
  for (const id of ['a', 'b', 'c']) saveCopy(copy(id), s, now);
  full = true;
  assert.deepEqual(saveCopy(copy('d'), s, now), { ok: true });
  assert.deepEqual(ids(s), ['b', 'c', 'd']);
  assert.equal(lastRefusal(), null);
});

test('plan copies: a device that stays full says there is no room, and the earlier copies are still there', () => {
  let full = false;
  const s = fakeStorage(() => full);
  for (const id of ['a', 'b']) saveCopy(copy(id), s, now);
  const before = s.kept.get(COPIES); const writes = s.writes();
  full = true;
  assert.deepEqual(saveCopy(copy('c'), s, now), { ok: false, message: 'This device has no room to keep your plans' });
  assert.equal(s.writes(), writes + 2, 'tried twice, not for ever');
  assert.equal(s.kept.get(COPIES), before);
  assert.equal(lastRefusal(), NO_ROOM);
});

test('plan copies: with no other copy to drop, a full device keeps the project’s earlier copy', () => {
  let full = false;
  const s = fakeStorage(() => full);
  saveCopy(copy('a'), s, now);
  full = true;
  assert.equal(saveCopy(copy('a', { text: 'Longer now' }), s, now).ok, false);
  assert.deepEqual(readCopies(s, now).copies, [copy('a')]);
});

test('plan copies: a damaged list is cleared, and a damaged copy goes without taking the others', () => {
  for (const raw of ['{not json', '"words"', '{"a":1}', 'null', '[]', '[null, 3, {}]']) {
    const s = fakeStorage(); s.kept.set(COPIES, raw);
    assert.deepEqual(readCopies(s, now), { copies: [], expired: 0 }, raw);
    assert.equal(s.kept.has(COPIES), false, raw);
  }
  const good = copy('good');
  const bad: unknown[] = [
    { ...good, project_id: 7 }, { ...good, title: undefined }, { ...good, saved_at: 'yesterday' }, { ...good, plan: null },
    { ...good, plan: { ...good.plan, definition: 'text' } }, { ...good, plan: { ...good.plan, definition: [{ label: 'Vision', text: {} }] } },
    { ...good, plan: { ...good.plan, groups: [{ title: 'Ideas', count: 1 }] } }, { ...good, plan: { ...good.plan, groups: [{ title: 'Ideas', count: 1, rows: [null] }] } },
    { ...good, plan: { ...good.plan, phases: [{ name: 'x', status: 'y', dates: {} }] } },
  ];
  for (const b of bad) {
    const s = fakeStorage(); s.kept.set(COPIES, JSON.stringify([b, good]));
    assert.deepEqual(readCopies(s, now), { copies: [good], expired: 0 }, JSON.stringify(b));
    assert.deepEqual(ids(s), ['good'], 'the damaged one is gone from the device too');
  }
});

test('plan copies: a copy over 14 days old is removed and counted, also one from a clock that was wrong', () => {
  const s = fakeStorage();
  s.kept.set(COPIES, JSON.stringify([copy('old', { at: NOW - 14 * DAY - 1 }), copy('edge', { at: NOW - 14 * DAY }), copy('future', { at: NOW + 15 * DAY })]));
  assert.equal(copyCount(s, now), 1);
  assert.deepEqual(readCopies(s, now), { copies: [copy('edge', { at: NOW - 14 * DAY })], expired: 2 });
  assert.deepEqual(ids(s), ['edge']);
  assert.deepEqual(readCopies(s, () => NOW + 1), { copies: [], expired: 1 });
  assert.equal(s.kept.has(COPIES), false, 'an empty list leaves nothing behind');
});

test('plan copies: pruneCopies removes only the projects that are gone, and writes nothing when none is', () => {
  const s = fakeStorage();
  startKeeping(s);
  for (const id of ['a', 'b', 'c']) saveCopy(copy(id), s, now);
  const writes = s.writes();
  pruneCopies(['c', 'a', 'b', 'new'], s, now);
  assert.equal(s.writes(), writes);
  pruneCopies(['a', 'c'], s, now);
  assert.deepEqual(ids(s), ['a', 'c']);
  pruneCopies([], s, now);
  assert.deepEqual([...s.kept.keys()], [KEEPING], 'the list is gone, the choice stays');
});

test('plan copies: startKeeping stores only the choice, copyCount only counts, stopKeeping removes both', () => {
  const s = fakeStorage();
  s.kept.set('kaiju-theme', 'dark');
  assert.deepEqual(startKeeping(s), { ok: true });
  assert.deepEqual([...s.kept.keys()], ['kaiju-theme', KEEPING]);
  for (const id of ['a', 'b']) saveCopy(copy(id), s, now);
  const writes = s.writes();
  assert.equal(copyCount(s, now), 2);
  assert.equal(s.writes(), writes);
  assert.deepEqual(stopKeeping(s), { ok: true });
  assert.deepEqual([...s.kept.keys()], ['kaiju-theme']);
  assert.equal(copyCount(s, now), 0);
});

test('plan copies: blocked storage never throws', () => {
  assert.deepEqual(readCopies(blocked, now), { copies: [], expired: 0 });
  assert.equal(copyCount(blocked, now), 0);
  pruneCopies([], blocked, now);
  assert.deepEqual(stopKeeping(blocked), { ok: false });
  assert.deepEqual(saveCopy(copy('a'), blocked, now), { ok: false, message: NO_ROOM });
  assert.deepEqual(startKeeping(blocked), { ok: false, message: NO_ROOM });
});

test('plan copies: a saved plan holds no record id except its project', () => {
  const store = new Store(openDb(':memory:'));
  const project = store.create({ kind: 'project', data: { name: 'Garden', vision: 'A garden planner' } });
  const feature = store.create({ kind: 'feature', project_id: project.id, data: { name: 'Seed list' } });
  for (const kind of ['task', 'issue', 'phase'] as const) store.create({ kind, project_id: project.id, data: { name: `A ${kind}`, title: `A ${kind}` } });
  const all = store.list({ project_id: project.id });
  const of = (kind: string) => all.filter((e) => e.kind === kind);
  const s = fakeStorage();
  saveCopy({ project_id: project.id, title: project.title, saved_at: new Date(NOW).toISOString(), plan: planDocument({ project, features: of('feature'), tasks: of('task'), issues: of('issue'), phases: of('phase'), now: new Date(NOW) }) }, s, now);
  const raw = s.kept.get(COPIES)!;
  assert.equal(readCopies(s, now).copies.length, 1, 'a real plan passes the check');
  assert.equal(raw.split(project.id).length - 1, 1, 'the project id once');
  assert.ok(raw.includes('Seed list') && !raw.includes(feature.id));
  for (const e of all) if (e.id !== project.id) assert.ok(!raw.includes(e.id), e.kind);
});
