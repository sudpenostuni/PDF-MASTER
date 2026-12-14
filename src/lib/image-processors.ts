export type ShadowDetailMode = 'fine' | 'standard' | 'wide';
export type ShadowOutputQuality = 'original' | 'compact' | 'fast_draft';
export type CpuPowerMode = 'balanced' | 'fast' | 'max';

const IS_LITTLE_ENDIAN =
  new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

export interface ShadowRemovalOptions {
  /** 0-100: aggressiveness of shadow flattening (default 85) */
  strength: number;
  /** 0-100: white-point cleanup for residual paper tint (default 55) */
  whiteCleanup: number;
  /** 0-100: deepens pen strokes and thin lines (default 35) */
  inkContrast: number;
  /** Structural radius for estimating local paper background */
  detailMode: ShadowDetailMode;
  /** Keep original pen/stamp colors or output clean grayscale */
  keepColor: boolean;
  /** Optional feathered white strip down the physical binding crease */
  cleanCenterGutter: boolean;
  /** Center position of optional gutter strip in % (35-65, default 50) */
  gutterPosition: number;
  /** Width of optional gutter strip in % (0.5-8, default 2.5) */
  gutterWidth: number;
  /** Output resolution mode: 'original' matches native scan pixels 1:1 (default), 'compact' uses lighter 1.5x scale */
  qualityMode?: ShadowOutputQuality;
  /** CPU parallelism level for batch worker pool */
  cpuPower?: CpuPowerMode;
}

export const DEFAULT_SHADOW_REMOVAL_OPTIONS: ShadowRemovalOptions = {
  strength: 85,
  whiteCleanup: 27,
  inkContrast: 90,
  detailMode: 'fine',
  keepColor: false,
  cleanCenterGutter: false,
  gutterPosition: 50,
  gutterWidth: 2.5,
  qualityMode: 'original',
  cpuPower: 'max',
};

function morph1DHorizontal(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number,
  isMax: boolean
) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = x > radius ? x - radius : 0;
      const x1 = x + radius < w ? x + radius : w - 1;
      let best = src[row + x0];
      if (isMax) {
        for (let k = x0 + 1; k <= x1; k++) {
          const v = src[row + k];
          if (v > best) best = v;
        }
      } else {
        for (let k = x0 + 1; k <= x1; k++) {
          const v = src[row + k];
          if (v < best) best = v;
        }
      }
      dst[row + x] = best;
    }
  }
}

function morph1DVertical(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number,
  isMax: boolean
) {
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const y0 = y > radius ? y - radius : 0;
      const y1 = y + radius < h ? y + radius : h - 1;
      let best = src[y0 * w + x];
      if (isMax) {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = src[k * w + x];
          if (v > best) best = v;
        }
      } else {
        for (let k = y0 + 1; k <= y1; k++) {
          const v = src[k * w + x];
          if (v < best) best = v;
        }
      }
      dst[y * w + x] = best;
    }
  }
}

function boxBlur1DHorizontal(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number
) {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let count = 0;
    const end0 = radius < w ? radius : w - 1;
    for (let k = 0; k <= end0; k++) {
      sum += src[row + k];
      count++;
    }
    dst[row] = sum / count;
    for (let x = 1; x < w; x++) {
      const addIdx = x + radius;
      if (addIdx < w) {
        sum += src[row + addIdx];
        count++;
      }
      const remIdx = x - radius - 1;
      if (remIdx >= 0) {
        sum -= src[row + remIdx];
        count--;
      }
      dst[row + x] = sum / count;
    }
  }
}

function boxBlur1DVertical(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number
) {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    const end0 = radius < h ? radius : h - 1;
    for (let k = 0; k <= end0; k++) {
      sum += src[k * w + x];
      count++;
    }
    dst[x] = sum / count;
    for (let y = 1; y < h; y++) {
      const addIdx = y + radius;
      if (addIdx < h) {
        sum += src[addIdx * w + x];
        count++;
      }
      const remIdx = y - radius - 1;
      if (remIdx >= 0) {
        sum -= src[remIdx * w + x];
        count--;
      }
      dst[y * w + x] = sum / count;
    }
  }
}

function estimateLocalBackgroundChannel(
  coarse: Float32Array,
  bw: number,
  bh: number,
  rx: number,
  ry: number,
  bufA: Float32Array,
  bufB: Float32Array
): Float32Array {
  // 2D Morphological Closing (V-dilate -> H-dilate -> H-erode -> V-erode)
  morph1DVertical(coarse, bufA, bw, bh, ry, true);
  morph1DHorizontal(bufA, bufB, bw, bh, rx, true);
  morph1DHorizontal(bufB, bufA, bw, bh, rx, false);
  morph1DVertical(bufA, bufB, bw, bh, ry, false);

  // Smooth the estimated illumination surface (2-pass box blur)
  const blurX = Math.max(1, Math.round(rx * 0.6));
  const blurY = Math.max(2, Math.round(ry * 0.75));
  for (let pass = 0; pass < 2; pass++) {
    boxBlur1DHorizontal(bufB, bufA, bw, bh, blurX);
    boxBlur1DVertical(bufA, bufB, bw, bh, blurY);
  }

  return bufB.slice();
}

