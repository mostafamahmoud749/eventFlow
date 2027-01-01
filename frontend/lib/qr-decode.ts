import {
  VERSION_SPECS,
  reedSolomonComputeDivisor,
  reedSolomonComputeRemainder,
  shouldInvertMask,
  type VersionSpec,
} from '@/lib/qr';

export type RgbaImageLike = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

type FinderCluster = {
  x: number;
  y: number;
  moduleSize: number;
  count: number;
};

// Precomputed valid 15-bit BCH(15,5) format info codewords masked with 0x5412.
const VALID_FORMAT_BITS: number[] = Array.from({ length: 32 }, (_, data) => {
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  return ((data << 10) | rem) ^ 0x5412;
});

const COPY1_COORDS: [number, number][] = [
  [0, 8],
  [1, 8],
  [2, 8],
  [3, 8],
  [4, 8],
  [5, 8],
  [7, 8],
  [8, 8],
  [8, 7],
  [8, 5],
  [8, 4],
  [8, 3],
  [8, 2],
  [8, 1],
  [8, 0],
];

function computeLuminance(image: RgbaImageLike): Uint8Array {
  const { width, height, data } = image;
  const total = width * height;
  const luma = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    luma[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >>> 8;
  }
  return luma;
}

function computeOtsuThreshold(luma: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < luma.length; i++) {
    hist[luma[i]]++;
  }

  let sumAll = 0;
  for (let i = 0; i < 256; i++) {
    sumAll += i * hist[i];
  }

  let sumBg = 0;
  let weightBg = 0;
  let maxVariance = -1;
  let bestThreshold = 128;
  const total = luma.length;

  for (let t = 0; t < 256; t++) {
    weightBg += hist[t];
    if (weightBg === 0) continue;
    const weightFg = total - weightBg;
    if (weightFg === 0) break;

    sumBg += t * hist[t];
    const meanBg = sumBg / weightBg;
    const meanFg = (sumAll - sumBg) / weightFg;
    const diff = meanBg - meanFg;
    const variance = weightBg * weightFg * diff * diff;
    if (variance > maxVariance) {
      maxVariance = variance;
      bestThreshold = t;
    }
  }

  return bestThreshold;
}

function matchesFinderRatio(runs: [number, number, number, number, number]): boolean {
  const total = runs[0] + runs[1] + runs[2] + runs[3] + runs[4];
  if (total < 7) return false;
  const unit = total / 7;
  const maxVar = unit * 0.5;
  return (
    Math.abs(runs[0] - unit) < maxVar &&
    Math.abs(runs[1] - unit) < maxVar &&
    Math.abs(runs[2] - 3 * unit) < 3 * maxVar &&
    Math.abs(runs[3] - unit) < maxVar &&
    Math.abs(runs[4] - unit) < maxVar
  );
}

function crossCheckVertical(
  dark: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  expectedTotal: number,
): { centerY: number; total: number } | null {
  if (cx < 0 || cx >= width || cy < 0 || cy >= height) return null;
  if (dark[cy * width + cx] === 0) return null;

  const isDark = (y: number) => dark[y * width + cx] !== 0;

  let y = cy;
  let r2 = 0;
  while (y >= 0 && isDark(y)) {
    r2++;
    y--;
  }
  let r1 = 0;
  while (y >= 0 && !isDark(y)) {
    r1++;
    y--;
  }
  let r0 = 0;
  while (y >= 0 && isDark(y)) {
    r0++;
    y--;
  }
  if (r0 === 0 || r1 === 0) return null;

  y = cy + 1;
  while (y < height && isDark(y)) {
    r2++;
    y++;
  }
  let r3 = 0;
  while (y < height && !isDark(y)) {
    r3++;
    y++;
  }
  let r4 = 0;
  while (y < height && isDark(y)) {
    r4++;
    y++;
  }
  if (r3 === 0 || r4 === 0) return null;

  const runs: [number, number, number, number, number] = [r0, r1, r2, r3, r4];
  if (!matchesFinderRatio(runs)) return null;

  const total = r0 + r1 + r2 + r3 + r4;
  if (Math.abs(total - expectedTotal) > expectedTotal * 0.35) return null;

  const centerY = y - r4 - r3 - r2 / 2;
  return { centerY, total };
}

