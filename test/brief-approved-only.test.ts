// A brief never presents unapproved or Claude-written text as yours or as approved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';

function setup() {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  const add = (kind: string, data: Record<string, string>, prov?: Record<string, 'user' | 'ai'>) =>
    store.create({ kind, project_id: pid, data, prov });
  const brief = (id: string) => {
    const all = store.list({ project_id: pid });
    return buildBrief({
      project: store.get(pid), target: store.get(id),
      parts: all.filter((e) => e.kind === 'part'), features: all.filter((e) => e.kind === 'feature'),
      tasks: all.filter((e) => e.kind === 'task'), decisions: all.filter((e) => e.kind === 'decision'), links: store.links(pid),
    }).markdown;
  };
  return { store, pid, add, brief };
}

/** The text of one numbered section. Fails if the section is missing or empty, so no check passes on nothing. */
function section(markdown: string, n: number): string {
  const found = markdown.split(/^(?=## )/m).filter((s) => s.startsWith(`## ${n}. `));
  assert.equal(found.length, 1, `section ${n} is in the brief once`);
  const body = found[0].slice(found[0].indexOf('\n')).split('\n---\n')[0].trim();
  assert.ok(body, `section ${n} is not empty`);
  return body;
}

// ---------- section 6: a component's purpose ----------
function componentBrief(purpose: string, approve: boolean, later?: string) {
  const s = setup();
  const part = s.add('part', { name: 'Mailer', type: 'Plugin', purpose });
  if (approve) s.store.approve(part.id);
  if (later !== undefined) s.store.update(part.id, { data: { purpose: later } });
  const f = s.add('feature', { name: 'Alerts', part_id: part.id });
  s.store.approve(f.id);
  const six = section(s.brief(f.id), 6);
  assert.match(six, /\*\*Mailer\*\* \(Plugin\)/);
  return six;
}

test('brief: the purpose of a component that was never approved is marked as context', () => {
  const six = componentBrief('Sends mail\nand texts', false);
  assert.match(six, /Purpose \(not approved, context only\): Sends mail and texts/);
  assert.equal(six.match(/Sends mail/g)!.length, 1);
});

test('brief: a purpose added after a component was approved without one is marked as context', () => {
  const six = componentBrief('', true, 'Sends mail');
  assert.match(six, /Purpose \(not approved, context only\): Sends mail/);
  assert.equal(six.match(/Sends mail/g)!.length, 1);
});

test('brief: an approved purpose is shown as it was approved, without a label', () => {
  const six = componentBrief('Sends mail', true, 'Sends faxes');
  assert.match(six, /\*\*Mailer\*\* \(Plugin\): Sends mail/);
  assert.doesNotMatch(six, /Sends faxes|not approved/);
});

test('brief: an empty purpose prints nothing', () => {
  assert.equal(componentBrief('', false), '- **Mailer** (Plugin) (not approved, context only)');
  assert.equal(componentBrief('', true), '- **Mailer** (Plugin)');
});

// ---------- section 10: who wrote a task's technical notes ----------
test('brief: technical notes written by Claude are not called yours', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts' });
  s.store.approve(f.id);
  const task = s.add('task', { name: 'Wire it up', feature_id: f.id, technical_notes: 'Use a queue\nand retry' }, { technical_notes: 'ai' });
  for (const id of [f.id, task.id]) {
    const ten = section(s.brief(id), 10);
    assert.match(ten, /Technical notes \(written by Claude, not approved\): Use a queue\n {4}and retry/);
    assert.doesNotMatch(ten, /from the owner/);
  }
  // Once you rewrite them, they are yours.
  s.store.update(task.id, { data: { technical_notes: 'Send at once' } });
  const ten = section(s.brief(task.id), 10);
  assert.match(ten, /Technical notes \(from the owner\): Send at once/);
  assert.doesNotMatch(ten, /written by Claude/);
});

test('brief: technical notes with no recorded writer are yours', () => {
  const s = setup();
  const task = s.add('task', { name: 'Wire it up', technical_notes: 'Use a queue' });
  assert.match(section(s.brief(task.id), 10), /Technical notes \(from the owner\): Use a queue/);
});

// ---------- section 11: acceptance criteria ----------
const FROM_TASK = '**From the task (not approved, context only):**';

test('brief: a task\'s own acceptance lines are listed apart from the approved ones', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts', acceptance: 'Email arrives' });
  s.store.approve(f.id);
  const task = s.add('task', { name: 'Wire it up', feature_id: f.id, acceptance: 'Queue is empty\nNothing is lost' });
  assert.equal(section(s.brief(task.id), 11), `- Email arrives\n\n${FROM_TASK}\n- Queue is empty\n- Nothing is lost`);
  assert.equal(section(s.brief(f.id), 11), '- Email arrives');
});

