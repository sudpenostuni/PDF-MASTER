import {
  applyBindingShadowRemovalRaw,
  detectDeskewAnglesRaw,
  applyDeskewWithAnglesRaw,
  DEFAULT_DESKEW_OPTIONS,
} from './image-processors';
import type {
  RegisterProfile,
  RightAngle,
  HalfTrimMargins,
  SpreadOverrides,
  CoherenceFlag,
  CoherenceSuggestion,
  CoherenceCheckReport,
} from './register-types';

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface CropInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface RowAlignmentResult {
  /** Positive means right half should be shifted DOWN relative to left half */
  deltaYPct: number;
  /** 0–100 score indicating how strongly horizontal table lines align */
  lineContinuityScore: number;
}

export interface StitchHalfInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  rotation: RightAngle;
}

export interface StitchSpreadResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** X coordinate of the center join between Left and Right halves */
  seamX: number;
  detectedDeltaYPct: number;
  appliedDeltaYPct: number;
  lineContinuityScore: number;
  leftDetectedBorders: CropInsets;
  rightDetectedBorders: CropInsets;
  leftSkewAngle: number;
  rightSkewAngle: number;
  leftSkewConfidence: number;
  rightSkewConfidence: number;
}

export interface HalfCoherenceFeatures {
  spreadId: string;
  pageIndex: number;
  width: number;
  height: number;
  inkDensity: number;
  /** 16-bin vertical ink occupancy profile (0..1) */
  rowBands: Float32Array;
  /** 128-bin horizontal line energy near the inner seam */
  seamLineProfile: Float32Array;
  /** 32x32 zero-mean normalized perceptual fingerprint for duplicate detection */
  fingerprint: Float32Array;
  /** Ratio of top-18% ink/line energy vs bottom-18% (helps spot 180° flips) */
  topVsBottomHeaderRatio: number;
}

/**
 * Exact 90°/180°/270° clockwise rotation of an RGBA pixel buffer using 32-bit packed writes.
 */
export function rotateRgbaBuffer(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  rotation: RightAngle
): RgbaImage {
  const rot = (((rotation % 360) + 360) % 360) as RightAngle;
  if (rot === 0) {
    return { data: src, width, height };
  }

  const src32 = new Uint32Array(src.buffer, src.byteOffset, width * height);

  if (rot === 180) {
    const out = new Uint8ClampedArray(width * height * 4);
    const dst32 = new Uint32Array(out.buffer);
    const total = width * height;
    for (let i = 0; i < total; i++) {
      dst32[total - 1 - i] = src32[i];
    }
    return { data: out, width, height };
  }

  const dstW = height;
  const dstH = width;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const dst32 = new Uint32Array(out.buffer);

  if (rot === 90) {
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      const dstX = dstW - 1 - y;
      for (let x = 0; x < width; x++) {
        dst32[x * dstW + dstX] = src32[rowOff + x];
      }
    }
    return { data: out, width: dstW, height: dstH };
  }

  // 270° CW (-90° CCW)
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      dst32[(dstH - 1 - x) * dstW + y] = src32[rowOff + x];
    }
  }
  return { data: out, width: dstW, height: dstH };
}

/**
 * Detects dark scanner overscan bands and dark cloth book-cover borders along all 4 edges.
 * Stops immediately once consecutive bright paper margin rows/columns are encountered so
 * printed table frames and handwriting are never trimmed.
 */
export function detectBlackBorders(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  blackThreshold = 58,
  safetyMarginPx = 6
): CropInsets {
  if (width < 40 || height < 40) {
    return { top: 0, bottom: 0, left: 0, right: 0 };
  }

  // Threshold sensitivity 0..100 maps to dark luminance cutoff 45..160
  const sens = Math.max(0, Math.min(100, blackThreshold)) / 100;
  const darkCutoff = Math.round(45 + sens * 115);
  const brightCutoff = Math.max(155, Math.min(220, darkCutoff + 42));

  const maxHorizScan = Math.floor(width * 0.24);
  const maxVertScan = Math.floor(height * 0.24);
  const xStep = Math.max(1, Math.floor(width / 160));
  const yStep = Math.max(1, Math.floor(height / 160));
  const edgeGlitchAllowance = Math.min(6, Math.floor(Math.min(width, height) * 0.01));

  // Analyze row along middle 76% of width (avoids orthogonal corner borders skewing the check)
  const sampleX0 = Math.floor(width * 0.12);
  const sampleX1 = Math.ceil(width * 0.88);
  const sampleY0 = Math.floor(height * 0.12);
  const sampleY1 = Math.ceil(height * 0.88);

  const classifyRow = (y: number): 'dark' | 'bright' | 'mixed' => {
    let dark = 0;
    let bright = 0;
    let count = 0;
    const rowOff = y * width;
    for (let x = sampleX0; x < sampleX1; x += xStep) {
      const i = (rowOff + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) dark++;
      else if (lum >= brightCutoff) bright++;
      count++;
    }
    if (count === 0) return 'bright';
    if (dark / count >= 0.34) return 'dark';
    if (bright / count >= 0.78) return 'bright';
    return 'mixed';
  };

  const classifyCol = (x: number): 'dark' | 'bright' | 'mixed' => {
    let dark = 0;
    let bright = 0;
    let count = 0;
    for (let y = sampleY0; y < sampleY1; y += yStep) {
      const i = (y * width + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) dark++;
      else if (lum >= brightCutoff) bright++;
      count++;
    }
    if (count === 0) return 'bright';
    if (dark / count >= 0.34) return 'dark';
    if (bright / count >= 0.78) return 'bright';
    return 'mixed';
  };

  const scanEdge = (
    maxSteps: number,
    classifier: (idx: number) => 'dark' | 'bright' | 'mixed'
  ): number => {
    let sawDark = false;
    let lastDark = -1;
    let consecutiveBright = 0;

    for (let k = 0; k < maxSteps; k++) {
      const kind = classifier(k);
      if (kind === 'dark') {
        sawDark = true;
        lastDark = k;
        consecutiveBright = 0;
      } else if (kind === 'bright') {
        consecutiveBright++;
        if (sawDark && consecutiveBright >= 4) {
          break;
        }
        if (!sawDark && k >= edgeGlitchAllowance && consecutiveBright >= 4) {
          return 0;
        }
      } else {
        // Mixed dark/gray transition fringe immediately adjacent to a black band
        if (sawDark && k - lastDark <= 4) {
          lastDark = k;
        }
        consecutiveBright = 0;
      }
    }

    if (!sawDark || lastDark < 0) return 0;
    // Remove the dark band plus a tiny anti-fringe cleanup (scaled smoothly with safetyMarginPx)
    const extraClean = Math.max(0, Math.min(8, Math.round(safetyMarginPx * 0.5)));
    return Math.min(maxSteps, lastDark + 1 + extraClean);
  };

  const top = scanEdge(maxVertScan, (k) => classifyRow(k));
  const bottom = scanEdge(maxVertScan, (k) => classifyRow(height - 1 - k));
  const left = scanEdge(maxHorizScan, (k) => classifyCol(k));
  const right = scanEdge(maxHorizScan, (k) => classifyCol(width - 1 - k));

  // Safety guard: never crop more than 45% of total width or height
  const safeTop = top + bottom < height * 0.45 ? top : 0;
  const safeBottom = top + bottom < height * 0.45 ? bottom : 0;
  const safeLeft = left + right < width * 0.45 ? left : 0;
  const safeRight = left + right < width * 0.45 ? right : 0;

  return {
    top: safeTop,
    bottom: safeBottom,
    left: safeLeft,
    right: safeRight,
  };
}