function findFinderClusters(
  dark: Uint8Array,
  width: number,
  height: number,
): FinderCluster[] {
  const clusters: FinderCluster[] = [];
  const step = Math.max(1, Math.min(3, Math.floor(Math.min(width, height) / 180)));

  const addCandidate = (x: number, y: number, moduleSize: number) => {
    for (const cluster of clusters) {
      const dist = Math.hypot(cluster.x - x, cluster.y - y);
      const maxDist = Math.max(cluster.moduleSize, moduleSize) * 2.5;
      const ratio = cluster.moduleSize / moduleSize;
      if (dist <= maxDist && ratio > 0.65 && ratio < 1.55) {
        const nextCount = cluster.count + 1;
        cluster.x = (cluster.x * cluster.count + x) / nextCount;
        cluster.y = (cluster.y * cluster.count + y) / nextCount;
        cluster.moduleSize = (cluster.moduleSize * cluster.count + moduleSize) / nextCount;
        cluster.count = nextCount;
        return;
      }
    }
    clusters.push({ x, y, moduleSize, count: 1 });
  };

  for (let y = 0; y < height; y += step) {
    const runs: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    let state = 0;
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const isDark = dark[rowOffset + x] !== 0;
      if (isDark) {
        if ((state & 1) === 1) {
          state++;
        }
        runs[state]++;
      } else if ((state & 1) === 1) {
        runs[state]++;
      } else if (state === 4) {
        if (matchesFinderRatio(runs)) {
          const total = runs[0] + runs[1] + runs[2] + runs[3] + runs[4];
          const cx = x - runs[4] - runs[3] - runs[2] / 2;
          const vCheck = crossCheckVertical(dark, width, height, Math.round(cx), y, total);
          if (vCheck) {
            addCandidate(cx, vCheck.centerY, (total + vCheck.total) / 14);
          }
        }
        runs[0] = runs[2];
        runs[1] = runs[3];
        runs[2] = runs[4];
        runs[3] = 1;
        runs[4] = 0;
        state = 3;
      } else {
        state++;
        runs[state]++;
      }
    }

    if (state === 4 && matchesFinderRatio(runs)) {
      const total = runs[0] + runs[1] + runs[2] + runs[3] + runs[4];
      const cx = width - runs[4] - runs[3] - runs[2] / 2;
      const vCheck = crossCheckVertical(dark, width, height, Math.round(cx), y, total);
      if (vCheck) {
        addCandidate(cx, vCheck.centerY, (total + vCheck.total) / 14);
      }
    }
  }

  return clusters.filter((c) => c.count >= 2).sort((a, b) => b.count - a.count);
}

function popcount15(value: number): number {
  let count = 0;
  let v = value;
  while (v !== 0) {
    v &= v - 1;
    count++;
  }
  return count;
}

function decodeFormatBits(rawBits: number): { eccBits: number; mask: number } | null {
  let bestDist = 4;
  let bestData = -1;
  for (let data = 0; data < VALID_FORMAT_BITS.length; data++) {
    const dist = popcount15(rawBits ^ VALID_FORMAT_BITS[data]);
    if (dist < bestDist) {
      bestDist = dist;
      bestData = data;
      if (dist === 0) break;
    }
  }
  if (bestData < 0) return null;
  return {
    eccBits: (bestData >>> 3) & 0b11,
    mask: bestData & 0b111,
  };
}

