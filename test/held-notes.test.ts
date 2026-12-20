import test from 'node:test';
import assert from 'node:assert/strict';
import { addNote, alreadyAdded, forgetNotes, markTried, readNotes, removeNote, restoreForgotten, restoreNote, syncDeviceSwitch } from '../web/src/held-notes.ts';

const KEY = 'kaiju-held-notes';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const now = () => NOW;

function fake(failing: string[] = []) {
  const map = new Map<string, string>();
  const run = <T>(call: string, fn: () => T) => { if (failing.includes(call)) throw new Error('blocked'); return fn(); };
  return {
    map,
    failing,
    getItem: (k: string) => run('get', () => map.get(k) ?? null),
    setItem: (k: string, v: string) => run('set', () => { map.set(k, v); }),
    removeItem: (k: string) => run('remove', () => { map.delete(k); }),
  };
}
const texts = (s: ReturnType<typeof fake>) => readNotes(s).notes.map((n) => n.text);
const add = (s: ReturnType<typeof fake>, text: string) => {
  const r = addNote({ text, kind: 'feature' }, s, now);
  assert.ok(r.ok, text);
  return r.note;
};

test('held notes: add, read and remove in order, and Undo puts a note back where it was', () => {
  const s = fake();
  assert.deepEqual(readNotes(s), { ok: true, notes: [] });
  const [, b] = ['a', 'b', 'c'].map((t) => add(s, t));
  assert.deepEqual(texts(s), ['a', 'b', 'c']);
  assert.equal(b.at, '2026-12-10T12:00:00.000Z');
  const r = removeNote(b.id, s);
  assert.ok(r.ok);
  assert.equal(r.index, 1);
  assert.deepEqual(r.note, b);
  assert.deepEqual(texts(s), ['a', 'c']);
  assert.deepEqual(restoreNote(r.note, r.index, s), { ok: true });
  restoreNote(r.note, r.index, s);
  assert.deepEqual(texts(s), ['a', 'b', 'c']);
  assert.deepEqual(removeNote('nothing', s), { ok: false });
});

test('held notes: the text is kept exactly as typed, with its project and component', () => {
  const s = fake();
  const text = `   Ελληνικά 日本語 🌱 ${'x'.repeat(300)}  `;
  const r = addNote({ text, kind: 'issue', project_id: 'p', project_title: 'Garden', part_id: 'c', part_title: 'Gate', tried: 'T' }, s, now);
  assert.ok(r.ok);
  assert.deepEqual(readNotes(s).notes, [r.note]);
  assert.equal(readNotes(s).notes[0].text, text);
});

test('held notes: nothing but spaces is refused, and so is more than 2000 characters', () => {
  const s = fake();
  assert.equal(addNote({ text: ' \n\t ', kind: 'task' }, s, now).ok, false);
  assert.equal(s.map.size, 0);
  add(s, 'y'.repeat(2000));
  const before = s.map.get(KEY);
  assert.deepEqual(addNote({ text: 'y'.repeat(2001), kind: 'task' }, s, now), { ok: false, message: 'This is too long to keep here (more than 2,000 characters). Shorten it, or copy it somewhere else.' });
  assert.equal(s.map.get(KEY), before);
});

test('held notes: at most 50 are kept, and Undo still works after the list has filled up', () => {
  const s = fake();
  for (let i = 0; i < 50; i++) add(s, `n${i}`);
  const r = addNote({ text: 'one more', kind: 'feature' }, s, now);
  assert.ok(!r.ok);
  assert.match(r.message, /50 notes/);
  const gone = removeNote(readNotes(s).notes[0].id, s);
  assert.ok(gone.ok);
  add(s, 'fills it');
  assert.deepEqual(restoreNote(gone.note, gone.index, s), { ok: true });
  assert.equal(readNotes(s).notes.length, 51);
});

test('held notes: broken entries are dropped', () => {
  const s = fake();
  const good = { id: '1', text: 'ok', kind: 'task', at: 'then' };
  s.map.set(KEY, JSON.stringify([null, 5, 'x', good, { id: '2', text: 'no kind', at: 'then' }, { ...good, id: '3', text: '  ' }, { ...good, id: '4', part_id: 7 }]));
  assert.deepEqual(readNotes(s), { ok: true, notes: [good] });
});

test('held notes: a stored value that cannot be read is never written over', () => {
  for (const raw of ['{not json', '{"a":1}', '']) {
    const s = fake(); const session = fake();
    s.map.set(KEY, raw);
    assert.deepEqual(readNotes(s), { ok: false, damaged: true, notes: [] });
    const r = addNote({ text: 'new', kind: 'feature' }, s, now);
    assert.ok(!r.ok);
    assert.match(r.message, /could not be read/);
    assert.deepEqual(removeNote('1', s), { ok: false });
    assert.deepEqual(markTried('1', s, now), { ok: false });
    assert.equal(forgetNotes(s, session).ok, false);
    assert.equal(s.map.get(KEY), raw);
    assert.equal(session.map.size, 0);
  }
});

test('held notes: storage that throws says no and changes nothing', () => {
  const s = fake(); const session = fake();
  const note = add(s, 'kept');
  const before = s.map.get(KEY);
  s.failing.push('set', 'remove');
  const r = addNote({ text: 'new', kind: 'feature' }, s, now);
  assert.ok(!r.ok);
  assert.match(r.message, /could not keep it/);
  assert.deepEqual(removeNote(note.id, s), { ok: false });
  assert.deepEqual(markTried(note.id, s, now), { ok: false });
  assert.deepEqual(forgetNotes(s, session), { ok: false, count: 0 });
  assert.equal(session.map.size, 0);
  assert.equal(s.map.get(KEY), before);
  s.failing.push('get');
  assert.deepEqual(readNotes(s), { ok: false, notes: [] });
  // No storage at all, as in a browser that blocks it.
  assert.deepEqual(readNotes(), { ok: false, notes: [] });
});