function fillRectWhite(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): void {
  const cx0 = Math.max(0, Math.min(width, x0));
  const cx1 = Math.max(0, Math.min(width, x1));
  const cy0 = Math.max(0, Math.min(height, y0));
  const cy1 = Math.max(0, Math.min(height, y1));
  for (let y = cy0; y < cy1; y++) {
    let idx = (y * width + cx0) * 4;
    for (let x = cx0; x < cx1; x++) {
      rgba[idx] = 255;
      rgba[idx + 1] = 255;
      rgba[idx + 2] = 255;
      rgba[idx + 3] = 255;
      idx += 4;
    }
  }
}

function cropRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  insets: CropInsets
): RgbaImage {
  const x0 = Math.max(0, Math.min(width - 8, insets.left));
  const y0 = Math.max(0, Math.min(height - 8, insets.top));
  const x1 = Math.max(x0 + 8, Math.min(width, width - insets.right));
  const y1 = Math.max(y0 + 8, Math.min(height, height - insets.bottom));

  const newW = x1 - x0;
  const newH = y1 - y0;
  if (newW === width && newH === height) {
    return { data: src, width, height };
  }

  const out = new Uint8ClampedArray(newW * newH * 4);
  const rowBytes = newW * 4;
  for (let y = 0; y < newH; y++) {
    const srcStart = ((y0 + y) * width + x0) * 4;
    out.set(src.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }
  return { data: out, width: newW, height: newH };
}

/**
 * Applies auto black-border removal (crop or whiten) plus manual percentage trims
 * for a Left or Right register half-page.
 */
export function cleanAndTrimHalf(
  img: RgbaImage,
  side: 'left' | 'right',
  profile: RegisterProfile,
  trimOverride?: HalfTrimMargins
): { image: RgbaImage; detectedBorders: CropInsets } {
  const trim = trimOverride ?? (side === 'left' ? profile.leftTrim : profile.rightTrim);
  const detectedBorders = profile.autoTrimBlackBorders
    ? detectBlackBorders(
        img.data,
        img.width,
        img.height,
        profile.blackThreshold,
        profile.safetyMarginPx
      )
    : { top: 0, bottom: 0, left: 0, right: 0 };

  const manualTop = Math.round((Math.max(0, trim.top) / 100) * img.height);
  const manualBottom = Math.round((Math.max(0, trim.bottom) / 100) * img.height);
  const manualLeft = Math.round(
    (Math.max(0, side === 'left' ? trim.outer : trim.inner) / 100) * img.width
  );
  const manualRight = Math.round(
    (Math.max(0, side === 'left' ? trim.inner : trim.outer) / 100) * img.width
  );

  if (profile.borderMode === 'whiten') {
    const copy = new Uint8ClampedArray(img.data);
    if (detectedBorders.top > 0) {
      fillRectWhite(copy, img.width, img.height, 0, 0, img.width, detectedBorders.top);
    }
    if (detectedBorders.bottom > 0) {
      fillRectWhite(
        copy,
        img.width,
        img.height,
        0,
        img.height - detectedBorders.bottom,
        img.width,
        img.height
      );
    }
    if (detectedBorders.left > 0) {
      fillRectWhite(copy, img.width, img.height, 0, 0, detectedBorders.left, img.height);
    }
    if (detectedBorders.right > 0) {
      fillRectWhite(
        copy,
        img.width,
        img.height,
        img.width - detectedBorders.right,
        0,
        img.width,
        img.height
      );
    }
    const cropped = cropRgba(copy, img.width, img.height, {
      top: manualTop,
      bottom: manualBottom,
      left: manualLeft,
      right: manualRight,
    });
    return { image: cropped, detectedBorders };
  }

  // 'crop' mode: crop away both detected black overscan and explicit manual trims
  const cropped = cropRgba(img.data, img.width, img.height, {
    top: Math.max(detectedBorders.top, manualTop),
    bottom: Math.max(detectedBorders.bottom, manualBottom),
    left: Math.max(detectedBorders.left, manualLeft),
    right: Math.max(detectedBorders.right, manualRight),
  });
  return { image: cropped, detectedBorders };
}

/**
 * Extracts a 1D normalized horizontal table-line energy profile along the inner strip
 * adjacent to the center seam (right 30% of Left half, left 30% of Right half).
 */
export function extractSeamLineProfile(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  side: 'left' | 'right',
  bins = 256
): Float32Array {
  const profile = new Float32Array(bins);
  if (width < 12 || height < 16) return profile;

  const stripW = Math.max(8, Math.floor(width * 0.30));
  const x0 = side === 'left' ? Math.max(0, width - stripW - Math.floor(width * 0.02)) : Math.floor(width * 0.02);
  const x1 = Math.min(width - 1, x0 + stripW);
  const xStep = Math.max(1, Math.floor((x1 - x0) / 48));
  const counts = new Float32Array(bins);

  for (let y = 1; y < height - 1; y++) {
    const bin = Math.min(bins - 1, Math.floor((y / height) * bins));
    let rowGrad = 0;
    let rowDark = 0;
    let samples = 0;
    const prevOff = (y - 1) * width;
    const currOff = y * width;
    const nextOff = (y + 1) * width;

    for (let x = x0; x < x1; x += xStep) {
      const iP = (prevOff + x) * 4;
      const iC = (currOff + x) * 4;
      const iN = (nextOff + x) * 4;
      const lumP = (77 * rgba[iP] + 150 * rgba[iP + 1] + 29 * rgba[iP + 2]) >> 8;
      const lumC = (77 * rgba[iC] + 150 * rgba[iC + 1] + 29 * rgba[iC + 2]) >> 8;
      const lumN = (77 * rgba[iN] + 150 * rgba[iN + 1] + 29 * rgba[iN + 2]) >> 8;
      rowGrad += Math.abs(lumN - lumP);
      if (lumC < 195) rowDark += 255 - lumC;
      samples++;
    }

    if (samples > 0) {
      profile[bin] += (rowGrad * 0.65 + rowDark * 0.35) / samples;
      counts[bin] += 1;
    }
  }

  let mean = 0;
  for (let b = 0; b < bins; b++) {
    if (counts[b] > 0) profile[b] /= counts[b];
    mean += profile[b];
  }
  mean /= bins;

  let varSum = 0;
  for (let b = 0; b < bins; b++) {
    const d = profile[b] - mean;
    profile[b] = d;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / bins);
  if (std > 1e-4) {
    for (let b = 0; b < bins; b++) {
      profile[b] /= std;
    }
  } else {
    profile.fill(0);
  }

  return profile;
}

/**
 * Cross-correlates two 1D seam line profiles to find optimal vertical alignment shift ΔY (% of height)
 * and a 0–100 horizontal line continuity score.
 */
export function correlateSeamProfiles(
  leftProfile: Float32Array,
  rightProfile: Float32Array,
  maxShiftPct = 8
): RowAlignmentResult {
  const bins = Math.min(leftProfile.length, rightProfile.length);
  if (bins < 16) {
    return { deltaYPct: 0, lineContinuityScore: 50 };
  }

  const maxShiftBins = Math.max(1, Math.round((maxShiftPct / 100) * bins));
  let bestShift = 0;
  let bestCorr = -Infinity;

  // Compare left[y] with right[y - shift] (shifting right DOWN by +shift aligns right[y-shift] with left[y])
  for (let shift = -maxShiftBins; shift <= maxShiftBins; shift++) {
    const start = Math.max(0, shift);
    const end = Math.min(bins, bins + shift);
    const len = end - start;
    if (len < bins * 0.5) continue;

    let dot = 0;
    let normL = 0;
    let normR = 0;
    for (let y = start; y < end; y++) {
      const lv = leftProfile[y];
      const rv = rightProfile[y - shift];
      dot += lv * rv;
      normL += lv * lv;
      normR += rv * rv;
    }
    const denom = Math.sqrt(normL * normR);
    const corr = denom > 1e-6 ? dot / denom : 0;

    // Slight preference for smaller shifts on near-ties (prevents jumping by a full table row!)
    const penalty = Math.abs(shift) * 0.0025;
    if (corr - penalty > bestCorr) {
      bestCorr = corr - penalty;
      bestShift = shift;
    }
  }

  const rawCorr = Math.max(0, Math.min(1, bestCorr + Math.abs(bestShift) * 0.0025));
  const deltaYPct = Math.round(((bestShift / bins) * 100) * 100) / 100;
  const lineContinuityScore = Math.round(rawCorr * 100);

  return { deltaYPct, lineContinuityScore };
}

export function detectRowAlignment(
  left: RgbaImage,
  right: RgbaImage
): RowAlignmentResult {
  const leftProf = extractSeamLineProfile(left.data, left.width, left.height, 'left', 256);
  const rightProf = extractSeamLineProfile(right.data, right.width, right.height, 'right', 256);
  return correlateSeamProfiles(leftProf, rightProf, 8);
}

/**
 * Bilinearly resizes an RGBA image to target (dstW, dstH).
 */
function resizeRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): RgbaImage {
  if (srcW === dstW && srcH === dstH) {
    return { data: src, width: srcW, height: srcH };
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    const invFy = 1 - fy;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * dstW;

    for (let x = 0; x < dstW; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);
      const invFx = 1 - fx;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;
      const dstI = (dstRow + x) * 4;

      out[dstI] = (src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11 + 0.5) | 0;
      out[dstI + 1] =
        (src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11 + 0.5) | 0;
      out[dstI + 2] =
        (src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11 + 0.5) | 0;
      out[dstI + 3] = 255;
    }
  }
  return { data: out, width: dstW, height: dstH };
}

