import {
  type ShadowRemovalOptions,
  type ShadowOutputQuality,
  type CpuPowerMode,
  type DeskewOptions,
  DEFAULT_SHADOW_REMOVAL_OPTIONS,
  DEFAULT_DESKEW_OPTIONS,
} from './image-processors';

export type RightAngle = 0 | 90 | 180 | 270;

export type RegisterPairingMode =
  | 'two_files'
  | 'single_alternating'
  | 'single_halves';

export type BlackBorderMode = 'crop' | 'whiten';

export interface HalfTrimMargins {
  /** Top trim percentage (0–20) */
  top: number;
  /** Bottom trim percentage (0–20) */
  bottom: number;
  /** Outer page edge trim percentage (left edge of SX, right edge of DX) (0–20) */
  outer: number;
  /** Inner spine/seam trim percentage (right edge of SX, left edge of DX) (0–20) */
  inner: number;
}

export interface RegisterProfile {
  id: string;
  name: string;
  notes: string;
  updatedAt: string;
  isBuiltIn?: boolean;

  // 1. Input & Orientation rules (independent odd/even for SX & DX)
  pairingMode: RegisterPairingMode;
  swapAlternatingStart: boolean;
  /** Rotation applied to odd 1-based pages (1, 3, 5...) of Left half */
  leftOddRotation: RightAngle;
  /** Rotation applied to even 1-based pages (2, 4, 6...) of Left half */
  leftEvenRotation: RightAngle;
  /** Rotation applied to odd 1-based pages (1, 3, 5...) of Right half */
  rightOddRotation: RightAngle;
  /** Rotation applied to even 1-based pages (2, 4, 6...) of Right half */
  rightEvenRotation: RightAngle;

  // 2. Black overscan border detection & manual edge trim
  autoTrimBlackBorders: boolean;
  /** 0–100 sensitivity (higher = trims lighter gray/cloth borders as well) */
  blackThreshold: number;
  borderMode: BlackBorderMode;
  /** Safety margin in pixels kept outside detected paper boundary */
  safetyMarginPx: number;
  leftTrim: HalfTrimMargins;
  rightTrim: HalfTrimMargins;

  // 3. Geometric Deskew, Row alignment & stitching
  autoAlignRows: boolean;
  autoDeskewHalves: boolean;
  deskewOptions: DeskewOptions;
  /** Vertical offset applied to Right half relative to Left half (in preview-normalized % of height, -8 to +8) */
  defaultVerticalOffsetPct: number;
  /** Right half vertical scale match in % (94–106, 100 = exact height match) */
  defaultRightScalePct: number;
  /** Seam overlap/gap in % of half width (-4 = overlap, 0 = flush, +2 = white gap) */
  seamGapPct: number;
  /** Soft white feather along seam junction in px (0–18) */
  seamFeatherPx: number;

  // 4. Binding shadow & paper normalization
  enableShadowRemoval: boolean;
  shadowOptions: ShadowRemovalOptions;

  // 5. Export settings
  qualityMode: ShadowOutputQuality;
  uniformPageSize: boolean;
  cpuPower: CpuPowerMode;
}

export interface SourcePdfDocument {
  id: string;
  name: string;
  role: 'left' | 'right' | 'combined';
  data: ArrayBuffer;
  pageCount: number;
}

export interface SpreadHalfSlot {
  fileId: string;
  /** 0-based page index in source PDF */
  pageIndex: number;
  /** Optional explicit rotation override (0, 90, 180, 270) ignoring profile odd/even rule */
  rotationOverride?: RightAngle;
}

export interface SpreadOverrides {
  verticalOffsetPct?: number;
  rightScalePct?: number;
  seamGapPct?: number;
  leftTrim?: HalfTrimMargins;
  rightTrim?: HalfTrimMargins;
  skipShadowRemoval?: boolean;
}

export interface SpreadPair {
  id: string;
  left: SpreadHalfSlot | null;
  right: SpreadHalfSlot | null;
  included: boolean;
  verifiedOk?: boolean;
  overrides?: SpreadOverrides;
}

export type CoherenceFlag =
  | 'missing_half'
  | 'empty_vs_written'
  | 'duplicate_left'
  | 'duplicate_right'
  | 'row_mismatch'
  | 'large_delta_y'
  | 'orientation_suspect';

export type CoherenceSuggestionType =
  | 'insert_blank_left'
  | 'insert_blank_right'
  | 'remove_left'
  | 'remove_right'
  | 'rotate_left_180'
  | 'rotate_right_180';

export interface CoherenceSuggestion {
  type: CoherenceSuggestionType;
  message: string;
  improvedScore?: number;
}

export interface CoherenceCheckReport {
  spreadId: string;
  status: 'ok' | 'warning' | 'error' | 'verified';
  /** Overall coherence score 0–100 */
  score: number;
  lineContinuityScore: number;
  contentBandCorrelation: number;
  /** Detected vertical shift in % of page height */
  detectedDeltaYPct: number;
  leftInkDensity: number;
  rightInkDensity: number;
  flags: CoherenceFlag[];
  summary: string;
  suggestion?: CoherenceSuggestion;
}

export const DEFAULT_HALF_TRIM: HalfTrimMargins = {
  top: 0,
  bottom: 0,
  outer: 0,
  inner: 1.0,
};

export const DEFAULT_REGISTER_DESKEW_OPTIONS: DeskewOptions = {
  ...DEFAULT_DESKEW_OPTIONS,
  pageMode: 'full',
  maxAngle: 8,
  geometryMode: 'all',
  minAngleThreshold: 0.15,
  manualOffset: 0,
  autoCrop: false,
  cpuPower: 'max',
};