function buildFunctionMask(spec: VersionSpec): boolean[][] {
  const { size, align } = spec;
  const isFn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  for (let i = 0; i < size; i++) {
    isFn[6][i] = true;
    isFn[i][6] = true;
  }

  const markFinder = (centerR: number, centerC: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const r = centerR + dy;
        const c = centerC + dx;
        if (r >= 0 && r < size && c >= 0 && c < size) {
          isFn[r][c] = true;
        }
      }
    }
  };
  markFinder(3, 3);
  markFinder(3, size - 4);
  markFinder(size - 4, 3);

  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === align.length - 1) ||
        (i === align.length - 1 && j === 0);
      if (isCorner) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          isFn[align[i] + dy][align[j] + dx] = true;
        }
      }
    }
  }

  for (let i = 0; i <= 5; i++) isFn[i][8] = true;
  isFn[7][8] = true;
  isFn[8][8] = true;
  isFn[8][7] = true;
  for (let i = 0; i <= 5; i++) isFn[8][i] = true;
  for (let i = 0; i < 8; i++) isFn[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i++) isFn[size - 1 - i][8] = true;
  isFn[size - 8][8] = true;

  return isFn;
}

function tryDecodeMatrix(matrix: boolean[][], spec: VersionSpec): string | null {
  const { size } = spec;

  let copy1 = 0;
  for (let i = 0; i < 15; i++) {
    const [r, c] = COPY1_COORDS[i];
    if (matrix[r][c]) copy1 |= 1 << i;
  }

  let copy2 = 0;
  for (let i = 0; i < 8; i++) {
    if (matrix[8][size - 1 - i]) copy2 |= 1 << i;
  }
  for (let i = 8; i < 15; i++) {
    if (matrix[size - 15 + i][8]) copy2 |= 1 << i;
  }

  const format = decodeFormatBits(copy1) ?? decodeFormatBits(copy2);
  // Only Version 1-6 ECC Level M (0b00) is supported by this fallback decoder.
  if (!format || format.eccBits !== 0b00) return null;

  const isFn = buildFunctionMask(spec);
  const totalCodewords = spec.totalDataBytes + spec.numBlocks * spec.ecPerBlock;
  const codewords = new Array<number>(totalCodewords).fill(0);
  let bitIndex = 0;
  const totalBits = totalCodewords * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - vert : vert;
        if (!isFn[row][col] && bitIndex < totalBits) {
          const raw = matrix[row][col];
          const bit = shouldInvertMask(format.mask, row, col) ? !raw : raw;
          if (bit) {
            codewords[bitIndex >>> 3] |= 1 << (7 - (bitIndex & 7));
          }
          bitIndex++;
        }
      }
    }
  }

  if (bitIndex < totalBits) return null;

  // De-interleave data and error-correction blocks and verify RS syndromes.
  const divisor = reedSolomonComputeDivisor(spec.ecPerBlock);
  const dataStream: number[] = [];
  const ecOffset = spec.numBlocks * spec.dataPerBlock;

  for (let blockIdx = 0; blockIdx < spec.numBlocks; blockIdx++) {
    const dataBlock: number[] = [];
    for (let i = 0; i < spec.dataPerBlock; i++) {
      dataBlock.push(codewords[i * spec.numBlocks + blockIdx]);
    }
    const expectedEc = reedSolomonComputeRemainder(dataBlock, divisor);
    for (let i = 0; i < spec.ecPerBlock; i++) {
      if (codewords[ecOffset + i * spec.numBlocks + blockIdx] !== expectedEc[i]) {
        return null;
      }
    }
    dataStream.push(...dataBlock);
  }

  const readBits = (startBit: number, len: number): number => {
    let val = 0;
    for (let i = 0; i < len; i++) {
      const idx = startBit + i;
      const bit = (dataStream[idx >>> 3] >>> (7 - (idx & 7))) & 1;
      val = (val << 1) | bit;
    }
    return val;
  };

  // Byte mode (0b0100) + 8-bit length
  const mode = readBits(0, 4);
  if (mode !== 0b0100) return null;

  const byteLen = readBits(4, 8);
  if (byteLen <= 0 || byteLen > spec.totalDataBytes - 2) return null;

  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    bytes[i] = readBits(12 + i * 8, 8);
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function tryDecodeWithTriangle(
  dark: Uint8Array,
  width: number,
  height: number,
  tl: FinderCluster,
  p1: FinderCluster,
  p2: FinderCluster,
): string | null {
  const v1x = p1.x - tl.x;
  const v1y = p1.y - tl.y;
  const v2x = p2.x - tl.x;
  const v2y = p2.y - tl.y;

  const d1 = Math.hypot(v1x, v1y);
  const d2 = Math.hypot(v2x, v2y);
  if (d1 < 10 || d2 < 10) return null;

  const lenRatio = d1 / d2;
  if (lenRatio < 0.78 || lenRatio > 1.28) return null;

  const cosAngle = (v1x * v2x + v1y * v2y) / (d1 * d2);
  if (Math.abs(cosAngle) > 0.25) return null;

  const minMod = Math.min(tl.moduleSize, p1.moduleSize, p2.moduleSize);
  const maxMod = Math.max(tl.moduleSize, p1.moduleSize, p2.moduleSize);
  if (maxMod / minMod > 1.5) return null;

  // In screen coordinates (+x right, +y down), (TR - TL) x (BL - TL) > 0.
  const cross = v1x * v2y - v1y * v2x;
  const tr = cross > 0 ? p1 : p2;
  const bl = cross > 0 ? p2 : p1;

  const avgModule = (tl.moduleSize + tr.moduleSize + bl.moduleSize) / 3;
  const avgSpan = (d1 + d2) / 2;
  const estimatedSize = Math.round(avgSpan / avgModule) + 7;

  const candidates = VERSION_SPECS.filter(
    (spec) => Math.abs(spec.size - estimatedSize) <= 2,
  ).sort((a, b) => Math.abs(a.size - estimatedSize) - Math.abs(b.size - estimatedSize));

  for (const spec of candidates) {
    const spanModules = spec.size - 7;
    const ux = (tr.x - tl.x) / spanModules;
    const uy = (tr.y - tl.y) / spanModules;
    const vx = (bl.x - tl.x) / spanModules;
    const vy = (bl.y - tl.y) / spanModules;
    const originX = tl.x - 3 * ux - 3 * vx;
    const originY = tl.y - 3 * uy - 3 * vy;

    const matrix: boolean[][] = [];
    let outOfBounds = false;

    for (let r = 0; r < spec.size; r++) {
      const row: boolean[] = [];
      for (let c = 0; c < spec.size; c++) {
        const sx = Math.round(originX + c * ux + r * vx);
        const sy = Math.round(originY + c * uy + r * vy);
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
          outOfBounds = true;
          break;
        }
        row.push(dark[sy * width + sx] !== 0);
      }
      if (outOfBounds) break;
      matrix.push(row);
    }

    if (outOfBounds) continue;

    const decoded = tryDecodeMatrix(matrix, spec);
    if (decoded !== null) return decoded;
  }

  return null;
}

