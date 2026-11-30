import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The decision logic of the container's auto-update script, with git, npm, curl and systemctl faked.
test('kaiju-autoupdate decision logic (deploy/test-autoupdate.sh)', () => {
  const r = spawnSync('bash', ['deploy/test-autoupdate.sh'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /failed: 0/);
});
