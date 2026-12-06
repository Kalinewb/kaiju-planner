import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The manual update in ct/kaijuplanner.sh with the engine, git, npm, systemctl and runuser faked (see the shell test).
test('ct/kaijuplanner.sh update: copies as the app user, refuses symlinks (deploy/test-ct-update.sh)', () => {
  const r = spawnSync('bash', ['deploy/test-ct-update.sh'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /failed: 0/);
  assert.match(r.stdout, /slow first health answer/);
});
