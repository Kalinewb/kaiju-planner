import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addEach, addMessage } from '../web/src/add-pictures.ts';

const pic = (name: string) => ({ name, type: 'image/png' }) as File;
const looks = readFileSync(new URL('../web/src/looks.tsx', import.meta.url), 'utf8');

/** Adds the pictures the way the Screenshots page does, with an upload that fails for the named files. */
async function run(names: string[], failing: Record<string, string>) {
  const uploaded: string[] = [];
  const r = await addEach(names.map(pic), async (f) => {
    if (failing[f.name]) throw new Error(failing[f.name]);
    uploaded.push(f.name);
  });
  return { r, uploaded, msg: addMessage(r) };
}

test('upload failures: all pictures go in, and the message is the one it always was', async () => {
  const { uploaded, msg } = await run(['a.png', 'b.png', 'c.png'], {});
  assert.deepEqual(uploaded, ['a.png', 'b.png', 'c.png']);
  assert.deepEqual(msg, { text: 'Added 3 pictures.', tone: 'ok' });
  assert.deepEqual(addMessage({ added: 1, failed: [] }), { text: 'Added 1 picture.', tone: 'ok' });
});

test('upload failures: one failure among several does not stop the rest, and the message names it', async () => {
  const { r, uploaded, msg } = await run(['a.png', 'broken.png', 'c.png'], { 'broken.png': 'That picture is too big. Save it as JPEG or make it smaller.' });
  assert.deepEqual(uploaded, ['a.png', 'c.png']);
  assert.equal(r.added, 2);
  assert.deepEqual(r.failed.map((f) => f.name), ['broken.png']);
  assert.equal(msg.tone, 'bad');
  assert.match(msg.text, /^Added 2 of 3 pictures\./);
  assert.match(msg.text, /broken\.png/);
  assert.doesNotMatch(msg.text, /a\.png|c\.png/);
  assert.match(msg.text, /too big/);
  assert.match(msg.text, /Add it again\.$/);
});

test('upload failures: when every picture fails, none is added and every name is listed', async () => {
  const { r, uploaded, msg } = await run(['a.png', 'b.png'], { 'a.png': 'You are offline.', 'b.png': 'You are offline.' });
  assert.deepEqual(uploaded, []);
  assert.equal(r.added, 0);
  assert.equal(msg.tone, 'bad');
  assert.match(msg.text, /^No pictures were added\./);
  assert.match(msg.text, /a\.png, b\.png/);
  assert.equal(msg.text.match(/You are offline\./g)?.length, 1);
  assert.match(msg.text, /Add them again\.$/);
});

test('upload failures: a single picture that fails, and different reasons, are said plainly', async () => {
  assert.match((await run(['x.png'], { 'x.png': 'Nope.' })).msg.text, /^The picture was not added\. This one did not upload: x\.png\. Nope\. Add it again\.$/);
  const { msg } = await run(['a.png', 'b.png', 'c.png'], { 'a.png': 'One reason.', 'c.png': 'Another reason.' });
  assert.match(msg.text, /^Added 1 of 3 pictures\. These did not upload: a\.png, c\.png\. Add them again\.$/);
});

test('upload failures: a failure that is not an Error, or a file with no name, does not break the message', async () => {
  const r = await addEach([pic('')], async () => { throw 'boom'; });
  assert.equal(r.failed.length, 1);
  assert.match(addMessage(r).text, /a picture without a name/);
});

test('upload failures: the Screenshots page uses it and no longer stops at the first failure', () => {
  assert.match(looks, /addEach\(imgs,/);
  assert.match(looks, /addMessage\(r\)/);
});
