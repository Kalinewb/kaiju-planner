import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpClient } from './mcp-client.ts';

const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

/** A planner that answers everything except picture uploads normally; `onUpload` decides what each upload gets. */
async function upload(t: test.TestContext, names: string[], onUpload: (name: string, res: ServerResponse) => void) {
  const shots: any[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (req.url === '/api/files') return onUpload(String(req.headers['x-filename']), res);
      if (req.method === 'POST' && req.url === '/api/entities') { const e = JSON.parse(body); shots.push(e); return json(res, 200, { title: e.data.name }); }
      json(res, 200, []);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { call, kill } = mcpClient({ KAIJU_URL: url, KAIJU_TOKEN: 'kpt_test' });
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-unreachable-'));
  t.after(() => { kill(); server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const items = names.map((n) => { const path = join(dir, n); writeFileSync(path, 'x'); return { path }; });
  const r = await call('tools/call', { name: 'kaiju_upload_screenshots', arguments: { project_id: 'p', items } });
  assert.ok(!r.result.isError, r.result.content[0].text);
  const result = JSON.parse(r.result.content[0].text);
  return { added: result.added as string[], reasons: result.skipped.map((s: any) => s.reason) as string[], shots, sentence: `Could not reach the planner at ${url}. Check KAIJU_URL and that it is running.` };
}

test('a connection dropped during an upload gives the plain sentence, and the next picture is still added', async (t) => {
  const r = await upload(t, ['lost.png', 'good.png'], (name, res) => {
    if (name === 'lost.png') return void res.socket!.destroy();
    json(res, 200, { id: 'file-1' });
  });
  assert.deepEqual(r.reasons, [r.sentence]);
  assert.deepEqual(r.added, ['good']);
  assert.equal(r.shots.length, 1);
});

test('a connection dropped partway through the answer gives the plain sentence and adds no screenshot', async (t) => {
  const r = await upload(t, ['cut.png'], (_name, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"id":', () => res.socket!.destroy());
  });
  assert.deepEqual(r.reasons, [r.sentence]);
  assert.equal(r.shots.length, 0);
});

test('an upload the planner refuses keeps the planner\'s own message', async (t) => {
  const r = await upload(t, ['refused.png'], (_name, res) => json(res, 400, { error: 'The planner said no.' }));
  assert.deepEqual(r.reasons, ['The planner said no.']);
});

test('a refusal that is not JSON still names the answer', async (t) => {
  const r = await upload(t, ['big.png'], (_name, res) => { res.writeHead(413); res.end('<html>too big</html>'); });
  assert.deepEqual(r.reasons, ['Upload answered 413']);
});
