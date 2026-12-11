// What the connector says when a planner request cannot finish: a refused or unknown address, a timeout, a reply cut off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mcpClient } from './mcp-client.ts';

const TOKEN = 'kpt_secret_token_value';
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

/** Runs one tool against `url` (with `extra` environment) and gives the tool's error text, or null when it did not fail. */
async function run(t: test.TestContext, url: string, tool: string, args: object, extra: Record<string, string> = {}) {
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: url, KAIJU_TOKEN: TOKEN, ...extra });
  t.after(() => { kill(); });
  const r = await call('tools/call', { name: tool, arguments: args });
  const text = r.result.content[0].text as string;
  assert.ok(!text.includes(TOKEN), 'the token is never printed');
  return r.result.isError ? text : null;
}
const read = (t: test.TestContext, url: string, extra?: Record<string, string>) => run(t, url, 'kaiju_list_projects', {}, extra);
const write = (t: test.TestContext, url: string, extra?: Record<string, string>) => run(t, url, 'kaiju_add_item', { project_id: 'p', kind: 'task', data: { name: 'x' } }, extra);
const fault = (kind: string) => ({ KAIJU_FAULT: kind, NODE_OPTIONS: '--import ./test/mcp-fetch-fault.ts' });

/** A port nothing listens on. */
async function closedPort() {
  const s = createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as AddressInfo).port; await new Promise((r) => s.close(r)); return port;
}
async function planner(t: test.TestContext, onRequest: (res: ServerResponse) => void) {
  const s = createServer((req, res) => { req.resume(); req.on('end', () => onRequest(res)); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const cutOff = (res: ServerResponse) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' }); res.write('[{"id":', () => res.socket!.destroy()); };

test('a refused address says the address was refused and what to check', async (t) => {
  const url = `http://127.0.0.1:${await closedPort()}`;
  const text = await read(t, url);
  assert.equal(text, `Could not reach the planner at ${url}: that address was refused or does not exist. Check that KAIJU_URL is spelled right and that the planner is running, then try again.`);
});

test('an unknown address says the same, and a write gets no "may be saved" warning because nothing was sent', async (t) => {
  const text = await write(t, 'http://no-such-planner.invalid');
  assert.match(text!, /^Could not reach the planner at http:\/\/no-such-planner\.invalid: that address was refused or does not exist\. Check that KAIJU_URL/);
  assert.doesNotMatch(text!, /already be saved/);
});

test('an address that is not a web address is told apart from a dropped connection', async (t) => {
  const text = await read(t, 'planner.example.com');
  assert.match(text!, /that address was refused or does not exist/);
});

test('a timeout says the planner did not answer in time, for each way Node reports one', async (t) => {
  for (const kind of ['connect-timeout', 'headers-timeout', 'signal-timeout', 'body-timeout']) {
    const text = await read(t, 'http://planner.test', fault(kind));
    assert.equal(text, 'The planner at http://planner.test did not answer in time. It may be busy or the connection slow. Wait a moment and try again.', kind);
  }
});

test('a write that timed out says the change may already be saved', async (t) => {
  for (const kind of ['headers-timeout', 'body-timeout']) {
    const text = await write(t, 'http://planner.test', fault(kind));
    assert.equal(text, 'The planner at http://planner.test did not answer in time. It may be busy or the connection slow. Wait a moment and try again. The change may already be saved, so look in the planner before sending it again.', kind);
  }
});

test('a reply cut off while being read says so, and a write warns that it may be saved', async (t) => {
  const url = await planner(t, cutOff);
  assert.equal(await read(t, url), `The planner at ${url} was reached, but its reply was cut off. The connection may have dropped. Try again in a moment.`);
  assert.equal(await write(t, url), `The planner at ${url} was reached, but its reply was cut off. The connection may have dropped. Try again in a moment. The change may already be saved, so look in the planner before sending it again.`);
});

test('a connection closed before any reply counts as cut off', async (t) => {
  const url = await planner(t, (res) => void res.socket!.destroy());
  assert.match((await read(t, url))!, /was reached, but its reply was cut off/);
});

test('a failure that is none of these keeps the general sentence', async (t) => {
  const text = await read(t, 'http://planner.test', fault('other'));
  assert.equal(text, 'Could not reach the planner at http://planner.test. Check KAIJU_URL and that it is running.');
});

test('the address shown has no password, query or token in it', async (t) => {
  const url = await closedPort();
  const text = await read(t, `http://someone:hunter2@127.0.0.1:${url}/?token=${TOKEN}`);
  assert.ok(text);
  assert.doesNotMatch(text, /hunter2|someone|token=/);
  assert.match(text, new RegExp(`planner at http://127\\.0\\.0\\.1:${url}[:.]`));
});

test('a planner that answers keeps working, and its own refusal is passed on unchanged', async (t) => {
  const url = await planner(t, (res) => json(res, 403, { error: 'The planner said no.' }));
  assert.equal(await read(t, url), 'The planner said no.\n{"error":"The planner said no."}');
});

test('a picture upload that timed out says so and that it may already be saved', async (t) => {
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-errors-')); t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  const path = join(dir, 'a.png'); writeFileSync(path, 'x');
  const { call, kill } = mcpClient({ KAIJU_CHECK: '', KAIJU_URL: 'http://planner.test', KAIJU_TOKEN: TOKEN, ...fault('upload-timeout') }); t.after(() => { kill(); });
  const r = await call('tools/call', { name: 'kaiju_upload_screenshots', arguments: { project_id: 'p', items: [{ path }] } });
  assert.ok(!r.result.isError, r.result.content[0].text);
  assert.equal(JSON.parse(r.result.content[0].text).skipped[0].reason, 'The planner at http://planner.test did not answer in time. It may be busy or the connection slow. Wait a moment and try again. The change may already be saved, so look in the planner before sending it again.');
});