/**
 * Light post-deskew pass: whitens any tiny dark scanner triangle/sliver left along
 * the outer 3.5% perimeter after a tilted scan is rotated upright, without altering dimensions.
 */
function whitenResidualEdgeSlivers(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  blackThreshold: number
): void {
  if (width < 40 || height < 40) return;
  const sens = Math.max(0, Math.min(100, blackThreshold)) / 100;
  const darkCutoff = Math.round(45 + sens * 110);
  const maxBandX = Math.max(4, Math.min(36, Math.floor(width * 0.035)));
  const maxBandY = Math.max(4, Math.min(36, Math.floor(height * 0.035)));

  // Left and right outer strips: scan inward per row and whiten continuous dark pixels touching edge
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < maxBandX; x++) {
      const i = (rowOff + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) {
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      } else if (lum >= 185) {
        break;
      }
    }
    for (let x = width - 1; x >= width - maxBandX; x--) {
      const i = (rowOff + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) {
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      } else if (lum >= 185) {
        break;
      }
    }
  }

  // Top and bottom outer strips: scan inward per column
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < maxBandY; y++) {
      const i = (y * width + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) {
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      } else if (lum >= 185) {
        break;
      }
    }
    for (let y = height - 1; y >= height - maxBandY; y--) {
      const i = (y * width + x) * 4;
      const lum = (77 * rgba[i] + 150 * rgba[i + 1] + 29 * rgba[i + 2]) >> 8;
      if (lum <= darkCutoff) {
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      } else if (lum >= 185) {
        break;
      }
    }
  }
}

