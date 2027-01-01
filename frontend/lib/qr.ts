export type QrMatrix = {
  size: number;
  modules: boolean[][];
};

export type VersionSpec = {
  version: number;
  size: number;
  totalDataBytes: number;
  numBlocks: number;
  dataPerBlock: number;
  ecPerBlock: number;
  align: number[];
};

// ISO/IEC 18004 Versions 1-6, Error Correction Level M (0b00)
export const VERSION_SPECS: VersionSpec[] = [
  { version: 1, size: 21, totalDataBytes: 16, numBlocks: 1, dataPerBlock: 16, ecPerBlock: 10, align: [] },
  { version: 2, size: 25, totalDataBytes: 28, numBlocks: 1, dataPerBlock: 28, ecPerBlock: 16, align: [6, 18] },
  { version: 3, size: 29, totalDataBytes: 44, numBlocks: 1, dataPerBlock: 44, ecPerBlock: 26, align: [6, 22] },
  { version: 4, size: 33, totalDataBytes: 64, numBlocks: 2, dataPerBlock: 32, ecPerBlock: 18, align: [6, 26] },
  { version: 5, size: 37, totalDataBytes: 86, numBlocks: 2, dataPerBlock: 43, ecPerBlock: 24, align: [6, 30] },
  { version: 6, size: 41, totalDataBytes: 108, numBlocks: 4, dataPerBlock: 27, ecPerBlock: 16, align: [6, 34] },
];

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

export function reedSolomonComputeDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) {
        result[j] ^= result[j + 1];
      }
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

export function reedSolomonComputeRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    for (let i = 0; i < divisor.length; i++) {
      result[i] ^= gfMul(divisor[i], factor);
    }
  }
  return result;
}

function selectVersion(byteLength: number): VersionSpec {
  // Byte mode header: 4-bit mode indicator + 8-bit char count = 12 bits (1.5 bytes)
  // Plus at least 0 padding after rounding up to 2 bytes total overhead.
  const requiredDataBytes = byteLength + 2;
  const spec = VERSION_SPECS.find((item) => item.totalDataBytes >= requiredDataBytes);
  if (!spec) {
    throw new Error(`QR payload too long (${byteLength} bytes; max supported is 106)`);
  }
  return spec;
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit byte count (valid for Versions 1-9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const maxBits = spec.totalDataBytes * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) {
      byte = (byte << 1) | bits[i + j];
    }
    codewords.push(byte);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (codewords.length < spec.totalDataBytes) {
    codewords.push(padBytes[padIdx]);
    padIdx ^= 1;
  }

  return codewords;
}

function addEccAndInterleave(data: number[], spec: VersionSpec): number[] {
  const divisor = reedSolomonComputeDivisor(spec.ecPerBlock);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];

  for (let i = 0; i < spec.numBlocks; i++) {
    const start = i * spec.dataPerBlock;
    const block = data.slice(start, start + spec.dataPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(reedSolomonComputeRemainder(block, divisor));
  }

  const result: number[] = [];
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (const block of dataBlocks) {
      result.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      result.push(ec[i]);
    }
  }
  return result;
}

function createEmptyGrid(size: number): boolean[][] {
  return Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
}

function drawFunctionPatterns(spec: VersionSpec): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const { size, align } = spec;
  const modules = createEmptyGrid(size);
  const isFunction = createEmptyGrid(size);

  const setFn = (row: number, col: number, dark: boolean) => {
    modules[row][col] = dark;
    isFunction[row][col] = true;
  };

  // Timing patterns
  for (let i = 0; i < size; i++) {
    const dark = i % 2 === 0;
    setFn(6, i, dark);
    setFn(i, 6, dark);
  }

  // Finder patterns + 1-module separators
  const drawFinder = (centerRow: number, centerCol: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const r = centerRow + dy;
        const c = centerCol + dx;
        if (r >= 0 && r < size && c >= 0 && c < size) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(r, c, dist !== 2 && dist !== 4);
        }
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(3, size - 4);
  drawFinder(size - 4, 3);

  // Alignment patterns (skipping corners overlapping finder patterns)
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (isCorner) continue;

      const centerR = align[i];
      const centerC = align[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(centerR + dy, centerC + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas (will be overwritten with real bits after masking)
  for (let i = 0; i <= 5; i++) setFn(i, 8, false);
  setFn(7, 8, false);
  setFn(8, 8, false);
  setFn(8, 7, false);
  for (let i = 0; i <= 5; i++) setFn(8, i, false);
  for (let i = 0; i < 8; i++) setFn(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) setFn(size - 1 - i, 8, false);

  // Fixed dark module
  setFn(size - 8, 8, true);

  return { modules, isFunction };
}

function drawFormatBits(modules: boolean[][], size: number, mask: number): void {
  // ECC Level M = 0b00
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number) => ((bits >>> i) & 1) !== 0;

  // Copy 1 (around top-left finder)
  for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
  modules[7][8] = bit(6);
  modules[8][8] = bit(7);
  modules[8][7] = bit(8);
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);

  // Copy 2 (top-right row 8 & bottom-left col 8)
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bit(i);

  // Fixed dark module
  modules[size - 8][8] = true;
}

function drawCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  codewords: number[],
): void {
  const size = modules.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFunction[row][col] && bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3];
          modules[row][col] = ((byte >>> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex++;
        }
      }
    }
  }
}

export function shouldInvertMask(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(
  modules: boolean[][],
  isFunction: boolean[][],
  mask: number,
): boolean[][] {
  return modules.map((rowData, r) =>
    rowData.map((dark, c) =>
      isFunction[r][c] ? dark : shouldInvertMask(mask, r, c) ? !dark : dark,
    ),
  );
}

function computePenalty(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;

  // Rule N1 & N3 on rows and columns
  const scoreLine = (get: (i: number) => boolean) => {
    let runColor = get(0);
    let runLen = 1;
    for (let i = 1; i < size; i++) {
      const dark = get(i);
      if (dark === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = dark;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);

    for (let i = 0; i <= size - 11; i++) {
      const p1 =
        get(i) &&
        !get(i + 1) &&
        get(i + 2) &&
        get(i + 3) &&
        get(i + 4) &&
        !get(i + 5) &&
        get(i + 6) &&
        !get(i + 7) &&
        !get(i + 8) &&
        !get(i + 9) &&
        !get(i + 10);
      const p2 =
        !get(i) &&
        !get(i + 1) &&
        !get(i + 2) &&
        !get(i + 3) &&
        get(i + 4) &&
        !get(i + 5) &&
        get(i + 6) &&
        get(i + 7) &&
        get(i + 8) &&
        !get(i + 9) &&
        get(i + 10);
      if (p1 || p2) score += 40;
    }
  };

  for (let r = 0; r < size; r++) {
    scoreLine((c) => modules[r][c]);
  }
  for (let c = 0; c < size; c++) {
    scoreLine((r) => modules[r][c]);
  }

  // Rule N2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c];
      if (
        color === modules[r][c + 1] &&
        color === modules[r + 1][c] &&
        color === modules[r + 1][c + 1]
      ) {
        score += 3;
      }
    }
  }

  // Rule N4: balance of dark vs light modules
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) darkCount++;
    }
  }
  const total = size * size;
  const k = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1;
  score += Math.max(0, k) * 10;

  return score;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const allCodewords = addEccAndInterleave(dataCodewords, spec);

  const { modules: baseModules, isFunction } = drawFunctionPatterns(spec);
  drawCodewords(baseModules, isFunction, allCodewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(baseModules, isFunction, mask);
    drawFormatBits(candidate, spec.size, mask);
    const penalty = computePenalty(candidate);
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  drawFormatBits(bestModules, spec.size, bestMask);
  return { size: spec.size, modules: bestModules };
}

export function drawQrToCanvas(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  sizePx: number,
  quietZone = 4,
): void {
  const { size, modules } = encodeQrMatrix(text);
  const totalModules = size + quietZone * 2;
  const modulePx = Math.max(1, Math.floor(sizePx / totalModules));
  const qrPixelSize = size * modulePx;
  const offsetX = Math.floor(x + (sizePx - qrPixelSize) / 2);
  const offsetY = Math.floor(y + (sizePx - qrPixelSize) / 2);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, sizePx, sizePx);

  ctx.fillStyle = '#0f172a';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        ctx.fillRect(offsetX + c * modulePx, offsetY + r * modulePx, modulePx, modulePx);
      }
    }
  }
}