test('held notes: ids stay different for 1000 notes in one millisecond, without crypto.randomUUID', (t) => {
  t.mock.method(globalThis.crypto, 'randomUUID', () => { throw new Error('not on plain http'); });
  t.mock.method(Math, 'random', () => 0.5);
  const ids = new Set<string>();
  for (let i = 0; i < 1000; i++) ids.add(add(fake(), 'same').id);
  assert.equal(ids.size, 1000);
});

test('held notes: removing them all can be undone, in order, even twice over', () => {
  const s = fake(); const session = fake();
  add(s, 'a'); add(s, 'b');
  assert.deepEqual(forgetNotes(s, session), { ok: true, count: 2 });
  assert.deepEqual(texts(s), []);
  assert.ok(session.map.has('kaiju-held-notes-removed'));
  add(s, 'c');
  assert.deepEqual(forgetNotes(s, session), { ok: true, count: 1 });
  assert.deepEqual(forgetNotes(s, session), { ok: true, count: 0 });
  add(s, 'd');
  assert.deepEqual(restoreForgotten(s, session), { ok: true, count: 3 });
  assert.deepEqual(texts(s), ['a', 'b', 'c', 'd']);
  assert.equal(session.map.size, 0);
});

test('held notes: a failed Undo of "remove them all" keeps the removed copy', () => {
  const s = fake(); const session = fake();
  add(s, 'a');
  forgetNotes(s, session);
  session.failing.push('remove');
  assert.deepEqual(restoreForgotten(s, session), { ok: false, count: 0 });
  assert.equal(s.map.size, 0);
  assert.equal(session.map.size, 1);
});

test('held notes: only a note that was tried before can already be there', () => {
  const s = fake();
  const note = add(s, '  Water the beds ');
  const tried = '2026-12-10T12:00:00.000Z';
  assert.deepEqual(markTried(note.id, s, now), { ok: true });
  assert.equal(readNotes(s).notes[0].tried, tried);
  const record = (minutes: number, over = {}) => [{ kind: 'feature', title: 'Water the beds', created_at: new Date(NOW + minutes * 60_000).toISOString(), ...over }];
  assert.equal(alreadyAdded(note, undefined, record(-60)), false);
  assert.equal(alreadyAdded(note, tried, record(2)), true);
  assert.equal(alreadyAdded(note, tried, record(-9)), true);
  assert.equal(alreadyAdded(note, tried, record(-11)), false);
  assert.equal(alreadyAdded(note, tried, record(2, { kind: 'task' })), false);
  assert.equal(alreadyAdded(note, tried, record(2, { title: 'Water the lawn' })), false);
});

test('held notes: the device copy of the setting follows what the planner said, and stays when unknown', () => {
  const s = fake();
  syncDeviceSwitch(null, s);
  assert.equal(s.map.size, 0);
  syncDeviceSwitch(true, s);
  assert.equal(s.map.get('kaiju-offline-notes-on'), '1');
  syncDeviceSwitch(null, s);
  assert.equal(s.map.get('kaiju-offline-notes-on'), '1');
  syncDeviceSwitch(false, s);
  assert.equal(s.map.size, 0);
  assert.doesNotThrow(() => { syncDeviceSwitch(true, fake(['set'])); syncDeviceSwitch(false, fake(['remove'])); syncDeviceSwitch(true); });
});

test('held notes: details are kept with the note, word for word', () => {
  const s = fake();
  const r = addNote({ text: 'Spice rack', details: 'Spice rack\n\n  Worth a look\n\nhttps://example.com/rack', kind: 'feature' }, s, now);
  assert.ok(r.ok);
  assert.equal(readNotes(s).notes[0].details, 'Spice rack\n\n  Worth a look\n\nhttps://example.com/rack');
});

test('held notes: a note kept by an older version, with no details, still loads', () => {
  const s = fake();
  s.map.set(KEY, JSON.stringify([{ id: 'old', text: 'Old idea', kind: 'feature', at: '2026-12-01T08:00:00.000Z' }]));
  assert.deepEqual(readNotes(s).notes.map((n) => [n.text, n.details]), [['Old idea', undefined]]);
});

test('held notes: details that are not text drop the note, as any other broken field does', () => {
  const s = fake();
  s.map.set(KEY, JSON.stringify([{ id: 'x', text: 'Bad', kind: 'feature', at: '2026-12-01T08:00:00.000Z', details: 5 }]));
  assert.deepEqual(readNotes(s).notes, []);
});

test('held notes: the name and the details count together toward 2000 characters', () => {
  const s = fake();
  assert.ok(addNote({ text: 'a'.repeat(1000), details: 'b'.repeat(1000), kind: 'feature' }, s, now).ok, '2000 in all is allowed');
  const over = addNote({ text: 'a'.repeat(1000), details: 'b'.repeat(1001), kind: 'feature' }, s, now);
  assert.deepEqual(over, { ok: false, message: 'This is too long to keep here (more than 2,000 characters). Shorten it, or copy it somewhere else.' });
  assert.equal(readNotes(s).notes.length, 1, 'nothing was kept for the long one');
});

test('held notes: details of only spaces or line breaks are not kept', () => {
  const s = fake();
  const r = addNote({ text: 'Spice rack', details: ' \n\n ', kind: 'feature' }, s, now);
  assert.ok(r.ok);
  assert.equal('details' in readNotes(s).notes[0], false);
});
