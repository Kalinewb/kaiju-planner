import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The pictures part of the manual update in ct/kaijuplanner.sh, run with the engine, git, npm, systemctl and runuser
// faked (sections 19-23 of deploy/test-ct-update.sh).
const run = () => spawnSync('bash', ['deploy/test-ct-update.sh'], { encoding: 'utf8', env: { ...process.env, KAIJU_TEST_ONLY: 'pictures' } });

test('the copy before a manual update includes the pictures folder, a link is refused and a failed copy stops the update', () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /19\. the pictures folder is copied/);
  assert.match(r.stdout, /22\. the pictures folder is a link: refused/);
  assert.match(r.stdout, /23\. the pictures cannot be copied: nothing updated/);
  assert.match(r.stdout, /failed: 0/);
  assert.doesNotMatch(r.stdout, /FAIL:/);
});
