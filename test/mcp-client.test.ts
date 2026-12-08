import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpClient } from './mcp-client.ts';

test('MCP test client: a call with no reply in time names the tool and how long it waited', async (t) => {
  const { call, kill } = mcpClient({ KAIJU_URL: '', KAIJU_TOKEN: '', KAIJU_CHECK: '' });
  t.after(kill);
  await assert.rejects(call('tools/call', { name: 'kaiju_whoami', arguments: {} }, 0), { message: 'no reply to kaiju_whoami after 0 s' });
  await assert.rejects(call('tools/list', undefined, 0), { message: 'no reply to tools/list after 0 s' });
});
