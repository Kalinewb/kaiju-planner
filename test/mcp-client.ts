// A helper for the connector tests, not a test: starts mcp/server.ts and talks to it over stdin and stdout.
import { spawn } from 'node:child_process';

/**
 * Starts the connector with `env` added to this process's own. call() sends one request and gives back the whole
 * reply message. With no reply it throws 'no reply to <tool> after 30 s', or after the `wait` ms it was given.
 */
export function mcpClient(env: Record<string, string>) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'mcp/server.ts'], { env: { ...process.env, ...env } });
  const lines: any[] = []; let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (message: object) => { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  let n = 0;
  const call = async (method: string, params?: unknown, wait = 30000) => {
    const id = ++n; send({ id, method, params });
    for (let k = 0; k < wait / 25; k++) { const m = lines.find((x) => x.id === id); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error(`no reply to ${(params as { name?: string } | undefined)?.name ?? method} after ${wait / 1000} s`);
  };
  const notify = (method: string) => send({ method });
  const kill = () => { child.kill(); };
  return { call, notify, lines, kill };
}