/**
 * Pure, high-speed adaptive binding shadow removal.
 * Uses precomputed horizontal interpolation tables and a fast 1-channel path
 * when keepColor is false (~3x fewer operations per 300 DPI page).
 */
export function applyBindingShadowRemovalRaw(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: ShadowRemovalOptions
): void {
  const {
    strength,
    whiteCleanup,
    inkContrast,
    detailMode,
    keepColor,
    cleanCenterGutter,
    gutterPosition,
    gutterWidth,
  } = options;

  const maxCoarseDim = 420;
  const scaleFactor = Math.max(1, Math.max(width, height) / maxCoarseDim);
  const bw = Math.max(16, Math.round(width / scaleFactor));
  const bh = Math.max(16, Math.round(height / scaleFactor));

  const rxFactor = detailMode === 'fine' ? 0.006 : detailMode === 'wide' ? 0.015 : 0.009;
  const ryFactor = detailMode === 'fine' ? 0.018 : detailMode === 'wide' ? 0.036 : 0.025;
  const rx = Math.max(2, Math.round(bw * rxFactor));
  const ry = Math.max(4, Math.round(bh * ryFactor));

  // Build contrast/cleanup lookup table (0..255 -> 0..255)
  const whiteClip = 253 - (whiteCleanup / 100) * 33;
  const blackClip = (inkContrast / 100) * 52;
  const denom = Math.max(10, whiteClip - blackClip);
  const gamma = 1.0 + (inkContrast / 100) * 0.48;

  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    if (v >= whiteClip) {
      lut[v] = 255;
    } else if (v <= blackClip) {
      lut[v] = 0;
    } else {
      const t = (v - blackClip) / denom;
      lut[v] = Math.round(Math.pow(t, gamma) * 255);
    }
  }

  const minBg = 135 - (strength / 100) * 100;
  const normBlend = Math.min(1, strength / 75);
  const useBlend = normBlend < 0.999;

  // Precompute horizontal bilinear sampling indices and weights ONCE
  const scaleX = (bw - 1) / Math.max(1, width - 1);
  const scaleY = (bh - 1) / Math.max(1, height - 1);

  const x0Arr = new Int32Array(width);
  const x1Arr = new Int32Array(width);
  const fxArr = new Float32Array(width);
  const fx1Arr = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const gx = x * scaleX;
    const x0 = gx | 0;
    const x1 = x0 + 1 < bw ? x0 + 1 : bw - 1;
    const fx = gx - x0;
    x0Arr[x] = x0;
    x1Arr[x] = x1;
    fxArr[x] = fx;
    fx1Arr[x] = 1 - fx;
  }

  // Optional center gutter alpha table (precomputed once per width!)
  let gutterAlpha: Float32Array | null = null;
  if (cleanCenterGutter) {
    gutterAlpha = new Float32Array(width);
    const gutterCenterPx = (gutterPosition / 100) * width;
    const gutterHalfPx = ((gutterWidth / 100) * width) / 2;
    const gutterFeatherPx = Math.max(4, width * 0.005);
    for (let x = 0; x < width; x++) {
      const dist = Math.abs(x - gutterCenterPx);
      if (dist <= gutterHalfPx) {
        gutterAlpha[x] = 1;
      } else if (dist < gutterHalfPx + gutterFeatherPx) {
        gutterAlpha[x] = 1 - (dist - gutterHalfPx) / gutterFeatherPx;
      }
    }
  }

  const bufA = new Float32Array(bw * bh);
  const bufB = new Float32Array(bw * bh);

  if (!keepColor) {
    // FAST 1-CHANNEL LUMINANCE PATH (~4x faster for B&W/grayscale archival scans)
    const coarseL = new Float32Array(bw * bh);
    const strideY = height / bh >= 5 ? 2 : 1;
    const strideX = width / bw >= 5 ? 2 : 1;
    const strideXBytes = strideX * 4;

    for (let by = 0; by < bh; by++) {
      const yStart = Math.floor((by * height) / bh);
      const yEnd = Math.min(height, Math.max(yStart + 1, Math.floor(((by + 1) * height) / bh)));
      for (let bx = 0; bx < bw; bx++) {
        const xStart = Math.floor((bx * width) / bw);
        const xEnd = Math.min(width, Math.max(xStart + 1, Math.floor(((bx + 1) * width) / bw)));
        let l1 = 0;
        let l2 = 0;
        let pixelCount = 0;
        for (let y = yStart; y < yEnd; y += strideY) {
          let idx = (y * width + xStart) * 4;
          for (let x = xStart; x < xEnd; x += strideX, idx += strideXBytes) {
            const lum = (77 * data[idx] + 150 * data[idx + 1] + 29 * data[idx + 2]) >> 8;
            if (lum >= l1) {
              l2 = l1;
              l1 = lum;
            } else if (lum > l2) {
              l2 = lum;
            }
            pixelCount++;
          }
        }
        coarseL[by * bw + bx] = pixelCount > 2 ? l2 : l1;
      }
    }

    const bgLField = estimateLocalBackgroundChannel(coarseL, bw, bh, rx, ry, bufA, bufB);
    const out32 =
      IS_LITTLE_ENDIAN && (data.byteOffset & 3) === 0
        ? new Uint32Array(data.buffer, data.byteOffset, width * height)
        : null;

    for (let y = 0; y < height; y++) {
      const gy = y * scaleY;
      const y0 = gy | 0;
      const y1 = y0 + 1 < bh ? y0 + 1 : bh - 1;
      const fy = gy - y0;
      const fy1 = 1 - fy;
      const row0 = y0 * bw;
      const row1 = y1 * bw;

      let pIdx = y * width;
      let idx = pIdx * 4;
      for (let x = 0; x < width; x++, pIdx++, idx += 4) {
        const x0 = x0Arr[x];
        const x1 = x1Arr[x];
        const fx = fxArr[x];
        const fx1 = fx1Arr[x];

        const top = bgLField[row0 + x0] * fx1 + bgLField[row0 + x1] * fx;
        const bot = bgLField[row1 + x0] * fx1 + bgLField[row1 + x1] * fx;
        let bgL = top * fy1 + bot * fy;
        if (bgL < minBg) bgL = minBg;

        const origL = (77 * data[idx] + 150 * data[idx + 1] + 29 * data[idx + 2]) * 0.00390625;
        let nl = (origL * 255) / bgL;
        if (nl > 255) nl = 255;
        if (useBlend) {
          nl = origL + (nl - origL) * normBlend;
        }

        let out = lut[(nl + 0.5) | 0];
        if (gutterAlpha !== null) {
          const ga = gutterAlpha[x];
          if (ga > 0) {
            out = ga >= 1 ? 255 : (out + (255 - out) * ga + 0.5) | 0;
          }
        }

        if (out32 !== null) {
          out32[pIdx] = 0xff000000 | (out << 16) | (out << 8) | out;
        } else {
          data[idx] = out;
          data[idx + 1] = out;
          data[idx + 2] = out;
        }
      }
    }
    return;
  }

  // OPTIMIZED 3-CHANNEL COLOR PATH (preserves blue ink, red stamps, etc.)
  const coarseR = new Float32Array(bw * bh);
  const coarseG = new Float32Array(bw * bh);
  const coarseB = new Float32Array(bw * bh);
  const strideY = height / bh >= 5 ? 2 : 1;
  const strideX = width / bw >= 5 ? 2 : 1;
  const strideXBytes = strideX * 4;

  for (let by = 0; by < bh; by++) {
    const yStart = Math.floor((by * height) / bh);
    const yEnd = Math.min(height, Math.max(yStart + 1, Math.floor(((by + 1) * height) / bh)));
    for (let bx = 0; bx < bw; bx++) {
      const xStart = Math.floor((bx * width) / bw);
      const xEnd = Math.min(width, Math.max(xStart + 1, Math.floor(((bx + 1) * width) / bw)));

      let r1 = 0, r2 = 0;
      let g1 = 0, g2 = 0;
      let b1 = 0, b2 = 0;
      let pixelCount = 0;

      for (let y = yStart; y < yEnd; y += strideY) {
        let idx = (y * width + xStart) * 4;
        for (let x = xStart; x < xEnd; x += strideX, idx += strideXBytes) {
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          if (r >= r1) { r2 = r1; r1 = r; } else if (r > r2) { r2 = r; }
          if (g >= g1) { g2 = g1; g1 = g; } else if (g > g2) { g2 = g; }
          if (b >= b1) { b2 = b1; b1 = b; } else if (b > b2) { b2 = b; }
          pixelCount++;
        }
      }

      const cIdx = by * bw + bx;
      coarseR[cIdx] = pixelCount > 2 ? r2 : r1;
      coarseG[cIdx] = pixelCount > 2 ? g2 : g1;
      coarseB[cIdx] = pixelCount > 2 ? b2 : b1;
    }
  }

  const bgRField = estimateLocalBackgroundChannel(coarseR, bw, bh, rx, ry, bufA, bufB);
  const bgGField = estimateLocalBackgroundChannel(coarseG, bw, bh, rx, ry, bufA, bufB);
  const bgBField = estimateLocalBackgroundChannel(coarseB, bw, bh, rx, ry, bufA, bufB);

  for (let y = 0; y < height; y++) {
    const gy = y * scaleY;
    const y0 = gy | 0;
    const y1 = y0 + 1 < bh ? y0 + 1 : bh - 1;
    const fy = gy - y0;
    const fy1 = 1 - fy;
    const row0 = y0 * bw;
    const row1 = y1 * bw;

    let idx = y * width * 4;
    for (let x = 0; x < width; x++, idx += 4) {
      const x0 = x0Arr[x];
      const x1 = x1Arr[x];
      const fx = fxArr[x];
      const fx1 = fx1Arr[x];

      const i00 = row0 + x0;
      const i10 = row0 + x1;
      const i01 = row1 + x0;
      const i11 = row1 + x1;

      let bgR = (bgRField[i00] * fx1 + bgRField[i10] * fx) * fy1 + (bgRField[i01] * fx1 + bgRField[i11] * fx) * fy;
      let bgG = (bgGField[i00] * fx1 + bgGField[i10] * fx) * fy1 + (bgGField[i01] * fx1 + bgGField[i11] * fx) * fy;
      let bgB = (bgBField[i00] * fx1 + bgBField[i10] * fx) * fy1 + (bgBField[i01] * fx1 + bgBField[i11] * fx) * fy;

      if (bgR < minBg) bgR = minBg;
      if (bgG < minBg) bgG = minBg;
      if (bgB < minBg) bgB = minBg;

      const origR = data[idx];
      const origG = data[idx + 1];
      const origB = data[idx + 2];

      let nr = (origR * 255) / bgR;
      let ng = (origG * 255) / bgG;
      let nb = (origB * 255) / bgB;
      if (nr > 255) nr = 255;
      if (ng > 255) ng = 255;
      if (nb > 255) nb = 255;

      if (useBlend) {
        nr = origR + (nr - origR) * normBlend;
        ng = origG + (ng - origG) * normBlend;
        nb = origB + (nb - origB) * normBlend;
      }

      let outR = lut[(nr + 0.5) | 0];
      let outG = lut[(ng + 0.5) | 0];
      let outB = lut[(nb + 0.5) | 0];

      if (gutterAlpha !== null) {
        const ga = gutterAlpha[x];
        if (ga > 0) {
          if (ga >= 1) {
            outR = 255;
            outG = 255;
            outB = 255;
          } else {
            outR = (outR + (255 - outR) * ga + 0.5) | 0;
            outG = (outG + (255 - outG) * ga + 0.5) | 0;
            outB = (outB + (255 - outB) * ga + 0.5) | 0;
          }
        }
      }

      data[idx] = outR;
      data[idx + 1] = outG;
      data[idx + 2] = outB;
    }
  }
}

