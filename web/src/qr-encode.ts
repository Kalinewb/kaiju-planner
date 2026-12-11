// A small QR code writer (ISO/IEC 18004), only as much as "Open on your phone" needs: byte mode, error
// correction level M, versions 1 to 10 (up to 213 bytes). Load it only with import(), through phone-qr.tsx,
// so the first screen does not carry it.

/** Per version from 1: all codewords, error correction codewords per block, blocks, alignment pattern centres. */
const VERSIONS: [total: number, ecc: number, blocks: number, align: number[]][] = [
  [26, 10, 1, []], [44, 16, 1, [6, 18]], [70, 26, 1, [6, 22]], [100, 18, 2, [6, 26]], [134, 24, 2, [6, 30]],
  [172, 16, 4, [6, 34]], [196, 18, 4, [6, 22, 38]], [242, 22, 4, [6, 24, 42]], [292, 22, 5, [6, 26, 46]], [346, 26, 5, [6, 28, 50]],
];
const QUIET = 4; // light modules needed around the code

// Multiplication in GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
function times(a: number, b: number): number {
  let product = 0;
  for (; b; b >>= 1) {
    if (b & 1) product ^= a;
    a <<= 1;
    if (a & 0x100) a ^= 0x11d;
  }
  return product;
}

/** The Reed-Solomon error correction codewords of one block: the remainder after dividing by the generator. */
function correction(data: number[], length: number): number[] {
  let generator = [1]; // highest power first
  for (let i = 0, root = 1; i < length; i++, root = times(root, 2)) {
    generator = [...generator, 0].map((c, j) => c ^ (j ? times(generator[j - 1], root) : 0));
  }
  const rest = new Array<number>(length).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let j = 0; j < length; j++) rest[j] ^= times(generator[j + 1], factor);
  }
  return rest;
}

/** The text as the version's codewords, in the order they are drawn: data and correction, taken in turn from each block. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const [total, ecc, count] = VERSIONS[version - 1];
  const room = total - ecc * count;
  const bits: number[] = [];
  const put = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(0b0100, 4); // byte mode
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, room * 8 - bits.length)); // end marker
  put(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < room; pad ^= 0xec ^ 0x11) data.push(pad);

  // The short blocks come first; the others hold one codeword more.
  const short = Math.floor(room / count), shortBlocks = count - (room % count);
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const length = short + (i < shortBlocks ? 0 : 1);
    blocks.push(data.slice(at, at + length));
    at += length;
  }
  const checks = blocks.map((block) => correction(block, ecc));
  const out: number[] = [];
  for (let i = 0; i <= short; i++) for (const block of blocks) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < ecc; i++) for (const check of checks) out.push(check[i]);
  return out;
}

/** `value` followed by its BCH check bits, as used for the format and version information. */
function bch(value: number, generator: number, checkBits: number): number {
  let rest = value;
  for (let i = 0; i < checkBits; i++) rest = (rest << 1) ^ ((rest >> (checkBits - 1)) * generator);
  return (value << checkBits) | rest;
}

const MASKS: ((row: number, col: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a finished code is to read, by the standard's four rules. The mask with the lowest score is used. */
function penalty(grid: boolean[][]): number {
  const size = grid.length;
  let score = 0, dark = 0;
  const lines = [...grid, ...grid.map((_, c) => grid.map((row) => row[c]))];
  for (const line of lines) {
    // Rows of five or more modules of one colour.
    for (let i = 0, run = 1; i < size; i++, run++) {
      if (line[i] === line[i + 1]) continue;
      if (run >= 5) score += run - 2;
      run = 0;
    }
    // Shapes that look like a finder pattern, with light modules before or after.
    const text = `0000${line.map(Number).join('')}0000`;
    for (const shape of ['10111010000', '00001011101']) {
      for (let at = text.indexOf(shape); at >= 0; at = text.indexOf(shape, at + 1)) score += 40;
    }
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const colour = grid[r][c];
      if (colour) dark++;
      if (r && c && grid[r - 1][c] === colour && grid[r][c - 1] === colour && grid[r - 1][c - 1] === colour) score += 3;
    }
  }
  // How far the share of dark modules is from half, in steps of 5%.
  return score + 10 * Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size));
}

/** The code for a text, as rows of modules (true is dark), without the quiet zone. Throws if the text does not fit. */
export function encodeQr(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = 1 + VERSIONS.findIndex(([total, ecc, blocks], i) => 4 + (i < 9 ? 8 : 16) + 8 * bytes.length <= 8 * (total - ecc * blocks));
  if (!version) throw new Error('The text is too long for a QR code.');
  const size = 17 + 4 * version;
  const grid = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = grid.map((row) => row.slice()); // modules that are part of a pattern, so hold no data
  const set = (r: number, c: number, dark: boolean) => { grid[r][c] = dark; fixed[r][c] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); } // timing lines
  // The three finder patterns, each with its light border.
  for (const [row, col] of [[3, 3], [3, size - 4], [size - 4, 3]]) {
    for (let r = -4; r <= 4; r++) {
      for (let c = -4; c <= 4; c++) {
        const ring = Math.max(Math.abs(r), Math.abs(c));
        if (row + r >= 0 && row + r < size && col + c >= 0 && col + c < size) set(row + r, col + c, ring !== 2 && ring !== 4);
      }
    }
  }
  const [, , , align] = VERSIONS[version - 1];
  const first = align[0], last = align.at(-1);
  for (const row of align) {
    for (const col of align) {
      if ((row === first && (col === first || col === last)) || (row === last && col === first)) continue; // a finder is there
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
  }
  if (version >= 7) {
    const info = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const long = Math.floor(i / 3), across = size - 11 + (i % 3), dark = ((info >> i) & 1) === 1;
      set(long, across, dark);
      set(across, long, dark);
    }
  }
  // The format information (level M is 00, then the mask), written twice.
  const format = (mask: number) => {
    const info = bch(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = ((info >> i) & 1) === 1;
      set(i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, 8, dark);
      set(8, i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, dark);
    }
    set(size - 8, 8, true); // always dark
  };
  format(0); // keeps these places free of data

  // The data goes in two columns at a time, from the right, going up and down in turn.
  const words = codewords(bytes, version);
  let bit = 0, up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5; // the upright timing line
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i;
      for (const col of [right, right - 1]) {
        if (fixed[row][col]) continue;
        grid[row][col] = bit < words.length * 8 && ((words[bit >> 3] >> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
    }
  }

  // Try all eight masks on the data and keep the easiest to read.
  const flip = (mask: number) => {
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!fixed[r][c] && MASKS[mask](r, c)) grid[r][c] = !grid[r][c];
  };
  let best = 0, lowest = Infinity;
  for (let mask = 0; mask < MASKS.length; mask++) {
    flip(mask); format(mask);
    const score = penalty(grid);
    if (score < lowest) { best = mask; lowest = score; }
    flip(mask); // flipping again takes it off
  }
  flip(best); format(best);
  return grid;
}

/** What the card draws: one path for the dark modules, in a square `side` units wide that includes the quiet zone. */
export function qrPicture(address: string): { side: number; path: string; label: string } {
  const grid = encodeQr(address);
  const path = grid.flatMap((row, r) => row.map((dark, c) => (dark ? `M${c + QUIET} ${r + QUIET}h1v1h-1z` : ''))).join('');
  return { side: grid.length + 2 * QUIET, path, label: `QR code for ${address}` };
}
