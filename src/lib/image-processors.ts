export type ShadowDetailMode = 'fine' | 'standard' | 'wide';
export type ShadowOutputQuality = 'original' | 'compact';
export type CpuPowerMode = 'balanced' | 'fast' | 'max';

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
  whiteCleanup: 55,
  inkContrast: 35,
  detailMode: 'standard',
  keepColor: true,
  cleanCenterGutter: false,
  gutterPosition: 50,
  gutterWidth: 2.5,
  qualityMode: 'original',
  cpuPower: 'fast',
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
    // FAST 1-CHANNEL LUMINANCE PATH (~3x faster for B&W/grayscale archival scans)
    const coarseL = new Float32Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      const yStart = Math.floor((by * height) / bh);
      const yEnd = Math.min(height, Math.max(yStart + 1, Math.floor(((by + 1) * height) / bh)));
      for (let bx = 0; bx < bw; bx++) {
        const xStart = Math.floor((bx * width) / bw);
        const xEnd = Math.min(width, Math.max(xStart + 1, Math.floor(((bx + 1) * width) / bw)));
        let l1 = 0;
        let l2 = 0;
        let pixelCount = 0;
        for (let y = yStart; y < yEnd; y++) {
          let idx = (y * width + xStart) * 4;
          for (let x = xStart; x < xEnd; x++, idx += 4) {
            const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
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

        const top = bgLField[row0 + x0] * fx1 + bgLField[row0 + x1] * fx;
        const bot = bgLField[row1 + x0] * fx1 + bgLField[row1 + x1] * fx;
        let bgL = top * fy1 + bot * fy;
        if (bgL < minBg) bgL = minBg;

        const origL = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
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

        data[idx] = out;
        data[idx + 1] = out;
        data[idx + 2] = out;
      }
    }
    return;
  }

  // OPTIMIZED 3-CHANNEL COLOR PATH (preserves blue ink, red stamps, etc.)
  const coarseR = new Float32Array(bw * bh);
  const coarseG = new Float32Array(bw * bh);
  const coarseB = new Float32Array(bw * bh);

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

      for (let y = yStart; y < yEnd; y++) {
        let idx = (y * width + xStart) * 4;
        for (let x = xStart; x < xEnd; x++, idx += 4) {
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

  for (let j = 0; j < data.length; j += 4) {
    let r = data[j];
    let g = data[j + 1];
    let b = data[j + 2];

    const avg = (r + g + b) * 0.3333333;
    if (avg > 110) {
      if (r > g - 20 && r > b + 15) {
        const targetB = r < g ? r : g;
        b = b + (targetB - b) * 0.95;
      }
    }

    if (keepColor) {
      r = r >= whitePoint ? 255 : r <= blackPoint ? 0 : (r - blackPoint) * invRange;
      g = g >= whitePoint ? 255 : g <= blackPoint ? 0 : (g - blackPoint) * invRange;
      b = b >= whitePoint ? 255 : b <= blackPoint ? 0 : (b - blackPoint) * invRange;

      data[j] = (r + 0.5) | 0;
      data[j + 1] = (g + 0.5) | 0;
      data[j + 2] = (b + 0.5) | 0;
    } else {
      let gray = 0.299 * r + 0.587 * g + 0.114 * b;
      gray = gray >= whitePoint ? 255 : gray <= blackPoint ? 0 : (gray - blackPoint) * invRange;
      const finalGray = (gray + 0.5) | 0;
      data[j] = finalGray;
      data[j + 1] = finalGray;
      data[j + 2] = finalGray;
    }
  }
}

export function applyGrayscaleOrBwRaw(
  data: Uint8ClampedArray,
  mode: 'grayscale' | 'bw'
): void {
  const isBw = mode === 'bw';
  for (let j = 0; j < data.length; j += 4) {
    const gray = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    const out = isBw ? (gray > 150 ? 255 : 0) : (gray + 0.5) | 0;
    data[j] = out;
    data[j + 1] = out;
    data[j + 2] = out;
  }
}
