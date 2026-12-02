// The Proxmox installer promises things to the rest of the repo: the password-reset command the login screen
// names, the settings the server reads, the paths the updater uses. This reads the script (never runs it)
// and fails when it drifts. Each check has a self-check: a changed copy of the script must fail it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PASSWORD_STEPS } from '../shared/passwordHelp.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const INSTALL = read('install/kaijuplanner-install.sh');
const UPDATER = read('ct/kaijuplanner.sh');
const CREDS = '/root/kaiju-planner.creds';
const WRAPPER = '/usr/local/bin/kaiju-set-password';
const ENV_FILE = '/etc/kaiju-planner.env';
const UNIT = '/etc/systemd/system/kaiju-planner.service';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The text of `cat <<EOT >path ... EOT`. */
function heredoc(script: string, path: string): string {
  const m = new RegExp(`^cat <<'?EOT'? >${escape(path)}\\n([\\s\\S]*?)\\nEOT$`, 'm').exec(script);
  assert.ok(m, `the installer writes ${path} with a here-document`);
  return m[1];
}

/** The mode given by a `chmod` line for the path. */
function chmodOf(script: string, path: string): string {
  const m = new RegExp(`^chmod (\\d+) ${escape(path)}$`, 'm').exec(script);
  assert.ok(m, `the installer sets the mode of ${path}`);
  return m[1];
}