export function decodeQrFromImageData(image: RgbaImageLike): string | null {
  const { width, height } = image;
  if (width < 21 || height < 21) return null;

  const luma = computeLuminance(image);
  const otsu = computeOtsuThreshold(luma);
  const thresholds = Math.abs(otsu - 140) > 15 ? [otsu, 140] : [otsu];
  const dark = new Uint8Array(width * height);

  for (const threshold of thresholds) {
    for (let i = 0; i < luma.length; i++) {
      dark[i] = luma[i] < threshold ? 1 : 0;
    }

    const clusters = findFinderClusters(dark, width, height).slice(0, 10);
    if (clusters.length < 3) continue;

    for (let i = 0; i < clusters.length - 2; i++) {
      for (let j = i + 1; j < clusters.length - 1; j++) {
        for (let k = j + 1; k < clusters.length; k++) {
          const triple: [FinderCluster, FinderCluster, FinderCluster] = [
            clusters[i],
            clusters[j],
            clusters[k],
          ];
          const perms: [FinderCluster, FinderCluster, FinderCluster][] = [
            [triple[0], triple[1], triple[2]],
            [triple[1], triple[0], triple[2]],
            [triple[2], triple[0], triple[1]],
          ];
          for (const [tl, p1, p2] of perms) {
            const decoded = tryDecodeWithTriangle(dark, width, height, tl, p1, p2);
            if (decoded !== null) return decoded;
          }
        }
      }
    }
  }

  return null;
}
