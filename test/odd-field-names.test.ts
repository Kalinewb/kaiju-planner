// Field names that every JavaScript object already answers to ("constructor", "toString") are unknown names like any
// other: updating with them must not break the server, and must not change who may edit what.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const ODD = ['constructor', 'toString', 'hasOwnProperty', '__proto__'];

for (const scope of ['drafts', 'manager'] as const) {
  for (const name of ODD) {
    test(`a ${scope} token updating a field named ${name}: the rest is saved and the name is reported`, async () => {
      const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
      const { token } = new ApiTokens(db).create('loop', scope);
      const app = createApp({ store, auth });
      const project_id = store.create({ kind: 'project', data: { name: 'P' } }).id;
      // The owner writes the name; the description is still empty, so a token may fill it.
      const { id } = store.create({ kind: 'feature', project_id, data: { name: 'Export' } });
      const patch = async (data: Record<string, string>) => {
        const r = await app.request(`/api/entities/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ data }) }, { incoming: { socket: { remoteAddress: '127.0.0.1' } } });
        return { status: r.status, body: await r.json() as any };
      };

      // A computed key, so "__proto__" is sent as a name instead of setting the object's prototype.
      const alone = await patch({ [name]: 'x' });
      assert.equal(alone.status, 200, JSON.stringify(alone.body));
      assert.deepEqual(alone.body.ignored_fields.map((f: { field: string }) => f.field), [name]);

      const mixed = await patch({ [name]: 'x', description: 'Save a copy.' });
      assert.equal(mixed.status, 200, JSON.stringify(mixed.body));
      assert.deepEqual(mixed.body.ignored_fields.map((f: { field: string }) => f.field), [name]);
      const saved = store.get(id);
      assert.equal(saved.data.description, 'Save a copy.');
      assert.equal(saved.prov.description, 'ai');
      assert.ok(!Object.hasOwn(saved.data, name), 'nothing is saved under the odd name');
      assert.ok(!Object.hasOwn(saved.prov, name), 'and nothing says who wrote it');

      const refused = await patch({ [name]: 'x', name: 'Renamed' });
      assert.equal(refused.status, 409);
      assert.deepEqual(refused.body.protectedFields, ['name']);
      assert.equal(store.get(id).data.name, 'Export');

      store.approve(id);
      assert.equal((await patch({ [name]: 'x' })).status, 409, 'an approved record stays closed to these tokens');
    });
  }
}