/**
 * Full deterministic spread reconstruction pipeline (worker-safe):
 * 1. Exact rotation (90°/180°/270°)
 * 2. Auto black-border detection (crop/whiten) + manual outer/inner trims (removes dark overscan BEFORE deskew)
 * 3. Geometric Auto-Deskew per half (Sobel + Radon table/border/text line detection + white-filled rotated margins)
 * 4. Post-deskew residual dark edge sliver whitening
 * 5. Height match + automatic horizontal row-line alignment (ΔY) + symmetric centered framing + seam feathering
 * 6. Optional adaptive binding shadow removal & paper normalization
 */
export function composeRegisterSpreadRaw(params: {
  left: StitchHalfInput | null;
  right: StitchHalfInput | null;
  profile: RegisterProfile;
  overrides?: SpreadOverrides;
  applyShadow: boolean;
}): StitchSpreadResult {
  const { left, right, profile, overrides, applyShadow } = params;

  const effectiveDeskewOpts = {
    ...DEFAULT_DESKEW_OPTIONS,
    ...(profile.deskewOptions ?? {}),
    pageMode: 'full' as const,
  };

  const prepareHalf = (
    input: StitchHalfInput,
    side: 'left' | 'right'
  ): {
    image: RgbaImage;
    detectedBorders: CropInsets;
    skewAngle: number;
    skewConfidence: number;
  } => {
    const rotated = rotateRgbaBuffer(input.rgba, input.width, input.height, input.rotation);
    const trimOverride = side === 'left' ? overrides?.leftTrim : overrides?.rightTrim;

    // 1. Remove gross black overscan borders first so dark scanner lids never bias geometric skew lines
    const cleaned = cleanAndTrimHalf(rotated, side, profile, trimOverride);
    let img = cleaned.image;
    let skewAngle = 0;
    let skewConfidence = 0;

    // 2. Geometric Auto-Deskew using the full Sobel/Radon engine (fills rotated margins with pure white)
    if (profile.autoDeskewHalves) {
      const deskewCopy =
        img.data === input.rgba ? new Uint8ClampedArray(img.data) : img.data;
      const detection = detectDeskewAnglesRaw(
        deskewCopy,
        img.width,
        img.height,
        effectiveDeskewOpts
      );
      applyDeskewWithAnglesRaw(
        deskewCopy,
        img.width,
        img.height,
        detection,
        effectiveDeskewOpts
      );
      skewAngle = detection.appliedAngle;
      skewConfidence = detection.confidence;

      // 3. Clean any thin residual dark triangles left at outer perimeter after rotating upright
      if (profile.autoTrimBlackBorders && Math.abs(skewAngle) >= 0.15) {
        whitenResidualEdgeSlivers(
          deskewCopy,
          img.width,
          img.height,
          profile.blackThreshold
        );
      }

      img = { data: deskewCopy, width: img.width, height: img.height };
    }

    return {
      image: img,
      detectedBorders: cleaned.detectedBorders,
      skewAngle,
      skewConfidence,
    };
  };

  const zeroCrop: CropInsets = { top: 0, bottom: 0, left: 0, right: 0 };

  // Handle single-half spreads cleanly (e.g. cover page or missing partner half)
  if (!left && !right) {
    const empty = new Uint8ClampedArray(400 * 300 * 4).fill(255);
    return {
      rgba: empty,
      width: 400,
      height: 300,
      seamX: 200,
      detectedDeltaYPct: 0,
      appliedDeltaYPct: 0,
      lineContinuityScore: 0,
      leftDetectedBorders: zeroCrop,
      rightDetectedBorders: zeroCrop,
      leftSkewAngle: 0,
      rightSkewAngle: 0,
      leftSkewConfidence: 0,
      rightSkewConfidence: 0,
    };
  }

  if (left && !right) {
    const prepL = prepareHalf(left, 'left');
    const halfData =
      prepL.image.data === left.rgba
        ? new Uint8ClampedArray(prepL.image.data)
        : prepL.image.data;
    if (applyShadow && profile.enableShadowRemoval && !overrides?.skipShadowRemoval) {
      applyBindingShadowRemovalRaw(
        halfData,
        prepL.image.width,
        prepL.image.height,
        profile.shadowOptions
      );
    }
    const outW = prepL.image.width * 2;
    const outH = prepL.image.height;
    const outData = new Uint8ClampedArray(outW * outH * 4).fill(255);
    const rowBytes = prepL.image.width * 4;
    for (let y = 0; y < outH; y++) {
      outData.set(halfData.subarray(y * rowBytes, (y + 1) * rowBytes), y * outW * 4);
    }
    return {
      rgba: outData,
      width: outW,
      height: outH,
      seamX: prepL.image.width,
      detectedDeltaYPct: 0,
      appliedDeltaYPct: 0,
      lineContinuityScore: 0,
      leftDetectedBorders: prepL.detectedBorders,
      rightDetectedBorders: zeroCrop,
      leftSkewAngle: prepL.skewAngle,
      rightSkewAngle: 0,
      leftSkewConfidence: prepL.skewConfidence,
      rightSkewConfidence: 0,
    };
  }

  if (!left && right) {
    const prepR = prepareHalf(right, 'right');
    const halfData =
      prepR.image.data === right.rgba
        ? new Uint8ClampedArray(prepR.image.data)
        : prepR.image.data;
    if (applyShadow && profile.enableShadowRemoval && !overrides?.skipShadowRemoval) {
      applyBindingShadowRemovalRaw(
        halfData,
        prepR.image.width,
        prepR.image.height,
        profile.shadowOptions
      );
    }
    const outW = prepR.image.width * 2;
    const outH = prepR.image.height;
    const outData = new Uint8ClampedArray(outW * outH * 4).fill(255);
    const rowBytes = prepR.image.width * 4;
    const rightByteOffset = prepR.image.width * 4;
    for (let y = 0; y < outH; y++) {
      outData.set(
        halfData.subarray(y * rowBytes, (y + 1) * rowBytes),
        y * outW * 4 + rightByteOffset
      );
    }
    return {
      rgba: outData,
      width: outW,
      height: outH,
      seamX: prepR.image.width,
      detectedDeltaYPct: 0,
      appliedDeltaYPct: 0,
      lineContinuityScore: 0,
      leftDetectedBorders: zeroCrop,
      rightDetectedBorders: prepR.detectedBorders,
      leftSkewAngle: 0,
      rightSkewAngle: prepR.skewAngle,
      leftSkewConfidence: 0,
      rightSkewConfidence: prepR.skewConfidence,
    };
  }

  // Both Left and Right halves present
  const prepL = prepareHalf(left!, 'left');
  const prepR = prepareHalf(right!, 'right');

  const imgL = prepL.image;
  const rightScalePct = overrides?.rightScalePct ?? profile.defaultRightScalePct;
  const targetRightH = Math.max(
    16,
    Math.round(imgL.height * (Math.max(85, Math.min(115, rightScalePct)) / 100))
  );
  const targetRightW = Math.max(
    16,
    Math.round(prepR.image.width * (targetRightH / Math.max(1, prepR.image.height)))
  );
  const imgR = resizeRgbaBilinear(
    prepR.image.data,
    prepR.image.width,
    prepR.image.height,
    targetRightW,
    targetRightH
  );

  // Automatic horizontal row-line correlation across the center seam (on deskewed upright halves!)
  const alignment = detectRowAlignment(imgL, imgR);
  const manualOffsetPct =
    overrides?.verticalOffsetPct !== undefined
      ? overrides.verticalOffsetPct
      : profile.defaultVerticalOffsetPct;
  const appliedDeltaYPct =
    (profile.autoAlignRows ? alignment.deltaYPct : 0) + manualOffsetPct;

  const deltaYPx = Math.round((appliedDeltaYPct / 100) * imgL.height);

  // Seam gap (positive = white gap, negative = overlap cross-fade)
  const seamGapPct = overrides?.seamGapPct ?? profile.seamGapPct;
  const seamGapPx = Math.round((seamGapPct / 100) * Math.min(imgL.width, imgR.width));

  const outW = Math.max(32, imgL.width + imgR.width + seamGapPx);
  const outH = Math.max(imgL.height, imgR.height);

  const out = new Uint8ClampedArray(outW * outH * 4);
  out.fill(255); // Pure white archival paper background for any offset strip

  // Symmetric vertical placement keeps table horizon centered consistently across all spreads
  const halfShift = Math.round(deltaYPx / 2);
  const leftOffsetY = Math.round((outH - imgL.height) / 2) - halfShift;
  const rightOffsetY = Math.round((outH - imgR.height) / 2) + (deltaYPx - halfShift);
  const rightStartX = Math.max(0, imgL.width + seamGapPx);

  // Blit Left half
  const leftRowBytes = imgL.width * 4;
  for (let y = 0; y < imgL.height; y++) {
    const dstY = y + leftOffsetY;
    if (dstY < 0 || dstY >= outH) continue;
    const srcStart = y * leftRowBytes;
    const dstStart = dstY * outW * 4;
    out.set(imgL.data.subarray(srcStart, srcStart + leftRowBytes), dstStart);
  }

  // Blit Right half (with smooth cross-fade if seamGapPx < 0 overlap)
  const overlapW = seamGapPx < 0 ? Math.min(-seamGapPx, imgL.width, imgR.width) : 0;
  for (let y = 0; y < imgR.height; y++) {
    const dstY = y + rightOffsetY;
    if (dstY < 0 || dstY >= outH) continue;
    const srcRow = y * imgR.width;
    const dstRow = dstY * outW;

    for (let x = 0; x < imgR.width; x++) {
      const dstX = rightStartX + x;
      if (dstX < 0 || dstX >= outW) continue;
      const srcI = (srcRow + x) * 4;
      const dstI = (dstRow + dstX) * 4;

      if (x < overlapW && dstX < imgL.width) {
        const t = (x + 0.5) / overlapW;
        const invT = 1 - t;
        out[dstI] = (out[dstI] * invT + imgR.data[srcI] * t + 0.5) | 0;
        out[dstI + 1] = (out[dstI + 1] * invT + imgR.data[srcI + 1] * t + 0.5) | 0;
        out[dstI + 2] = (out[dstI + 2] * invT + imgR.data[srcI + 2] * t + 0.5) | 0;
        out[dstI + 3] = 255;
      } else {
        out[dstI] = imgR.data[srcI];
        out[dstI + 1] = imgR.data[srcI + 1];
        out[dstI + 2] = imgR.data[srcI + 2];
        out[dstI + 3] = 255;
      }
    }
  }

  const seamX = Math.round(imgL.width + seamGapPx / 2);

  // Optional soft feather along exact vertical join line to soften hard paper seam step
  const feather = Math.max(0, Math.min(20, Math.round(profile.seamFeatherPx)));
  if (feather > 0 && seamX > feather && seamX < outW - feather) {
    for (let y = 0; y < outH; y++) {
      const rowOff = y * outW;
      const lIdx = (rowOff + (seamX - feather)) * 4;
      const rIdx = (rowOff + (seamX + feather)) * 4;
      // Only gently blend paper-like bright pixels on the seam; never blur dark ink strokes
      const lumL = (77 * out[lIdx] + 150 * out[lIdx + 1] + 29 * out[lIdx + 2]) >> 8;
      const lumR = (77 * out[rIdx] + 150 * out[rIdx + 1] + 29 * out[rIdx + 2]) >> 8;
      if (lumL > 155 && lumR > 155) {
        for (let dx = -feather + 1; dx < feather; dx++) {
          const px = seamX + dx;
          const idx = (rowOff + px) * 4;
          const curLum = (77 * out[idx] + 150 * out[idx + 1] + 29 * out[idx + 2]) >> 8;
          if (curLum > 140) {
            const dist = Math.abs(dx) / feather;
            const blend = (1 - dist) * 0.45;
            const targetR = (out[lIdx] + out[rIdx]) * 0.5;
            const targetG = (out[lIdx + 1] + out[rIdx + 1]) * 0.5;
            const targetB = (out[lIdx + 2] + out[rIdx + 2]) * 0.5;
            out[idx] = (out[idx] * (1 - blend) + targetR * blend + 0.5) | 0;
            out[idx + 1] = (out[idx + 1] * (1 - blend) + targetG * blend + 0.5) | 0;
            out[idx + 2] = (out[idx + 2] * (1 - blend) + targetB * blend + 0.5) | 0;
          }
        }
      }
    }
  }

  // Optional adaptive binding shadow removal & paper normalization
  if (applyShadow && profile.enableShadowRemoval && !overrides?.skipShadowRemoval) {
    applyBindingShadowRemovalRaw(out, outW, outH, profile.shadowOptions);
  }

  return {
    rgba: out,
    width: outW,
    height: outH,
    seamX,
    detectedDeltaYPct: alignment.deltaYPct,
    appliedDeltaYPct,
    lineContinuityScore: alignment.lineContinuityScore,
    leftDetectedBorders: prepL.detectedBorders,
    rightDetectedBorders: prepR.detectedBorders,
    leftSkewAngle: prepL.skewAngle,
    rightSkewAngle: prepR.skewAngle,
    leftSkewConfidence: prepL.skewConfidence,
    rightSkewConfidence: prepR.skewConfidence,
  };
}