export function applyBindingShadowRemoval(
  imageData: ImageData,
  options: ShadowRemovalOptions
): ImageData {
  applyBindingShadowRemovalRaw(imageData.data, imageData.width, imageData.height, options);
  return imageData;
}

export function applyWhitenPaperRaw(
  data: Uint8ClampedArray,
  level: number,
  keepColor: boolean
): void {
  const whitePoint = level === 1 ? 210 : level === 2 ? 190 : level === 3 ? 170 : 150;
  const blackPoint = level === 1 ? 50 : level === 2 ? 40 : level === 3 ? 30 : 20;
  const invRange = 255 / (whitePoint - blackPoint);

  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    if (v >= whitePoint) lut[v] = 255;
    else if (v <= blackPoint) lut[v] = 0;
    else lut[v] = ((v - blackPoint) * invRange + 0.5) | 0;
  }

  if (keepColor) {
    for (let j = 0; j < data.length; j += 4) {
      const r = data[j];
      const g = data[j + 1];
      let b = data[j + 2];

      if (r + g + b > 330 && r > g - 20 && r > b + 15) {
        const targetB = r < g ? r : g;
        b = (b + (targetB - b) * 0.95 + 0.5) | 0;
      }

      data[j] = lut[r];
      data[j + 1] = lut[g];
      data[j + 2] = lut[b];
    }
  } else {
    const out32 =
      IS_LITTLE_ENDIAN && (data.byteOffset & 3) === 0
        ? new Uint32Array(data.buffer, data.byteOffset, data.length >>> 2)
        : null;
    for (let j = 0, p = 0; j < data.length; j += 4, p++) {
      const r = data[j];
      const g = data[j + 1];
      let b = data[j + 2];

      if (r + g + b > 330 && r > g - 20 && r > b + 15) {
        const targetB = r < g ? r : g;
        b = (b + (targetB - b) * 0.95 + 0.5) | 0;
      }

      const gray = (77 * r + 150 * g + 29 * b) >> 8;
      const out = lut[gray];
      if (out32 !== null) {
        out32[p] = 0xff000000 | (out << 16) | (out << 8) | out;
      } else {
        data[j] = out;
        data[j + 1] = out;
        data[j + 2] = out;
      }
    }
  }
}

