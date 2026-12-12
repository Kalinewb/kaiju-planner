import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// When a manual update (ct/kaijuplanner.sh) cannot put the previous version back, the person is not asked to fill a
// 40-character commit in themselves: the "Go back by hand" steps from the README are printed with it filled in.
// deploy/test-ct-update.sh case 33 runs the script with git, npm, systemctl and curl faked and keeps each output.
const PREVIOUS = '1111111111111111111111111111111111111111';

function readmeSteps(): string[] {
  const readme = readFileSync('README.md', 'utf8');
  const at = readme.indexOf('**Go back by hand** (any commit');
  assert.ok(at >= 0, 'the README has a Go back by hand block');
  const block = /```bash\n([\s\S]*?)```/.exec(readme.slice(at));
  assert.ok(block, 'the Go back by hand block has commands');
  return block[1].trim().split('\n');
}

function run() {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-manual-'));
  const r = spawnSync('bash', ['deploy/test-ct-update.sh'], {
    encoding: 'utf8',
    env: { ...process.env, KAIJU_TEST_ONLY: 'manual', KAIJU_TEST_KEEP_OUT: dir },
  });
  const outputs: Record<string, string> = {};
  for (const f of readdirSync(dir)) outputs[f.replace(/\.txt$/, '')] = readFileSync(join(dir, f), 'utf8');
  rmSync(dir, { recursive: true, force: true });
  return { r, outputs };
}

test('a manual fix is needed: the printed commands are the README steps with the previous commit filled in', () => {
  const { r, outputs } = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /failed: 0/);

  const steps = readmeSteps();
  assert.ok(steps.some((s) => s.includes('<commit>')), 'the README steps have a <commit> to fill in');
  const wanted = steps.map((s) => s.replaceAll('<commit>', PREVIOUS));

  for (const name of ['cannot-put-back', 'cannot-start', 'neither-answers', 'interrupted-no-answer']) {
    const lines = outputs[name].split('\n');
    const at = lines.indexOf(wanted[0]);
    assert.ok(at >= 0, `${name}: the first command is printed on its own line`);
    assert.deepEqual(lines.slice(at, at + wanted.length), wanted, `${name}: every README step, in order, with the commit`);
    assert.ok(!outputs[name].includes('<commit>\n'), `${name}: no <commit> is left for the person to fill in on a command line`);
    assert.match(outputs[name], /needs a manual fix/);
    assert.match(outputs[name], /Go back by hand/);
  }
});

test('no commands are printed when the previous version was put back and answers, or the update worked', () => {
  const { outputs } = run();
  for (const name of ['put-back-works', 'updated']) {
    assert.ok(outputs[name], `${name} was run`);
    assert.doesNotMatch(outputs[name], /reset --hard|npm ci/);
  }
});