/**
 * Extracts compact coherence features from a low-res rotated+trimmed half-page (~260px wide)
 * for fast whole-register scan-error verification (blank/written mismatch, row mismatch,
 * accidental duplicate scans, and 180° orientation flips).
 */
export function extractHalfCoherenceFeatures(
  spreadId: string,
  pageIndex: number,
  img: RgbaImage,
  side: 'left' | 'right'
): HalfCoherenceFeatures {
  const { data, width, height } = img;
  const rowBands = new Float32Array(16);
  const bandCounts = new Float32Array(16);

  // Exclude outer 8% margins to measure true table/handwriting occupancy
  const x0 = Math.floor(width * 0.08);
  const x1 = Math.ceil(width * 0.92);
  const y0 = Math.floor(height * 0.06);
  const y1 = Math.ceil(height * 0.94);

  let totalInk = 0;
  let totalPixels = 0;
  let topHeaderInk = 0;
  let topHeaderPixels = 0;
  let botHeaderInk = 0;
  let botHeaderPixels = 0;

  const topLimit = Math.floor(height * 0.18);
  const botLimit = Math.floor(height * 0.82);

  for (let y = y0; y < y1; y++) {
    const band = Math.min(15, Math.floor(((y - y0) / Math.max(1, y1 - y0)) * 16));
    const rowOff = y * width;
    for (let x = x0; x < x1; x++) {
      const i = (rowOff + x) * 4;
      const lum = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
      const isInk = lum < 168 ? 1 : 0;
      totalInk += isInk;
      totalPixels++;
      rowBands[band] += isInk;
      bandCounts[band]++;

      if (y < topLimit) {
        topHeaderInk += isInk;
        topHeaderPixels++;
      } else if (y >= botLimit) {
        botHeaderInk += isInk;
        botHeaderPixels++;
      }
    }
  }

  for (let b = 0; b < 16; b++) {
    if (bandCounts[b] > 0) rowBands[b] /= bandCounts[b];
  }

  const inkDensity = totalPixels > 0 ? totalInk / totalPixels : 0;
  const topDens = topHeaderPixels > 0 ? topHeaderInk / topHeaderPixels : 0;
  const botDens = botHeaderPixels > 0 ? botHeaderInk / botHeaderPixels : 0;
  const topVsBottomHeaderRatio = (topDens + 0.01) / (botDens + 0.01);

  const seamLineProfile = extractSeamLineProfile(data, width, height, side, 128);

  // Build 32x32 zero-mean unit-norm fingerprint for duplicate detection
  const fpSize = 32;
  const fingerprint = new Float32Array(fpSize * fpSize);
  let mean = 0;
  for (let fy = 0; fy < fpSize; fy++) {
    const sy = Math.min(height - 1, Math.floor(((fy + 0.5) / fpSize) * height));
    const rowOff = sy * width;
    for (let fx = 0; fx < fpSize; fx++) {
      const sx = Math.min(width - 1, Math.floor(((fx + 0.5) / fpSize) * width));
      const i = (rowOff + sx) * 4;
      const lum = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
      fingerprint[fy * fpSize + fx] = lum;
      mean += lum;
    }
  }
  mean /= fingerprint.length;
  let normSq = 0;
  for (let k = 0; k < fingerprint.length; k++) {
    const v = fingerprint[k] - mean;
    fingerprint[k] = v;
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  if (norm > 1e-4) {
    for (let k = 0; k < fingerprint.length; k++) fingerprint[k] /= norm;
  } else {
    fingerprint.fill(0);
  }

  return {
    spreadId,
    pageIndex,
    width,
    height,
    inkDensity,
    rowBands,
    seamLineProfile,
    fingerprint,
    topVsBottomHeaderRatio,
  };
}

function dotNormalized(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

function computeBandCorrelation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;

  let dot = 0;
  let varA = 0;
  let varB = 0;
  let absDiffSum = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    dot += da * db;
    varA += da * da;
    varB += db * db;
    absDiffSum += Math.abs(a[i] - b[i]);
  }
  const denom = Math.sqrt(varA * varB);
  const pearson = denom > 1e-5 ? Math.max(0, dot / denom) : 0.65;
  const densityCloseness = Math.max(0, 1 - (absDiffSum / n) * 8);
  return Math.round((pearson * 0.65 + densityCloseness * 0.35) * 100);
}