export function applyGrayscaleOrBwRaw(
  data: Uint8ClampedArray,
  mode: 'grayscale' | 'bw'
): void {
  const isBw = mode === 'bw';
  const out32 =
    IS_LITTLE_ENDIAN && (data.byteOffset & 3) === 0
      ? new Uint32Array(data.buffer, data.byteOffset, data.length >>> 2)
      : null;

  if (out32 !== null) {
    for (let j = 0, p = 0; j < data.length; j += 4, p++) {
      const gray = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
      const out = isBw ? (gray > 150 ? 255 : 0) : gray;
      out32[p] = 0xff000000 | (out << 16) | (out << 8) | out;
    }
    return;
  }

  for (let j = 0; j < data.length; j += 4) {
    const gray = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
    const out = isBw ? (gray > 150 ? 255 : 0) : gray;
    data[j] = out;
    data[j + 1] = out;
    data[j + 2] = out;
  }
}

export type DeskewPageMode = 'full' | 'spread';
export type DeskewGeometryMode = 'all' | 'lines' | 'horizontal';

export interface DeskewOptions {
  /** 'full' = single angle for entire page; 'spread' = independent left/right half straightening */
  pageMode: DeskewPageMode;
  /** Center split position (%) when pageMode === 'spread' (40..60, default 50) */
  splitPosition: number;
  /** Maximum skew search range in degrees (default 10) */
  maxAngle: number;
  /** Which geometric elements drive angle detection */
  geometryMode: DeskewGeometryMode;
  /** Minimum detected angle (degrees) below which page is left untouched (default 0.15) */
  minAngleThreshold: number;
  /** Optional manual fine-tune adjustment added to detected angle in degrees (-5..+5, default 0) */
  manualOffset: number;
  /** Optional auto-crop of rotated corner margins (default false: white-fill corners without cropping content) */
  autoCrop: boolean;
  /** Output resolution mode: 'original' (1:1 native scan), 'compact' (1.5x), or 'fast_draft' (1.15x) */
  qualityMode?: ShadowOutputQuality;
  /** CPU parallelism level for batch worker pool */
  cpuPower?: CpuPowerMode;
}