function keys(text: string): string[] {
  return [...text.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
}

/** Every setting name the server code reads. */
function serverReads(): Set<string> {
  const names = new Set<string>();
  for (const file of ['server/index.ts', 'server/cli.ts']) for (const m of read(file).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
  return names;
}

/** What the updater's health_url says for a given env file, by running its own sed lines. */
function healthUrl(envText: string): string {
  const fn = /^health_url\(\) \{\n[\s\S]*?\n\}$/m.exec(UPDATER);
  assert.ok(fn, 'ct/kaijuplanner.sh has health_url');
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-install-'));
  try {
    const file = join(dir, 'kaiju-planner.env');
    writeFileSync(file, `${envText}\n`);
    const env: NodeJS.ProcessEnv = { ...process.env, KAIJU_ENV_FILE: file };
    delete env.KAIJU_HEALTH_URL;
    const r = spawnSync('bash', ['-c', `${fn[0]}\nhealth_url`], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, `health_url ran: ${r.stderr}`);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const updaterDefault = (name: string): string => {
  const m = new RegExp(`\\$\\{${name}:-([^}]+)\\}`).exec(UPDATER);
  assert.ok(m, `ct/kaijuplanner.sh defaults ${name}`);
  return m[1];
};

// --- the checks: each takes the installer text and throws if a promise is broken ---

const checks: Record<string, (script: string) => void> = {
  // (1) the password-reset command
  resetCommand(script) {
    const body = heredoc(script, WRAPPER);
    assert.match(body, /^#!\/usr\/bin\/env bash$/m, 'the command has a shebang');
    assert.equal(chmodOf(script, WRAPPER), '755', 'the command is executable');
    assert.match(body, /^exec runuser -u kaiju -- .*\bserver\/cli\.ts set-password$/m, 'it runs set-password as the service user');
    assert.match(body, /^cd \/opt\/kaiju-planner$/m, 'it runs from the app folder');
    assert.match(body, /\. \/etc\/kaiju-planner\.env/, 'it reads the same settings as the service');
    assert.ok(PASSWORD_STEPS.some((s) => s.command === 'kaiju-set-password'), 'the login help names kaiju-set-password');
    assert.equal(WRAPPER.split('/').pop(), 'kaiju-set-password', 'the installed name is the one the login help names');
  },
  // (2) the settings file
  envFile(script) {
    const text = heredoc(script, ENV_FILE);
    const found = keys(text);
    for (const k of ['PORT', 'HOST', 'KAIJU_DATA', 'KAIJU_SESSION_DAYS']) assert.ok(found.includes(k), `${ENV_FILE} sets ${k}`);
    const reads = serverReads();
    for (const k of found) assert.ok(reads.has(k), `${k} is a setting the server reads`);
    assert.match(text, /^PORT=3210$/m, 'the port is 3210');
    assert.match(script, new RegExp(`^chmod 640 ${escape(ENV_FILE)}$`, 'm'), 'the settings file is not world-readable');
  },
  // (2) the updater finds the port in that file
  healthUrl(script) {
    const text = heredoc(script, ENV_FILE);
    assert.equal(healthUrl(text), 'http://127.0.0.1:3210/api/health', 'the updater checks port 3210 on this machine');
    // Not by accident: 3210 is also the fallback, so change the port and see the updater follow it.
    const moved = text.replace(/^PORT=.*$/m, 'PORT=4999');
    assert.notEqual(moved, text, 'there is a PORT line to change');
    assert.equal(healthUrl(moved), 'http://127.0.0.1:4999/api/health', 'the updater reads the PORT line itself');
  },
  // (3) the service
  service(script) {
    const unit = heredoc(script, UNIT);
    const appDir = updaterDefault('KAIJU_APP_DIR');
    const user = updaterDefault('KAIJU_USER');
    const dataDir = updaterDefault('KAIJU_DATA');
    assert.match(unit, new RegExp(`^ExecStart=\\S*node .*${escape(appDir)}/server/index\\.ts$`, 'm'), 'ExecStart runs server/index.ts in the update script\'s app folder');
    assert.match(unit, new RegExp(`^WorkingDirectory=${escape(appDir)}$`, 'm'), 'the service starts in the app folder');
    assert.match(unit, new RegExp(`^User=${escape(user)}$`, 'm'), 'the service runs as the user the updater uses');
    assert.match(unit, new RegExp(`^EnvironmentFile=${escape(ENV_FILE)}$`, 'm'), 'the service reads the settings file');
    assert.match(script, new RegExp(`useradd .*\\b${escape(user)}$`, 'm'), 'the installer creates that user');
    assert.match(script, new RegExp(`git clone .* ${escape(appDir)}$`, 'm'), 'the app is installed where the updater looks');
    const env = heredoc(script, ENV_FILE);
    assert.match(env, new RegExp(`^KAIJU_DATA=${escape(dataDir)}$`, 'm'), 'KAIJU_DATA is the updater\'s data folder');
    assert.match(script, new RegExp(`^chown ${escape(user)}:${escape(user)} ${escape(dataDir)}$`, 'm'), 'the service user owns the data folder');
  },
  // (4) the saved first password
  credentials(script) {
    assert.equal(chmodOf(script, CREDS), '600', 'only root can read the saved password');
    const block = new RegExp(`^\\{\\n[\\s\\S]*?\\n\\} >${escape(CREDS)}$`, 'm').exec(script);
    assert.ok(block, 'the password is written to the file in one block');
    assert.match(block[0], /Password: \$\{KAIJU_PASSWORD\}/, 'the file holds the password');
    assert.ok(script.indexOf(block[0]) < script.indexOf(`chmod 600 ${CREDS}`), 'the mode is set right after writing');
    // Every other place that uses the password must not print it.
    const rest = script.replace(block[0], '');
    const run = /^runuser -u kaiju -- env [^\n]*KAIJU_NEW_PASSWORD="\$KAIJU_PASSWORD" \\\n[^\n]*server\/cli\.ts set-password( >\/dev\/null)?$/m.exec(rest);
    assert.ok(run, 'the installer sets the first password with the CLI');
    assert.ok(run[1], 'the command output is not shown');
    const others = rest.replace(run[0], '').split('\n').filter((l) => /KAIJU_PASSWORD/.test(l) && !/^KAIJU_PASSWORD="\$\(openssl rand/.test(l) && !/^unset KAIJU_PASSWORD$/.test(l));
    assert.deepEqual(others, [], 'nothing else mentions the password, so it is never printed');
    assert.doesNotMatch(rest, /set -x|bash -x/, 'no shell tracing, which would print the password');
  },
  // (5) the Node version
  nodeVersion(script) {
    const m = /^NODE_VERSION="(\d+)" setup_nodejs$/m.exec(script);
    assert.ok(m, 'the installer sets the Node version');
    const engines = /^>=(\d+)/.exec(JSON.parse(read('package.json')).engines?.node ?? '');
    assert.ok(engines, 'package.json says which Node it needs');
    assert.equal(m[1], engines[1], 'the installer installs the Node that package.json asks for');
    const images = [...read('Dockerfile').matchAll(/^FROM node:(\d+)/gm)].map((x) => x[1]);
    assert.ok(images.length > 0, 'the Dockerfile uses a node image');
    for (const v of images) assert.equal(m[1], v, 'the Dockerfile uses the same Node');
  },
};

for (const [name, check] of Object.entries(checks)) test(`install script: ${name} matches the rest of the repo`, () => check(INSTALL));

// --- self-checks: a changed copy of the installer must fail each check ---

function change(script: string, from: string | RegExp, to: string): string {
  const out = script.replace(from, to);
  assert.notEqual(out, script, `the self-check change applies: ${String(from)}`);
  return out;
}

const breaks: Record<string, Array<[string, (s: string) => string]>> = {
  resetCommand: [
    ['not executable', (s) => change(s, `chmod 755 ${WRAPPER}`, `chmod 644 ${WRAPPER}`)],
    ['renamed', (s) => change(s, /kaiju-set-password/g, 'kaiju-reset-password')],
    ['no longer runs the CLI', (s) => change(s, 'server/cli.ts set-password\nEOT', 'server/cli.ts\nEOT')],
    ['runs as root', (s) => change(s, 'exec runuser -u kaiju --', 'exec')],
  ],
  envFile: [
    ['PORT removed', (s) => change(s, '\nPORT=3210', '')],
    ['HOST removed', (s) => change(s, '\nHOST=0.0.0.0', '')],
    ['sessions removed', (s) => change(s, '\nKAIJU_SESSION_DAYS=14', '')],
    ['data folder removed', (s) => change(s, 'KAIJU_DATA=/var/lib/kaiju-planner\nPORT', 'PORT')],
    ['a setting nobody reads', (s) => change(s, 'KAIJU_SESSION_DAYS=14', 'KAIJU_SESSION_DAYS=14\nKAIJU_SESSIONS=14')],
  ],
  healthUrl: [
    ['port written with spaces', (s) => change(s, 'PORT=3210', 'PORT = 3210')],
    ['other port', (s) => change(s, 'PORT=3210', 'PORT=8080')],
    ['port in a comment', (s) => change(s, '\nPORT=3210', '\n# PORT=3210')],
  ],
  service: [
    ['other script', (s) => change(s, 'server/index.ts\nRestart', 'server/main.ts\nRestart')],
    ['other folder', (s) => change(s, '/opt/kaiju-planner/server/index.ts', '/srv/kaiju/server/index.ts')],
    ['other user', (s) => change(s, 'User=kaiju', 'User=root')],
    ['other data folder', (s) => change(s, 'KAIJU_DATA=/var/lib/kaiju-planner', 'KAIJU_DATA=/data')],
    ['data folder not owned', (s) => change(s, 'chown kaiju:kaiju /var/lib/kaiju-planner', 'chown root:root /var/lib/kaiju-planner')],
  ],
  credentials: [
    ['readable by all', (s) => change(s, `chmod 600 ${CREDS}`, `chmod 644 ${CREDS}`)],
    ['no mode set', (s) => change(s, `chmod 600 ${CREDS}\n`, '')],
    ['password shown in a message', (s) => change(s, 'msg_ok "Configured"', 'msg_ok "Password: ${KAIJU_PASSWORD}"')],
    ['password echoed to the screen', (s) => change(s, 'unset KAIJU_PASSWORD', 'echo "$KAIJU_PASSWORD"\nunset KAIJU_PASSWORD')],
    ['CLI output shown', (s) => change(s, 'set-password >/dev/null', 'set-password')],
  ],
  nodeVersion: [
    ['older Node', (s) => change(s, 'NODE_VERSION="24"', 'NODE_VERSION="22"')],
    ['no version', (s) => change(s, 'NODE_VERSION="24" setup_nodejs', 'setup_nodejs')],
  ],
};

for (const [name, list] of Object.entries(breaks)) {
  for (const [what, mutate] of list) {
    test(`install script self-check: ${name} fails when ${what}`, () => {
      assert.throws(() => checks[name](mutate(INSTALL)));
    });
  }
}

test('install script self-check: every check has a self-check', () => {
  assert.deepEqual(Object.keys(breaks).sort(), Object.keys(checks).sort());
});
