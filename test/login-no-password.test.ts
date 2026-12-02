// With no password set, the login screen and the start-up warning name the right command for each install.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PASSWORD_ASK, PASSWORD_HELP_TEXT, PASSWORD_STEPS } from '../shared/passwordHelp.ts';

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');

test('the shared wording names the Proxmox and the app-folder commands', () => {
  const commands = PASSWORD_STEPS.map((s) => s.command);
  assert.ok(commands.includes('kaiju-set-password'));
  assert.ok(commands.includes('npm run set-password'));
  assert.match(PASSWORD_STEPS[0].when, /Proxmox/);
  assert.match(PASSWORD_ASK, /Ask whoever set up the planner/i);
  for (const c of commands) assert.ok(PASSWORD_HELP_TEXT.includes(c), `${c} is in the start-up text`);
});

test('the login screen and the start-up warning use the constant, not their own wording', () => {
  const app = read('../web/src/App.tsx');
  const index = read('../server/index.ts');
  assert.match(app, /shared\/passwordHelp\.ts/);
  assert.match(app, /PASSWORD_STEPS/);
  assert.match(index, /shared\/passwordHelp\.ts/);
  assert.match(index, /PASSWORD_HELP_TEXT/);
  assert.match(index, /No password is set yet\./);
  for (const src of [app, index]) assert.ok(!src.includes('npm run set-password in the app folder'));
  assert.ok(!app.includes('>npm run set-password<') && !app.includes('>kaiju-set-password<'), 'the screen does not hard-code a command');
});

test('every command the constant names is in the README', () => {
  const readme = read('../README.md');
  for (const s of PASSWORD_STEPS) assert.ok(readme.includes(s.command), `README mentions ${s.command}`);
});
