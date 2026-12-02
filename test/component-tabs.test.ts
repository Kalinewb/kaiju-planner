import test from 'node:test';
import assert from 'node:assert/strict';
import { componentTabs, type TabKey } from '../web/src/component-tabs.ts';

const ALL: TabKey[] = ['', '/features', '/issues', '/design', '/qa', '/roadmap', '/tasks', '/decisions', '/docs', '/debt'];
const TODAY_ROW = ['', '/features', '/issues', '/design', '/qa', '/roadmap'];
const WORKING = ['/tasks', '/decisions', '/docs', '/debt'];

test('quiet false: today\'s layout for every current page and both moreOpen values', () => {
  for (const current of ALL) for (const moreOpen of [true, false]) for (const c of [0, 5, 'loading', 'failed'] as const) {
    const r = componentTabs({ quiet: false, counts: { design: c, qa: c }, current, moreOpen });
    assert.deepEqual(r.row, TODAY_ROW);
    assert.deepEqual(r.more, moreOpen || WORKING.includes(current) ? WORKING : []);
    assert.equal(r.hiddenCount, 4);
  }
});

const q = (o: Partial<Parameters<typeof componentTabs>[0]> = {}) =>
  componentTabs({ quiet: true, counts: { design: 0, qa: 0 }, current: '', moreOpen: true, ...o });

test('quiet true, empty component: three tabs, seven under More', () => {
  const r = q();
  assert.deepEqual(r.row, ['', '/features', '/issues']);
  assert.deepEqual(r.more, ['/design', '/qa', '/roadmap', ...WORKING]);
  assert.equal(r.hiddenCount, 7);
  assert.deepEqual(q({ moreOpen: false }).more, []);
  assert.equal(q({ moreOpen: false }).hiddenCount, 7);
});

test('quiet true: counts decide Design and Test checklists', () => {
  const d = q({ counts: { design: 2, qa: 0 } });
  assert.deepEqual(d.row, ['', '/features', '/issues', '/design']);
  assert.equal(d.hiddenCount, 6);
  assert.deepEqual(q({ counts: { design: 0, qa: 'failed' } }).row, ['', '/features', '/issues', '/qa']);
  const l = q({ counts: { design: 'loading', qa: 'loading' } });
  assert.deepEqual(l.row, ['', '/features', '/issues']);
  assert.ok(l.more.includes('/design') && l.more.includes('/qa'));
});

test('quiet true: the current page\'s tab is always in the row', () => {
  for (const current of ALL) for (const moreOpen of [true, false]) {
    const r = q({ current, moreOpen });
    assert.ok(r.row.includes(current), current);
    assert.ok(!r.more.includes(current));
    assert.equal(r.hiddenCount, current === '' || current === '/features' || current === '/issues' ? 7 : 6);
  }
  assert.deepEqual(q({ current: '/roadmap', moreOpen: false }).row, ['', '/features', '/issues', '/roadmap']);
  assert.deepEqual(q({ current: '/qa' }).row, ['', '/features', '/issues', '/qa']);
  assert.deepEqual(q({ current: '/design', counts: { design: 0, qa: 3 } }).row, ['', '/features', '/issues', '/design', '/qa']);
});
