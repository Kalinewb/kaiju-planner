import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// Decision logic of deploy/remote-update.sh with git, npm, curl and systemctl faked (see the shell test).
test('remote-update.sh decision logic (deploy/test-remote-update.sh)', () => {
  const r = spawnSync('bash', ['deploy/test-remote-update.sh'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /failed: 0/);
});