export const DEFAULT_DESKEW_OPTIONS: DeskewOptions = {
  pageMode: 'full',
  splitPosition: 50,
  maxAngle: 10,
  geometryMode: 'all',
  minAngleThreshold: 0.15,
  manualOffset: 0,
  autoCrop: false,
  qualityMode: 'original',
  cpuPower: 'max',
};

export interface DeskewDetectionResult {
  /** Detected clockwise tilt in degrees (average of halves in spread mode) */
  angle: number;
  /** Left-half detected tilt in degrees (spread mode) */
  leftAngle?: number;
  /** Right-half detected tilt in degrees (spread mode) */
  rightAngle?: number;
  /** Detection confidence 0..100 */
  confidence: number;
  /** Effective correction tilt applied (after threshold + manualOffset) */
  appliedAngle: number;
  appliedLeftAngle?: number;
  appliedRightAngle?: number;
}

interface RegionSkewEstimate {
  angle: number;
  confidence: number;
}

/**
 * Estimates clockwise page tilt (in degrees) inside [roiX0, roiX1) x [0, height)
 * using shadow-invariant Sobel gradients and two-stage directional edge projection (Radon).
 */
function detectRegionGeometricSkew(
  data: Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  roiX0: number,
  roiX1: number,
  maxAngle: number,
  geometryMode: DeskewGeometryMode,
  skipLeftMarginFrac: number,
  skipRightMarginFrac: number
): RegionSkewEstimate {
  const roiW = roiX1 - roiX0;
  if (roiW < 32 || imgHeight < 32) {
    return { angle: 0, confidence: 0 };
  }

  // 1. Downsample ROI to anti-aliased luminance grid (~520px max dim)
  const maxAnalysisDim = 520;
  const scale = Math.max(1, Math.max(roiW, imgHeight) / maxAnalysisDim);
  const aw = Math.max(24, Math.round(roiW / scale));
  const ah = Math.max(24, Math.round(imgHeight / scale));
  const lum = new Float32Array(aw * ah);

  for (let ay = 0; ay < ah; ay++) {
    const y0 = Math.floor((ay * imgHeight) / ah);
    const y1 = Math.min(imgHeight, Math.max(y0 + 1, Math.floor(((ay + 1) * imgHeight) / ah)));
    for (let ax = 0; ax < aw; ax++) {
      const x0 = roiX0 + Math.floor((ax * roiW) / aw);
      const x1 = roiX0 + Math.min(roiW, Math.max(x0 - roiX0 + 1, Math.floor(((ax + 1) * roiW) / aw)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        let idx = (y * imgWidth + x0) * 4;
        for (let x = x0; x < x1; x++, idx += 4) {
          sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          count++;
        }
      }
      lum[ay * aw + ax] = count > 0 ? sum / count : 255;
    }
  }

  // 2. Compute Sobel horizontal & vertical directional edge strength maps (immune to slow binding shadows)
  const padL = Math.max(2, Math.round(aw * skipLeftMarginFrac));
  const padR = Math.max(2, Math.round(aw * skipRightMarginFrac));
  const padY = Math.max(2, Math.round(ah * 0.025));

  const xMin = Math.min(aw - 2, padL);
  const xMax = Math.max(xMin + 1, aw - 1 - padR);
  const yMin = Math.min(ah - 2, padY);
  const yMax = Math.max(yMin + 1, ah - 1 - padY);

  const ehMap = new Float32Array(aw * ah);
  const evMap = new Float32Array(aw * ah);
  const histH = new Uint32Array(256);
  const histV = new Uint32Array(256);
  let totalHPos = 0;
  let totalVPos = 0;

  const useVertical = geometryMode !== 'horizontal';

  for (let y = yMin; y < yMax; y++) {
    const rowPrev = (y - 1) * aw;
    const rowCurr = y * aw;
    const rowNext = (y + 1) * aw;

    for (let x = xMin; x < xMax; x++) {
      const tl = lum[rowPrev + x - 1];
      const tm = lum[rowPrev + x];
      const tr = lum[rowPrev + x + 1];
      const ml = lum[rowCurr + x - 1];
      const mr = lum[rowCurr + x + 1];
      const bl = lum[rowNext + x - 1];
      const bm = lum[rowNext + x];
      const br = lum[rowNext + x + 1];

      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tm - tr + bl + 2 * bm + br;
      const agx = gx < 0 ? -gx : gx;
      const agy = gy < 0 ? -gy : gy;

      const eh = agy - 0.55 * agx;
      if (eh > 20) {
        const idx = rowCurr + x;
        ehMap[idx] = eh;
        const bin = eh >= 1020 ? 255 : (eh * 0.25) | 0;
        histH[bin]++;
        totalHPos++;
      }

      if (useVertical) {
        const ev = agx - 0.55 * agy;
        if (ev > 20) {
          const idx = rowCurr + x;
          evMap[idx] = ev;
          const bin = ev >= 1020 ? 255 : (ev * 0.25) | 0;
          histV[bin]++;
          totalVPos++;
        }
      }
    }
  }

  // Determine adaptive quantile thresholds so strong geometric lines dominate
  const keepFraction = geometryMode === 'lines' ? 0.22 : 0.45;
  const pickThreshold = (hist: Uint32Array, totalPos: number): number => {
    if (totalPos < 30) return 99999;
    const target = Math.max(30, Math.min(22000, Math.round(totalPos * keepFraction)));
    let acc = 0;
    for (let b = 255; b >= 0; b--) {
      acc += hist[b];
      if (acc >= target) {
        return Math.max(24, b * 4);
      }
    }
    return 24;
  };

  const threshH = pickThreshold(histH, totalHPos);
  const threshV = useVertical ? pickThreshold(histV, totalVPos) : 99999;

  // 3. Extract compact centered point lists (max ~22k points per axis for <10ms execution)
  const cx = aw * 0.5;
  const cy = ah * 0.5;

  const hCap = Math.min(24000, totalHPos + 1);
  const hx = new Float32Array(hCap);
  const hy = new Float32Array(hCap);
  const hw = new Float32Array(hCap);
  let hCount = 0;
  let sumWH = 0;

  const vCap = useVertical ? Math.min(24000, totalVPos + 1) : 1;
  const vx = new Float32Array(vCap);
  const vy = new Float32Array(vCap);
  const vw = new Float32Array(vCap);
  let vCount = 0;
  let sumWV = 0;

  for (let y = yMin; y < yMax; y++) {
    const rowCurr = y * aw;
    const dy = y - cy;
    for (let x = xMin; x < xMax; x++) {
      const idx = rowCurr + x;
      const eh = ehMap[idx];
      if (eh >= threshH && hCount < hCap) {
        hx[hCount] = x - cx;
        hy[hCount] = dy;
        hw[hCount] = eh;
        sumWH += eh;
        hCount++;
      }
      if (useVertical) {
        const ev = evMap[idx];
        if (ev >= threshV && vCount < vCap) {
          vx[vCount] = x - cx;
          vy[vCount] = dy;
          vw[vCount] = ev;
          sumWV += ev;
          vCount++;
        }
      }
    }
  }

  const hasH = hCount >= 40 && sumWH > 0;
  const hasV = useVertical && vCount >= 40 && sumWV > 0;
  if (!hasH && !hasV) {
    return { angle: 0, confidence: 0 };
  }

  // 4. Two-stage smooth directional projection (Radon energy with linear splatting)
  const clampedMaxAngle = Math.max(2, Math.min(18, maxAngle));
  const maxTan = Math.tan((clampedMaxAngle * Math.PI) / 180);
  const projHLen = Math.ceil(ah + aw * maxTan + 8);
  const offH = projHLen * 0.5;
  const projH = new Float32Array(projHLen);

  const projVLen = Math.ceil(aw + ah * maxTan + 8);
  const offV = projVLen * 0.5;
  const projV = new Float32Array(projVLen);

  const invSumWH2 = hasH ? ah / (sumWH * sumWH) : 0;
  const invSumWV2 = hasV ? aw / (sumWV * sumWV) : 0;

  const scoreAngle = (deg: number): number => {
    const t = Math.tan((deg * Math.PI) / 180);
    let score = 0;

    if (hasH) {
      projH.fill(0);
      for (let i = 0; i < hCount; i++) {
        const pos = hy[i] - hx[i] * t + offH;
        const b0 = pos | 0;
        if (b0 >= 0 && b0 + 1 < projHLen) {
          const frac = pos - b0;
          const w = hw[i];
          projH[b0] += w * (1 - frac);
          projH[b0 + 1] += w * frac;
        }
      }
      let energy = 0;
      for (let b = 0; b < projHLen; b++) {
        const val = projH[b];
        energy += val * val;
      }
      score += energy * invSumWH2;
    }

    if (hasV) {
      projV.fill(0);
      for (let i = 0; i < vCount; i++) {
        const pos = vx[i] + vy[i] * t + offV;
        const b0 = pos | 0;
        if (b0 >= 0 && b0 + 1 < projVLen) {
          const frac = pos - b0;
          const w = vw[i];
          projV[b0] += w * (1 - frac);
          projV[b0 + 1] += w * frac;
        }
      }
      let energy = 0;
      for (let b = 0; b < projVLen; b++) {
        const val = projV[b];
        energy += val * val;
      }
      score += energy * invSumWV2;
    }

    return score;
  };

  // Coarse scan every 0.4 degrees
  const coarseStep = 0.4;
  const coarseAngles: number[] = [];
  const coarseScores: number[] = [];
  for (let a = -clampedMaxAngle; a <= clampedMaxAngle + 1e-6; a += coarseStep) {
    coarseAngles.push(a);
    coarseScores.push(scoreAngle(a));
  }

  // Find top 2 well-separated coarse peaks
  let peak1Idx = 0;
  for (let i = 1; i < coarseScores.length; i++) {
    if (coarseScores[i] > coarseScores[peak1Idx]) {
      peak1Idx = i;
    }
  }
  let peak2Idx = -1;
  for (let i = 0; i < coarseScores.length; i++) {
    if (Math.abs(coarseAngles[i] - coarseAngles[peak1Idx]) >= 1.2) {
      if (peak2Idx === -1 || coarseScores[i] > coarseScores[peak2Idx]) {
        peak2Idx = i;
      }
    }
  }

  // Fine scan every 0.05 degrees around the top candidates
  const fineStep = 0.05;
  let bestAngle = coarseAngles[peak1Idx];
  let bestScore = coarseScores[peak1Idx];

  const refineAround = (centerAngle: number) => {
    const start = Math.max(-clampedMaxAngle, centerAngle - 0.6);
    const end = Math.min(clampedMaxAngle, centerAngle + 0.6);
    const fAngles: number[] = [];
    const fScores: number[] = [];
    for (let a = start; a <= end + 1e-6; a += fineStep) {
      fAngles.push(a);
      fScores.push(scoreAngle(a));
    }
    let localBest = 0;
    for (let i = 1; i < fScores.length; i++) {
      if (fScores[i] > fScores[localBest]) {
        localBest = i;
      }
    }
    let refinedAngle = fAngles[localBest];
    const refinedScore = fScores[localBest];

    // Parabolic sub-step interpolation for ultra-smooth angle readout
    if (localBest > 0 && localBest < fScores.length - 1) {
      const y1 = fScores[localBest - 1];
      const y2 = fScores[localBest];
      const y3 = fScores[localBest + 1];
      const denom = y1 - 2 * y2 + y3;
      if (Math.abs(denom) > 1e-12) {
        const delta = 0.5 * ((y1 - y3) / denom);
        if (delta > -0.5 && delta < 0.5) {
          refinedAngle += delta * fineStep;
        }
      }
    }

    if (refinedScore > bestScore) {
      bestScore = refinedScore;
      bestAngle = refinedAngle;
    }
  };

  refineAround(coarseAngles[peak1Idx]);
  if (peak2Idx !== -1) {
    refineAround(coarseAngles[peak2Idx]);
  }

  // Compute confidence from peak prominence over median baseline score
  const sortedScores = [...coarseScores].sort((a, b) => a - b);
  const medianScore = sortedScores[Math.floor(sortedScores.length / 2)] || 1e-9;
  const ratio = bestScore / Math.max(1e-9, medianScore);
  const confidence = Math.max(0, Math.min(100, Math.round((ratio - 1.03) * 145)));

  if (confidence < 12) {
    return { angle: 0, confidence };
  }

  return {
    angle: Math.round(bestAngle * 100) / 100,
    confidence,
  };
}

/**
 * Detects geometric skew angle(s) for either full page or independent left/right spread halves.
 */
export function detectDeskewAnglesRaw(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: DeskewOptions
): DeskewDetectionResult {
  const { pageMode, splitPosition, maxAngle, geometryMode, minAngleThreshold, manualOffset } = options;

  const resolveApplied = (detected: number): number => {
    const auto = Math.abs(detected) < minAngleThreshold ? 0 : detected;
    return Math.round((auto + manualOffset) * 100) / 100;
  };

  if (pageMode === 'spread') {
    const splitPx = Math.max(
      32,
      Math.min(width - 32, Math.round((splitPosition / 100) * width))
    );
    // Skip 5% near the physical center spine to avoid curved crease interference
    const leftEst = detectRegionGeometricSkew(
      data,
      width,
      height,
      0,
      splitPx,
      maxAngle,
      geometryMode,
      0.03,
      0.055
    );
    const rightEst = detectRegionGeometricSkew(
      data,
      width,
      height,
      splitPx,
      width,
      maxAngle,
      geometryMode,
      0.055,
      0.03
    );

    const avgAngle = Math.round(((leftEst.angle + rightEst.angle) / 2) * 100) / 100;
    const appliedLeft = resolveApplied(leftEst.angle);
    const appliedRight = resolveApplied(rightEst.angle);

    return {
      angle: avgAngle,
      leftAngle: leftEst.angle,
      rightAngle: rightEst.angle,
      confidence: Math.round((leftEst.confidence + rightEst.confidence) / 2),
      appliedAngle: Math.round(((appliedLeft + appliedRight) / 2) * 100) / 100,
      appliedLeftAngle: appliedLeft,
      appliedRightAngle: appliedRight,
    };
  }

  const fullEst = detectRegionGeometricSkew(
    data,
    width,
    height,
    0,
    width,
    maxAngle,
    geometryMode,
    0.03,
    0.03
  );

  return {
    angle: fullEst.angle,
    confidence: fullEst.confidence,
    appliedAngle: resolveApplied(fullEst.angle),
  };
}

/**
 * Rotates a rectangular sub-region [rx0, rx1) x [0, height) counter-clockwise by `clockwiseTiltDeg`
 * using bilinear interpolation, filling out-of-bounds areas with pure white (255, 255, 255).
 */
function rotateRegionBilinear(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  rx0: number,
  rx1: number,
  clockwiseTiltDeg: number,
  autoCrop: boolean
): void {
  const rw = rx1 - rx0;
  if (Math.abs(clockwiseTiltDeg) < 0.02) {
    // Straight copy (zero resampling blur for already-straight pages)
    for (let y = 0; y < imgHeight; y++) {
      const rowStart = (y * imgWidth + rx0) * 4;
      const rowEnd = (y * imgWidth + rx1) * 4;
      dst.set(src.subarray(rowStart, rowEnd), rowStart);
    }
    return;
  }

  const rad = (clockwiseTiltDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const cx = rx0 + (rw - 1) * 0.5;
  const cy = (imgHeight - 1) * 0.5;

  let invScale = 1.0;
  if (autoCrop) {
    const absSin = Math.abs(sinA);
    const insetX = Math.min(rw * 0.08, imgHeight * absSin * 0.52);
    const insetY = Math.min(imgHeight * 0.08, rw * absSin * 0.52);
    const zoomX = rw / Math.max(1, rw - 2 * insetX);
    const zoomY = imgHeight / Math.max(1, imgHeight - 2 * insetY);
    invScale = 1 / Math.max(zoomX, zoomY);
  }

  const maxSX = rx1 - 1;
  const maxSY = imgHeight - 1;
  const cosS = cosA * invScale;
  const sinS = sinA * invScale;

  for (let y = 0; y < imgHeight; y++) {
    const dy = y - cy;
    const baseSX = cx - dy * sinS;
    const baseSY = cy + dy * cosS;
    let dstIdx = (y * imgWidth + rx0) * 4;

    for (let x = rx0; x < rx1; x++, dstIdx += 4) {
      const dx = x - cx;
      const sx = baseSX + dx * cosS;
      const sy = baseSY + dx * sinS;

      if (sx < rx0 || sx > maxSX || sy < 0 || sy > maxSY) {
        // Pure white fill for rotated corner margins
        dst[dstIdx] = 255;
        dst[dstIdx + 1] = 255;
        dst[dstIdx + 2] = 255;
        dst[dstIdx + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const x1 = x0 < maxSX ? x0 + 1 : maxSX;
      const y1 = y0 < maxSY ? y0 + 1 : maxSY;
      const fx = sx - x0;
      const fy = sy - y0;
      const fx1 = 1 - fx;
      const fy1 = 1 - fy;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      const i00 = (y0 * imgWidth + x0) * 4;
      const i10 = (y0 * imgWidth + x1) * 4;
      const i01 = (y1 * imgWidth + x0) * 4;
      const i11 = (y1 * imgWidth + x1) * 4;

      dst[dstIdx] = (src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11 + 0.5) | 0;
      dst[dstIdx + 1] = (src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11 + 0.5) | 0;
      dst[dstIdx + 2] = (src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11 + 0.5) | 0;
      dst[dstIdx + 3] = 255;
    }
  }
}

/**
 * Applies deskew rotation using precomputed detection result (used by live preview
 * so manual offset & autoCrop updates are instantaneous).
 */
export function applyDeskewWithAnglesRaw(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  detection: DeskewDetectionResult,
  options: DeskewOptions
): void {
  const { pageMode, splitPosition, autoCrop } = options;

  if (pageMode === 'spread') {
    const leftDeg = detection.appliedLeftAngle ?? 0;
    const rightDeg = detection.appliedRightAngle ?? 0;
    if (Math.abs(leftDeg) < 0.02 && Math.abs(rightDeg) < 0.02) {
      return;
    }
    const splitPx = Math.max(32, Math.min(width - 32, Math.round((splitPosition / 100) * width)));
    const srcCopy = new Uint8ClampedArray(data);
    rotateRegionBilinear(srcCopy, data, width, height, 0, splitPx, leftDeg, autoCrop);
    rotateRegionBilinear(srcCopy, data, width, height, splitPx, width, rightDeg, autoCrop);
    return;
  }

  const deg = detection.appliedAngle;
  if (Math.abs(deg) < 0.02) {
    return;
  }
  const srcCopy = new Uint8ClampedArray(data);
  rotateRegionBilinear(srcCopy, data, width, height, 0, width, deg, autoCrop);
}

/**
 * Full one-step automatic geometric deskew (detect + bilinear rotate with white fill).
 * Runs identically in preview and inside multi-core Web Workers.
 */
export function applyAutoDeskewRaw(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  options: DeskewOptions
): DeskewDetectionResult {
  const detection = detectDeskewAnglesRaw(data, width, height, options);
  applyDeskewWithAnglesRaw(data, width, height, detection, options);
  return detection;
}

export function detectDeskewAngles(
  imageData: ImageData,
  options: DeskewOptions
): DeskewDetectionResult {
  return detectDeskewAnglesRaw(imageData.data, imageData.width, imageData.height, options);
}

export function applyDeskewWithAngles(
  imageData: ImageData,
  detection: DeskewDetectionResult,
  options: DeskewOptions
): ImageData {
  applyDeskewWithAnglesRaw(imageData.data, imageData.width, imageData.height, detection, options);
  return imageData;
}

