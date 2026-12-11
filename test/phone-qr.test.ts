// The app writes its own QR codes (web/src/qr-encode.ts). The proof that they are right is that a QR reader,
// zbarimg, reads back exactly what was put in, from the same path the card draws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeQr, qrPicture } from '../web/src/qr-encode.ts';

const noReader = spawnSync('zbarimg', ['--version']).error ? 'zbarimg (from the zbar package) is not installed, so nothing here can read a QR code' : false;

/** The picture as the card draws it, as a black and white image file (PBM), read back by zbarimg. */
function read(text: string): Buffer {
  const { side, path } = qrPicture(text);
  const dark = new Set([...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`));
  const scale = 4;
  const rows = Array.from({ length: side * scale }, (_, y) => Array.from({ length: side * scale }, (_, x) => (dark.has(`${Math.floor(x / scale)},${Math.floor(y / scale)}`) ? 1 : 0)).join(' '));
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-qr-'));
  try {
    const file = join(dir, 'code.pbm');
    writeFileSync(file, `P1\n${side * scale} ${side * scale}\n${rows.join('\n')}\n`);
    const result = spawnSync('zbarimg', ['--raw', '--quiet', '--oneshot', '-Sbinary', file]);
    assert.equal(result.status, 0, `zbarimg found no code for ${text}`);
    return result.stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const ADDRESSES = [
  'http://a/', // version 1
  'http://192.168.1.20:3210/',
  'https://planner.example.com/',
  `https://${'a-rather-long-name-for-a-planner.'.repeat(3)}example.com/`, // version 7 or higher, with version information
  'https://bücher.example/plänner/✓/', // not ASCII
];

test('phone qr: a QR reader reads back every address exactly', { skip: noReader }, () => {
  assert.ok(encodeQr(ADDRESSES[3]).length >= 45, 'the long address should need version 7 or higher');
  for (const address of ADDRESSES) assert.deepEqual(read(address), Buffer.from(address), address);
});

test('phone qr: the most each version holds can be read back, and one more takes the next version', { skip: noReader }, () => {
  const holds = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]; // bytes at level M, from the standard
  const text = (length: number) => 'http://192.168.1.20:3210/?q=abcdefghij&'.repeat(6).slice(0, length);
  for (const [i, length] of holds.entries()) {
    assert.equal(encodeQr(text(length)).length, 21 + 4 * i, `${length} bytes`);
    assert.deepEqual(read(text(length)), Buffer.from(text(length)), `${length} bytes`);
    if (i + 1 < holds.length) assert.equal(encodeQr(text(length + 1)).length, 25 + 4 * i, `${length + 1} bytes`);
  }
});

test('phone qr: an address too long for version 10 is refused', () => {
  assert.equal(encodeQr('x'.repeat(213)).length, 57);
  assert.throws(() => encodeQr('x'.repeat(214)), /too long/);
  assert.throws(() => encodeQr('é'.repeat(107)), /too long/); // two bytes each
});

test('phone qr: size, finder patterns and a quiet zone of four modules', () => {
  const grid = encodeQr('http://192.168.1.20:3210/');
  assert.equal(grid.length, 25); // version 2
  const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
  for (const [row, col] of [[0, 0], [0, 18], [18, 0]]) assert.deepEqual(finder.map((_, r) => grid[row + r].slice(col, col + 7).map(Number).join('')), finder);
  const picture = qrPicture('http://192.168.1.20:3210/');
  assert.equal(picture.side, 33);
  assert.equal(picture.label, 'QR code for http://192.168.1.20:3210/');
  const at = [...picture.path.matchAll(/M(\d+) (\d+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual([Math.min(...at), Math.max(...at)], [4, 28]);
});

test('phone qr: the drawing for a home address has not changed since a reader last read it', () => {
  const fixture = readFileSync(new URL('./fixtures/phone-qr-home.txt', import.meta.url), 'utf8').trim();
  assert.equal(qrPicture('http://192.168.1.20:3210/').path, fixture);
});
