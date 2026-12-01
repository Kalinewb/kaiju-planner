// A brief labels Claude-written and unapproved text, and never prints an internal id.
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
  const brief = (id: string, links = store.links(pid)) => {
    const all = store.list({ project_id: pid });
    return buildBrief({
      project: store.get(pid), target: store.get(id),
      parts: all.filter((e) => e.kind === 'part'), features: all.filter((e) => e.kind === 'feature'),
      tasks: all.filter((e) => e.kind === 'task'), decisions: all.filter((e) => e.kind === 'decision'), links,
    }).markdown;
  };
  return { store, pid, add, brief };
}

function section(markdown: string, n: number): string {
  const found = markdown.split(/^(?=## )/m).filter((s) => s.startsWith(`## ${n}. `));
  assert.equal(found.length, 1, `section ${n} is in the brief once`);
  const body = found[0].slice(found[0].indexOf('\n')).split('\n---\n')[0].trim();
  assert.ok(body, `section ${n} is not empty`);
  return body;
}

test('brief: a task description written by Claude is labelled, one written by the owner is not', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts' });
  s.store.approve(f.id);
  const ai = s.add('task', { name: 'Wire it up', feature_id: f.id, description: 'Send the mail' }, { description: 'ai' });
  const own = s.add('task', { name: 'Test it', feature_id: f.id, description: 'Try it by hand' });
  const ten = section(s.brief(f.id), 10);
  assert.match(ten, /Send the mail \(written by Claude, not approved\)/);
  assert.match(ten, /Try it by hand(\n|$)/);
  assert.doesNotMatch(ten, /Try it by hand \(/);
  assert.ok(ai.id && own.id);
});

test('brief: a component that is not approved is labelled, and an approved one is not', () => {
  const s = setup();
  const draft = s.add('part', { name: 'Mailer', type: 'Plugin' });
  const f = s.add('feature', { name: 'Alerts', part_id: draft.id });
  s.store.approve(f.id);
  assert.equal(section(s.brief(f.id), 6), '- **Mailer** (Plugin) (not approved, context only)');
  s.store.approve(draft.id);
  assert.equal(section(s.brief(f.id), 6), '- **Mailer** (Plugin)');
});

test('brief: an unapproved parent in "Where it sits" is labelled', () => {
  const s = setup();
  const parent = s.add('part', { name: 'Core', type: 'Module' });
  const child = s.add('part', { name: 'Mailer', type: 'Plugin', parent_id: parent.id });
  s.store.approve(child.id);
  const f = s.add('feature', { name: 'Alerts', part_id: child.id });
  s.store.approve(f.id);
  const six = section(s.brief(f.id), 6);
  assert.match(six, /Where it sits: Core \(Module\) > Mailer \(Plugin\) \(not approved, context only\)/);
  assert.doesNotMatch(six.split('\n')[0], /not approved/);
});

test('brief: a confirmed dependency that was deleted shows plain words and no id', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts' });
  s.store.approve(f.id);
  const gone = s.add('feature', { name: 'Old billing' });
  s.store.addLink({ project_id: s.pid, from_id: f.id, to_id: gone.id, type: 'depends_on', source: 'user', confirmed: true });
  const links = s.store.links(s.pid);
  s.store.remove(gone.id, true);
  const md = s.brief(f.id, links);
  assert.match(section(md, 7), /a record that was deleted or is in the Trash/);
  assert.ok(!md.includes(gone.id), 'the deleted record\'s id is not in the brief');
});

test('brief: a Claude suggestion names the field label, not its key', () => {
  const s = setup();
  const f = s.add('feature', { name: 'Alerts', technical_notes: 'Use a queue' }, { technical_notes: 'ai' });
  const md = s.brief(f.id);
  const tail = md.slice(md.indexOf('## Suggestions'));
  assert.match(tail, /AI suggestion for "[^"]+" \(not approved\)/);
  assert.doesNotMatch(tail, /AI suggestion for "technical_notes"/);
});
