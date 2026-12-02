import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importChosenFile, importDone, importFailed } from '../web/src/import-message.ts';
import { IMPORT_MAX_BYTES } from '../shared/importLimit.ts';

const fake = (size: number, body = '{}') => {
  const calls = { text: 0, send: 0 };
  return {
    calls,
    file: { size, text: async () => { calls.text++; return body; } },
    send: async () => { calls.send++; return { imported: 3, projects: ['A'] }; },
  };
};

test('a file over the limit is refused without being read or sent', async () => {
  const t = fake(IMPORT_MAX_BYTES + 1);
  const msg = await importChosenFile(t.file, t.send);
  assert.match(msg, /Export one project/);
  assert.match(msg, /nothing was imported/);
  assert.match(msg, /50 MB/);
  assert.equal(t.calls.text, 0);
  assert.equal(t.calls.send, 0);
});

test('a file of exactly the limit is read and sent once', async () => {
  const t = fake(IMPORT_MAX_BYTES);
  const msg = await importChosenFile(t.file, t.send);
  assert.equal(msg, importDone({ imported: 3, projects: ['A'] }));
  assert.equal(t.calls.text, 1);
  assert.equal(t.calls.send, 1);
});

test('a file that is not JSON gets the usual message', async () => {
  const t = fake(10, 'not json');
  const msg = await importChosenFile(t.file, t.send);
  assert.equal(t.calls.send, 0);
  assert.equal(msg, importFailed(new SyntaxError('x')));
});
