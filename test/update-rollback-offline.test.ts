import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// A failed manual update (ct/kaijuplanner.sh) goes back to the previous version from the packages and build kept
// before the update, so it works with no internet: here the package install always fails, also while going back.
// The shell test fakes the engine, git, npm, systemctl and curl (see deploy/test-ct-update.sh, cases 27 to 31).
test('ct/kaijuplanner.sh update: with a package install that always fails, the old version is back, started and answering', () => {
  const r = spawnSync('bash', ['deploy/test-ct-update.sh'], {
    encoding: 'utf8',
    env: { ...process.env, KAIJU_TEST_ONLY: 'offline' },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /27\. the package install always fails/);
  assert.match(r.stdout, /failed: 0/);
});
