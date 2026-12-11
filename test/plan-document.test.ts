import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KINDS, fieldCategory } from '../shared/schema.ts';
import type { Entity } from '../shared/schema.ts';
import { fmtDay, phaseDates } from '../web/src/dates.ts';
import { planDocument } from '../web/src/plan-document.ts';
import { PROGRESS_GROUPS } from '../web/src/places.ts';

let n = 0;
const entity = (kind: string, status: string, data: Record<string, string>, more: Partial<Entity> = {}): Entity => ({
  id: `fixture-id-${++n}`, project_id: 'fixture-id-project', kind, status, title: data.name ?? '', data, prov: {}, flags: {},
  approved: null, approved_at: null, created_at: '2026-01-01', updated_at: '2026-01-01', ...more,
});
const project = entity('project', 'Planning', { name: 'Recipe box', description: 'Keep recipes', problem: '  ', vision: 'Cook more' }, { id: 'fixture-id-project', prov: { vision: 'ai' } });
const base = { project, features: [], tasks: [], issues: [], phases: [], now: new Date(2026, 11, 11, 12) };

test('plan document: labels come from the schema and empty answers are left out', () => {
  const label = (key: string) => KINDS.project.fields.find((f) => f.key === key)!.label;
  const doc = planDocument(base);
  assert.equal(doc.title, 'Recipe box');
  assert.equal(doc.approved, false);
  assert.deepEqual(doc.definition, [
    { label: label('description'), text: 'Keep recipes', byClaude: false },
    { label: label('vision'), text: 'Cook more', byClaude: true },
  ]);
});

test('plan document: the definition counts as approved only while unchanged, and a name by Claude keeps its mark', () => {
  const data = { name: 'Recipe box' };
  assert.equal(planDocument({ ...base, project: entity('project', 'Planning', data, { approved: data }) }).approved, true);
  assert.equal(planDocument({ ...base, project: entity('project', 'Planning', data, { approved: { name: 'Old' } }) }).approved, false);
  assert.deepEqual(planDocument({ ...base, project: entity('project', 'Planning', data, { prov: { name: 'ai' } }) }).definition,
    [{ label: KINDS.project.fields[0].label, text: 'Recipe box', byClaude: true }]);
});

test('plan document: features are grouped as on Progress, with Done and Not going ahead', () => {
  const features = [...PROGRESS_GROUPS].reverse().map((g) => entity('feature', g.statuses[0], { name: g.title, description: ` About ${g.title} ` }));
  const [doing] = features.slice(-1);
  const issues = [entity('issue', 'Open', { feature_id: doing.id }), entity('issue', 'Verified', { feature_id: doing.id })];
  const doc = planDocument({ ...base, features, issues });
  assert.deepEqual(doc.groups.map((g) => g.title), PROGRESS_GROUPS.map((g) => g.title));
  assert.deepEqual(doc.groups.map((g) => g.count), PROGRESS_GROUPS.map(() => 1));
  assert.deepEqual(doc.groups[0].rows[0], { name: 'Doing now', statusLine: 'Being built · 1 open issue', description: 'About Doing now', byClaude: false });
  assert.deepEqual(doc.groups.slice(-2).map((g) => g.title), ['Done', 'Not going ahead']);
});

test('plan document: only text by Claude that is not approved is marked', () => {
  const data = { name: 'Search', description: 'Find a recipe' };
  const cases: [Partial<Entity>, boolean][] = [
    [{ prov: { description: 'ai' } }, true],
    [{ prov: { name: 'ai' } }, true],
    [{ prov: { description: 'ai' }, approved: data }, false],
    [{ prov: { description: 'user' } }, false],
  ];
  for (const [more, marked] of cases) {
    const f = entity('feature', 'Idea', data, more);
    assert.equal(['name', 'description'].some((k) => fieldCategory(f, k) === 'ai'), marked);
    assert.equal(planDocument({ ...base, features: [f] }).groups[0].rows[0].byClaude, marked);
  }
  const phase = entity('phase', 'Not started', { name: 'First' }, { prov: { name: 'ai', start: 'ai' } });
  assert.equal(planDocument({ ...base, phases: [phase] }).phases[0].byClaude, true);
});

test('plan document: no record id appears anywhere', () => {
  const feature = entity('feature', 'In development', { name: 'Search', part_id: 'fixture-id-part' });
  const phase = entity('phase', 'In progress', { name: 'First', part_id: 'fixture-id-part', start: '2026-03-01' });
  const doc = planDocument({
    ...base, features: [feature], phases: [phase],
    tasks: [entity('task', 'In progress', { name: 'Build', feature_id: feature.id })],
    issues: [entity('issue', 'Open', { name: 'Bug', feature_id: feature.id })],
  });
  assert.deepEqual(doc.phases, [{ name: 'First', status: 'In progress', dates: `${fmtDay('2026-03-01')} → …`, byClaude: false }]);
  assert.doesNotMatch(JSON.stringify(doc), /fixture-id/);
});

test('plan document: the date line is the local day', (t) => {
  const was = process.env.TZ;
  t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
  const now = new Date('2026-12-11T02:00:00Z');
  const day = (d: number) => new Date(2026, 11, d).toLocaleDateString(undefined, { dateStyle: 'long' });
  process.env.TZ = 'America/Los_Angeles';
  assert.equal(planDocument({ ...base, now }).dateLine, day(10));
  process.env.TZ = 'Pacific/Auckland';
  assert.equal(planDocument({ ...base, now }).dateLine, day(11));
});

test('phase dates: only entered dates are shown', () => {
  const x = fmtDay('2026-03-01'), y = fmtDay('2026-04-01');
  assert.equal(phaseDates({}), undefined);
  assert.equal(phaseDates({ start: '', end: '' }), undefined);
  assert.equal(phaseDates({ start: '2026-03-01' }), `${x} → …`);
  assert.equal(phaseDates({ end: '2026-04-01' }), `… → ${y}`);
  assert.equal(phaseDates({ start: '2026-03-01', end: '2026-04-01' }), `${x} → ${y}`);
});

test('phase dates: the Roadmap uses the same helper', () => {
  assert.match(readFileSync(new URL('../web/src/planning.tsx', import.meta.url), 'utf8'), /phaseDates\(p\.data\)/);
});