export const BUILT_IN_REGISTER_PROFILES: RegisterProfile[] = [
  {
    id: 'ostuni-edilizia-alternato-90',
    name: 'Registro Edilizia Ostuni (Alternato ±90°)',
    notes:
      'Default PDF Unico Alternato (1-SX, 2-DX...) con rotazioni pari/dispari ±90°, rimozione bande nere, Deskew Geometrico automatico e pulizia ombra.',
    updatedAt: '2026-01-02T00:00:00.000Z',
    isBuiltIn: true,
    pairingMode: 'single_alternating',
    swapAlternatingStart: false,
    leftOddRotation: 90,
    leftEvenRotation: 270,
    rightOddRotation: 90,
    rightEvenRotation: 270,
    autoTrimBlackBorders: true,
    blackThreshold: 58,
    borderMode: 'crop',
    safetyMarginPx: 6,
    leftTrim: { top: 0, bottom: 0, outer: 0, inner: 1.5 },
    rightTrim: { top: 0, bottom: 0, outer: 0, inner: 1.5 },
    autoAlignRows: true,
    autoDeskewHalves: true,
    deskewOptions: { ...DEFAULT_REGISTER_DESKEW_OPTIONS },
    defaultVerticalOffsetPct: 0,
    defaultRightScalePct: 100,
    seamGapPct: 0,
    seamFeatherPx: 4,
    enableShadowRemoval: true,
    shadowOptions: {
      ...DEFAULT_SHADOW_REMOVAL_OPTIONS,
      strength: 85,
      whiteCleanup: 55,
      inkContrast: 35,
      detailMode: 'standard',
      keepColor: true,
      cleanCenterGutter: false,
      qualityMode: 'original',
      cpuPower: 'max',
    },
    qualityMode: 'original',
    uniformPageSize: true,
    cpuPower: 'max',
  },
  {
    id: 'registro-pdf-unico-alternato',
    name: 'PDF Unico Alternato (Orientamento 0°)',
    notes:
      'Un solo file PDF con facciate sinistra e destra alternate già dritte (0°), Deskew Geometrico automatico e allineamento righe.',
    updatedAt: '2026-01-02T00:00:00.000Z',
    isBuiltIn: true,
    pairingMode: 'single_alternating',
    swapAlternatingStart: false,
    leftOddRotation: 0,
    leftEvenRotation: 0,
    rightOddRotation: 0,
    rightEvenRotation: 0,
    autoTrimBlackBorders: true,
    blackThreshold: 55,
    borderMode: 'crop',
    safetyMarginPx: 6,
    leftTrim: { top: 0, bottom: 0, outer: 0, inner: 1.0 },
    rightTrim: { top: 0, bottom: 0, outer: 0, inner: 1.0 },
    autoAlignRows: true,
    autoDeskewHalves: true,
    deskewOptions: { ...DEFAULT_REGISTER_DESKEW_OPTIONS },
    defaultVerticalOffsetPct: 0,
    defaultRightScalePct: 100,
    seamGapPct: 0,
    seamFeatherPx: 4,
    enableShadowRemoval: true,
    shadowOptions: {
      ...DEFAULT_SHADOW_REMOVAL_OPTIONS,
      keepColor: true,
      cpuPower: 'max',
    },
    qualityMode: 'original',
    uniformPageSize: true,
    cpuPower: 'max',
  },
  {
    id: 'registro-standard-fisso',
    name: 'Due PDF Separati (SX + DX)',
    notes:
      'Due file PDF separati (Prima Parte SX e Seconda Parte DX) con Deskew Geometrico automatico, rimozione bordi neri e allineamento righe.',
    updatedAt: '2026-01-02T00:00:00.000Z',
    isBuiltIn: true,
    pairingMode: 'two_files',
    swapAlternatingStart: false,
    leftOddRotation: 0,
    leftEvenRotation: 0,
    rightOddRotation: 0,
    rightEvenRotation: 0,
    autoTrimBlackBorders: true,
    blackThreshold: 52,
    borderMode: 'crop',
    safetyMarginPx: 6,
    leftTrim: { top: 0, bottom: 0, outer: 0, inner: 1.0 },
    rightTrim: { top: 0, bottom: 0, outer: 0, inner: 1.0 },
    autoAlignRows: true,
    autoDeskewHalves: true,
    deskewOptions: { ...DEFAULT_REGISTER_DESKEW_OPTIONS },
    defaultVerticalOffsetPct: 0,
    defaultRightScalePct: 100,
    seamGapPct: 0,
    seamFeatherPx: 4,
    enableShadowRemoval: true,
    shadowOptions: {
      ...DEFAULT_SHADOW_REMOVAL_OPTIONS,
      keepColor: true,
      cpuPower: 'max',
    },
    qualityMode: 'original',
    uniformPageSize: true,
    cpuPower: 'max',
  },
];

/**
 * Resolves the effective rotation (0, 90, 180, 270) for a given half-page slot
 * using either the manual override or the profile's odd/even rule.
 */
export function resolveHalfRotation(
  slot: SpreadHalfSlot,
  side: 'left' | 'right',
  profile: RegisterProfile
): RightAngle {
  if (slot.rotationOverride !== undefined) {
    return slot.rotationOverride;
  }
  const isOddPage = (slot.pageIndex + 1) % 2 === 1;
  if (side === 'left') {
    return isOddPage ? profile.leftOddRotation : profile.leftEvenRotation;
  }
  return isOddPage ? profile.rightOddRotation : profile.rightEvenRotation;
}