function scorePairQuick(
  left: HalfCoherenceFeatures,
  right: HalfCoherenceFeatures
): {
  score: number;
  lineContinuityScore: number;
  contentBandCorrelation: number;
  detectedDeltaYPct: number;
  emptyVsWritten: boolean;
} {
  const align = correlateSeamProfiles(left.seamLineProfile, right.seamLineProfile, 8);
  const bandCorr = computeBandCorrelation(left.rowBands, right.rowBands);

  const lBlank = left.inkDensity < 0.026;
  const rBlank = right.inkDensity < 0.026;
  const lWritten = left.inkDensity > 0.055;
  const rWritten = right.inkDensity > 0.055;
  const emptyVsWritten = (lBlank && rWritten) || (rBlank && lWritten);

  const deltaPenalty = Math.min(30, Math.max(0, (Math.abs(align.deltaYPct) - 1.8) * 6));
  let score = Math.round(align.lineContinuityScore * 0.55 + bandCorr * 0.45 - deltaPenalty);
  if (emptyVsWritten) {
    score = Math.min(score, 22);
  }
  if (lBlank && rBlank) {
    // Both halves blank/crossed-out together -> coherent pair!
    score = Math.max(score, 82);
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    lineContinuityScore: align.lineContinuityScore,
    contentBandCorrelation: bandCorr,
    detectedDeltaYPct: align.deltaYPct,
    emptyVsWritten,
  };
}