test('brief: a task\'s acceptance lines are marked as context when nothing is approved', () => {
  const s = setup();
  const task = s.add('task', { name: 'Wire it up', acceptance: 'Queue is empty' });
  assert.equal(section(s.brief(task.id), 11), `${FROM_TASK}\n- Queue is empty`);
});

test('brief: with no acceptance lines at all, it says they were not provided', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts' });
  s.store.approve(f.id);
  const task = s.add('task', { name: 'Wire it up', feature_id: f.id });
  for (const id of [f.id, task.id]) assert.equal(section(s.brief(id), 11), '_Not provided._');
});

// ---------- the approved-only rule ----------
test('brief: sections 1 to 13 hold approved text only, and unconfirmed relationships stay marked', () => {
  const s = setup();
  const featureFields = ['description', 'behavior', 'expected_result', 'requirements', 'acceptance', 'must_not_change', 'testing_plan', 'docs_notes'];
  const projectFields = ['description', 'objectives'];
  const words = (fields: string[], who: string, age: string) => Object.fromEntries(fields.map((k) => [k, `${age} ${who} ${k}`]));

  s.store.update(s.pid, { data: words(projectFields, 'project', 'OLD') });
  s.store.approve(s.pid);
  const f = s.add('feature', { name: 'Alerts', ...words(featureFields, 'feature', 'OLD') });
  s.store.approve(f.id);
  // A finished feature this one needs, whose description appears in "Relevant existing functionality".
  const done = s.add('feature', { name: 'Accounts', description: 'OLD accounts description' });
  s.store.approve(done.id);
  s.store.setStatus(done.id, 'Completed', true);
  s.store.addLink({ project_id: s.pid, from_id: f.id, to_id: done.id, type: 'depends_on', source: 'user', confirmed: true });
  const maybe = s.add('feature', { name: 'Maybe billing' });
  s.store.addLink({ project_id: s.pid, from_id: f.id, to_id: maybe.id, type: 'depends_on', source: 'ai' });

  s.store.update(s.pid, { data: words(projectFields, 'project', 'NEW') });
  s.store.update(f.id, { data: words(featureFields, 'feature', 'NEW') });
  s.store.update(done.id, { data: { description: 'NEW accounts description' } });

  const markdown = s.brief(f.id);
  const sections = Array.from({ length: 13 }, (_, i) => section(markdown, i + 1));
  const instructions = sections.join('\n');
  const expected: [number, string][] = [
    [1, 'OLD project description'], [2, 'OLD project objectives'], [3, 'OLD feature description'],
    [4, 'OLD feature requirements'], [5, 'OLD feature behavior'], [5, 'OLD feature expected_result'],
    [8, 'OLD accounts description'], [9, 'OLD feature must_not_change'], [11, 'OLD feature acceptance'],
    [12, 'OLD feature testing_plan'], [13, 'OLD feature docs_notes'],
  ];
  for (const [n, text] of expected) assert.ok(sections[n - 1].includes(text), `section ${n} holds "${text}"`);
  assert.doesNotMatch(instructions, /NEW/);

  const [confirmed, unconfirmed, ...rest] = sections[6].split('**Not confirmed');
  assert.equal(rest.length, 0);
  assert.match(confirmed, /Accounts/);
  assert.doesNotMatch(confirmed, /Maybe billing/);
  assert.ok(unconfirmed, 'section 7 has a "Not confirmed" list');
  assert.match(unconfirmed, /Maybe billing/);
  assert.equal(markdown.match(/Maybe billing/g)!.length, 1);
});
