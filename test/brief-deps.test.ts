// A brief lists what its own feature needs, never the features waiting for it. "related" goes both ways.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { buildBrief } from '../shared/brief.ts';

function setup(type: 'depends_on' | 'related', confirmed: boolean) {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'App' } }).id;
  store.approve(pid);
  const add = (name: string) => {
    const f = store.create({ kind: 'feature', project_id: pid, data: { name, description: 'd', expected_result: 'e', requirements: 'r', acceptance: 'a', testing_plan: 't' } });
    store.approve(f.id);
    return f;
  };
  const pay = add('Pay'), basket = add('Basket');
  // Pay is from_id: with "depends_on", Pay needs Basket.
  store.addLink({ project_id: pid, from_id: pay.id, to_id: basket.id, type, confirmed, source: confirmed ? 'user' : 'ai' });
  const task = store.create({ kind: 'task', project_id: pid, data: { name: 'Build it', feature_id: basket.id } });
  const brief = (id: string) => {
    const all = store.list({ project_id: pid });
    const b = buildBrief({
      project: store.get(pid), target: store.get(id),
      parts: [], features: all.filter((e) => e.kind === 'feature'), tasks: all.filter((e) => e.kind === 'task'),
      decisions: [], links: store.links(pid),
    });
    const [sure, maybe = ''] = b.markdown.split('## 7. Confirmed dependencies')[1].split('## 8.')[0].split('**Not confirmed');
    return { ...b, sure, maybe };
  };
  return { pay, basket, task, brief };
}

for (const confirmed of [true, false]) {
  const word = confirmed ? 'confirmed' : 'possible';
  const listed = (b: { sure: string; maybe: string }) => (confirmed ? b.sure : b.maybe);

  test(`brief: the feature that needs another lists it (${word})`, () => {
    const s = setup('depends_on', confirmed);
    const b = s.brief(s.pay.id);
    assert.match(listed(b), /- Basket/);
    assert.deepEqual(b.questions, confirmed ? ['Confirmed dependency "Basket" is not completed yet (status: Approved).'] : []);
  });

  test(`brief: the needed feature does not list or ask about the one waiting for it (${word})`, () => {
    const s = setup('depends_on', confirmed);
    for (const id of [s.basket.id, s.task.id]) {
      const b = s.brief(id);
      assert.doesNotMatch(b.sure + b.maybe, /Pay/);
      assert.deepEqual(b.questions, []);
    }
  });

  test(`brief: a related feature is listed from either end (${word})`, () => {
    const s = setup('related', confirmed);
    assert.match(listed(s.brief(s.pay.id)), /- Basket/);
    for (const id of [s.basket.id, s.task.id]) assert.match(listed(s.brief(id)), /- Pay/);
  });
}
