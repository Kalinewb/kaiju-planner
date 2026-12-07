import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Auth } from '../server/auth.ts';

const DAY = 86_400_000;
const PASSWORD = 'correct horse battery';

function setup(t: TestContext) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const sessions = () => db.prepare('SELECT token_hash, expires_at FROM sessions ORDER BY expires_at').all();
  return { db, auth: new Auth(db, 14), sessions };
}

test('a new login clears expired sessions and keeps the ones still valid', (t) => {
  const start = Date.UTC(2026, 0, 1);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const { auth, sessions } = setup(t);

  const first = auth.createSession();
  t.mock.timers.setTime(start + 7 * DAY);
  const second = auth.createSession();
  assert.equal(sessions().length, 2);

  t.mock.timers.setTime(start + 15 * DAY); // past the first login's expiry, not the second's
  assert.equal(sessions().length, 2, 'nothing is removed until someone logs in');
  const third = auth.createSession();

  assert.deepEqual(sessions().map((s) => s.expires_at), [start + 21 * DAY, start + 29 * DAY]);
  assert.equal(auth.validSession(first.token), false);
  assert.equal(auth.validSession(second.token), true);
  assert.equal(auth.validSession(third.token), true);
});

test('only a token from a login is a valid session', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { auth } = setup(t);
  const { token } = auth.createSession();

  assert.equal(auth.validSession(undefined), false);
  assert.equal(auth.validSession(''), false);
  assert.equal(auth.validSession('not-a-token'), false);
  assert.equal(auth.validSession(token), true);
});

for (const damaged of ['plain', 'scrypt$', 'scrypt$zz$zz', 'bcrypt$a$b']) {
  test(`a damaged stored password "${damaged}" refuses everyone`, (t) => {
    const { db, auth } = setup(t);
    db.prepare("INSERT INTO settings (key,value) VALUES ('password',?)").run(damaged);

    for (const attempt of ['', 'a', 'zz', damaged, PASSWORD]) {
      assert.equal(auth.check(attempt), false, `password "${attempt}" must be refused`);
    }
    assert.equal(auth.hasPassword(), true);
  });
}

test('a password of 11 characters is refused and changes nothing', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  const { db, auth, sessions } = setup(t);
  const stored = () => db.prepare("SELECT value FROM settings WHERE key='password'").get()?.value;
  auth.setPassword(PASSWORD);
  const { token } = auth.createSession();
  const passwordBefore = stored();
  const sessionsBefore = sessions();
  assert.equal(sessionsBefore.length, 1);

  assert.throws(() => auth.setPassword('a'.repeat(11)), { message: 'Password must be at least 12 characters.' });

  assert.equal(stored(), passwordBefore);
  assert.deepEqual(sessions(), sessionsBefore);
  assert.equal(auth.check(PASSWORD), true);
  assert.equal(auth.validSession(token), true);
});
