/**
 * A small QR code maker for one job: showing a web address of up to 106
 * characters. Byte mode, error correction level L, versions 1 to 5, which
 * all use a single block. Returns rows of dark (true) and light modules.
 */

/** [data bytes, error correction bytes] per version, level L. */
const SIZES = [
  [19, 7],
  [34, 10],
  [55, 15],
  [80, 20],
  [108, 26],
] as const;

// Arithmetic in GF(256) with the QR polynomial.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const times = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function errorBytes(data: number[], count: number): number[] {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= times(g, EXP[i]);
    });
    generator = next;
  }
  const rest = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = rest[i];
    generator.forEach((g, j) => {
      rest[i + j] ^= times(g, lead);
    });
  }
  return rest.slice(data.length);
}

const MASKS: ReadonlyArray<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Lower is easier to read: long runs, solid squares and imbalance cost. */
function penalty(grid: boolean[][]): number {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (let a = 0; a < n; a++) {
    for (const at of [(b: number) => grid[a][b], (b: number) => grid[b][a]]) {
      let run = 1;
      for (let b = 1; b <= n; b++) {
        if (b < n && at(b) === at(b - 1)) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
    }
    for (let b = 0; b < n; b++) {
      if (grid[a][b]) dark += 1;
      if (a > 0 && b > 0) {
        const v = grid[a][b];
        if (v === grid[a - 1][b] && v === grid[a][b - 1] && v === grid[a - 1][b - 1]) score += 3;
      }
    }
  }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

/** Null when the text is too long for the versions above. */
export function qrCode(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  // 4 bits of mode and 8 of length take up a byte and a half.
  const index = SIZES.findIndex(([data]) => bytes.length + 2 <= data);
  if (index === -1) return null;
  const [dataSize, errorSize] = SIZES[index];

  const bits: number[] = [];
  const add = (value: number, count: number): void => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  add(0b0100, 4);
  add(bytes.length, 8);
  for (const byte of bytes) add(byte, 8);
  add(0, Math.min(4, dataSize * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataSize; pad ^= 0xec ^ 0x11) data.push(pad);
  const stream = [...data, ...errorBytes(data, errorSize)].flatMap((byte) =>
    Array.from({ length: 8 }, (_, i) => ((byte >> (7 - i)) & 1) === 1),
  );

  const n = 21 + index * 4;
  const grid = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    grid[r][c] = dark;
    fixed[r][c] = true;
  };
  const square = (row: number, col: number, radius: number, rings: readonly number[]): void => {
    for (let r = -radius; r <= radius; r++) {
      for (let c = -radius; c <= radius; c++) {
        set(row + r, col + c, rings.includes(Math.max(Math.abs(r), Math.abs(c))));
      }
    }
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [r, c] of [
    [3, 3],
    [3, n - 4],
    [n - 4, 3],
  ]) {
    square(r, c, 4, [0, 1, 3]);
  }
  if (index > 0) square(n - 7, n - 7, 2, [0, 2]);

  const format = (mask: number): void => {
    // Level L is 01. Ten check bits, then a fixed pattern on top.
    const value = (0b01 << 3) | mask;
    let rest = value << 10;
    for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0x537 << (i - 10);
    const code = ((value << 10) | rest) ^ 0x5412;
    const bit = (i: number): boolean => ((code >> i) & 1) === 1;
    for (let i = 0; i < 15; i++) {
      // Beside the top-left corner, stepping over the timing lines.
      const along = i < 6 ? i : i < 8 ? i + 1 : 0;
      if (i < 8) set(along, 8, bit(i));
      else set(8, i === 8 ? 7 : 14 - i, bit(i));
      // And once more, split between the other two corners.
      if (i < 8) set(8, n - 1 - i, bit(i));
      else set(n - 15 + i, 8, bit(i));
    }
    set(n - 8, 8, true);
  };
  format(0); // Reserves the places before the data goes in.

  let at = 0;
  const places: Array<[number, number, boolean]> = [];
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = up ? n - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!fixed[r][c]) places.push([r, c, stream[at++] ?? false]);
      }
    }
  }

  let best: { score: number; grid: boolean[][] } | null = null;
  MASKS.forEach((mask, number) => {
    for (const [r, c, dark] of places) grid[r][c] = dark !== mask(r, c);
    format(number);
    const score = penalty(grid);
    if (best === null || score < best.score) best = { score, grid: grid.map((row) => [...row]) };
  });
  return (best as { grid: boolean[][] } | null)?.grid ?? null;
}