/**
 * Evaluates full-register SX ↔ DX coherence across all spreads, including duplicate scan
 * detection and ±1 look-ahead mismatch diagnosis to pinpoint scan skips or double-scans.
 */
export function evaluateRegisterCoherence(
  spreads: Array<{
    id: string;
    verifiedOk?: boolean;
    left: HalfCoherenceFeatures | null;
    right: HalfCoherenceFeatures | null;
  }>
): CoherenceCheckReport[] {
  const reports: CoherenceCheckReport[] = [];

  for (let i = 0; i < spreads.length; i++) {
    const sp = spreads[i];
    const flags: CoherenceFlag[] = [];

    if (!sp.left || !sp.right) {
      flags.push('missing_half');
      reports.push({
        spreadId: sp.id,
        status: sp.verifiedOk ? 'verified' : 'error',
        score: 0,
        lineContinuityScore: 0,
        contentBandCorrelation: 0,
        detectedDeltaYPct: 0,
        leftInkDensity: sp.left?.inkDensity ?? 0,
        rightInkDensity: sp.right?.inkDensity ?? 0,
        flags,
        summary: !sp.left ? 'Manca la facciata Sinistra (SX).' : 'Manca la facciata Destra (DX).',
        suggestion: !sp.left
          ? {
              type: 'insert_blank_left',
              message: 'Inserisci uno slot vuoto a sinistra o assegna la pagina mancante.',
            }
          : {
              type: 'insert_blank_right',
              message: 'Inserisci uno slot vuoto a destra o assegna la pagina mancante.',
            },
      });
      continue;
    }

    const base = scorePairQuick(sp.left, sp.right);

    // Check consecutive duplicate scans inside Left stream or Right stream
    let dupLeft = false;
    let dupRight = false;
    if (i > 0) {
      const prev = spreads[i - 1];
      if (prev.left && sp.left.inkDensity > 0.025 && prev.left.inkDensity > 0.025) {
        const simL = dotNormalized(prev.left.fingerprint, sp.left.fingerprint);
        if (simL > 0.935) {
          dupLeft = true;
          flags.push('duplicate_left');
        }
      }
      if (prev.right && sp.right.inkDensity > 0.025 && prev.right.inkDensity > 0.025) {
        const simR = dotNormalized(prev.right.fingerprint, sp.right.fingerprint);
        if (simR > 0.935) {
          dupRight = true;
          flags.push('duplicate_right');
        }
      }
    }

    if (base.emptyVsWritten) {
      flags.push('empty_vs_written');
    }
    if (Math.abs(base.detectedDeltaYPct) > 3.8) {
      flags.push('large_delta_y');
    }
    if (base.lineContinuityScore < 34 || base.contentBandCorrelation < 28) {
      flags.push('row_mismatch');
    }

    // Orientation anomaly: strong opposite top-vs-bottom header density ratio
    const lr = sp.left.topVsBottomHeaderRatio;
    const rr = sp.right.topVsBottomHeaderRatio;
    if ((lr > 1.75 && rr < 0.6) || (rr > 1.75 && lr < 0.6)) {
      flags.push('orientation_suspect');
    }

    // Compute final status & actionable ±1 look-ahead suggestion
    let finalScore = base.score;
    if (dupLeft || dupRight) finalScore = Math.min(finalScore, 20);
    if (flags.includes('orientation_suspect')) finalScore = Math.min(finalScore, 42);

    let status: CoherenceCheckReport['status'] = 'ok';
    if (sp.verifiedOk) {
      status = 'verified';
    } else if (
      flags.includes('empty_vs_written') ||
      flags.includes('duplicate_left') ||
      flags.includes('duplicate_right') ||
      finalScore < 38
    ) {
      status = 'error';
    } else if (flags.length > 0 || finalScore < 58) {
      status = 'warning';
    }

    let suggestion: CoherenceSuggestion | undefined;
    if (dupLeft) {
      suggestion = {
        type: 'remove_left',
        message: `Pag. ${sp.left.pageIndex + 1} SX sembra identica alla precedente (doppia scansione): rimuovila per riallineare la sequenza.`,
      };
    } else if (dupRight) {
      suggestion = {
        type: 'remove_right',
        message: `Pag. ${sp.right.pageIndex + 1} DX sembra identica alla precedente (doppia scansione): rimuovila per riallineare la sequenza.`,
      };
    } else if (status === 'error' || status === 'warning') {
      // ±1 look-ahead check against adjacent spreads
      const nextSpread = i + 1 < spreads.length ? spreads[i + 1] : null;
      const altLeftWithNextRight =
        nextSpread?.right ? scorePairQuick(sp.left, nextSpread.right) : null;
      const altNextLeftWithRight =
        nextSpread?.left ? scorePairQuick(nextSpread.left, sp.right) : null;

      if (
        altLeftWithNextRight &&
        altLeftWithNextRight.score >= base.score + 16 &&
        altLeftWithNextRight.score >= 58
      ) {
        suggestion = {
          type: 'remove_right',
          message: `Pag. ${sp.left.pageIndex + 1} SX combacia molto meglio con pag. ${nextSpread!.right!.pageIndex + 1} DX (${altLeftWithNextRight.score}%): probabile pagina DX in più o SX saltata.`,
          improvedScore: altLeftWithNextRight.score,
        };
      } else if (
        altNextLeftWithRight &&
        altNextLeftWithRight.score >= base.score + 16 &&
        altNextLeftWithRight.score >= 58
      ) {
        suggestion = {
          type: 'remove_left',
          message: `Pag. ${sp.right.pageIndex + 1} DX combacia molto meglio con pag. ${nextSpread!.left!.pageIndex + 1} SX (${altNextLeftWithRight.score}%): probabile pagina SX in più o DX saltata.`,
          improvedScore: altNextLeftWithRight.score,
        };
      } else if (flags.includes('orientation_suspect')) {
        suggestion = {
          type: lr < rr ? 'rotate_left_180' : 'rotate_right_180',
          message:
            lr < rr
              ? 'La facciata Sinistra sembra capovolta di 180° rispetto alla Destra.'
              : 'La facciata Destra sembra capovolta di 180° rispetto alla Sinistra.',
        };
      } else if (flags.includes('empty_vs_written')) {
        const leftIsBlank = sp.left.inkDensity < sp.right.inkDensity;
        suggestion = {
          type: leftIsBlank ? 'insert_blank_right' : 'insert_blank_left',
          message: leftIsBlank
            ? 'Facciata SX vuota/barrata accoppiata a DX scritta: verifica se manca una pagina vuota in DX.'
            : 'Facciata DX vuota/barrata accoppiata a SX scritta: verifica se manca una pagina vuota in SX.',
        };
      }
    }

    const summaryParts: string[] = [];
    if (dupLeft) summaryParts.push('Possibile doppia scansione SX');
    if (dupRight) summaryParts.push('Possibile doppia scansione DX');
    if (flags.includes('empty_vs_written')) summaryParts.push('Facciata vuota/barrata contro scritta');
    if (flags.includes('orientation_suspect')) summaryParts.push('Possibile rotazione 180° errata');
    if (flags.includes('large_delta_y')) {
      summaryParts.push(`Scarto verticale righe elevato (${base.detectedDeltaYPct > 0 ? '+' : ''}${base.detectedDeltaYPct.toFixed(1)}%)`);
    }
    if (flags.includes('row_mismatch')) summaryParts.push('Bassa continuità righe SX↔DX');

    reports.push({
      spreadId: sp.id,
      status,
      score: finalScore,
      lineContinuityScore: base.lineContinuityScore,
      contentBandCorrelation: base.contentBandCorrelation,
      detectedDeltaYPct: base.detectedDeltaYPct,
      leftInkDensity: Math.round(sp.left.inkDensity * 1000) / 10,
      rightInkDensity: Math.round(sp.right.inkDensity * 1000) / 10,
      flags,
      summary:
        summaryParts.length > 0
          ? summaryParts.join(' · ')
          : `Coerenza regolare (${finalScore}% · righe ${base.lineContinuityScore}%)`,
      suggestion,
    });
  }

  return reports;
}
