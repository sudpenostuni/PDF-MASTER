import React, { useState, useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ZoomIn,
  ZoomOut,
  Grid,
  AlertTriangle,
  Loader2,
  RotateCcw,
  Scissors,
  AlignHorizontalJustifyCenter,
  Ruler,
  SlidersHorizontal,
} from 'lucide-react';
import { renderRegisterPreviewHalf } from '../../lib/register-batch';
import {
  composeRegisterSpreadRaw,
  type RgbaImage,
} from '../../lib/register-processors';
import {
  DEFAULT_DESKEW_OPTIONS,
  type DeskewGeometryMode,
  type DeskewOptions,
} from '../../lib/image-processors';
import {
  resolveHalfRotation,
  type RegisterProfile,
  type SourcePdfDocument,
  type SpreadPair,
  type SpreadOverrides,
  type HalfTrimMargins,
  type CoherenceCheckReport,
} from '../../lib/register-types';

interface RegisterCropAlignStepProps {
  profile: RegisterProfile;
  sourceMap: Map<string, SourcePdfDocument>;
  spreads: SpreadPair[];
  selectedIndex: number;
  coherenceReports: Map<string, CoherenceCheckReport>;
  onSelectSpread: (index: number) => void;
  onUpdateProfile: (patch: Partial<RegisterProfile>) => void;
  onUpdateSpreadOverrides: (
    index: number,
    overrides: SpreadOverrides | undefined
  ) => void;
}

function formatSignedAngle(val: number): string {
  const fixed = Math.abs(val) < 0.005 ? '0.00' : val.toFixed(2);
  if (val > 0.005) return `+${fixed}°`;
  return `${fixed}°`;
}

const GEOMETRY_MODES: { id: DeskewGeometryMode; label: string; desc: string }[] = [
  { id: 'all', label: 'Tutti', desc: 'Tabelle + Testo' },
  { id: 'lines', label: 'Tabelle', desc: 'Righe forti' },
  { id: 'horizontal', label: 'Orizzontali', desc: 'Solo righe' },
];

const MAX_ANGLE_CHOICES = [5, 8, 12, 15];

export const RegisterCropAlignStep: React.FC<RegisterCropAlignStepProps> = ({
  profile,
  sourceMap,
  spreads,
  selectedIndex,
  coherenceReports,
  onSelectSpread,
  onUpdateProfile,
  onUpdateSpreadOverrides,
}) => {
  const safeIndex = Math.max(0, Math.min(spreads.length - 1, selectedIndex));
  const currentSpread = spreads[safeIndex];

  const [scope, setScope] = useState<'profile' | 'spread'>('profile');
  const [trimTab, setTrimTab] = useState<'left' | 'right'>('left');
  const [showGuides, setShowGuides] = useState(true);
  const [showAdvancedTrims, setShowAdvancedTrims] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [rawHalves, setRawHalves] = useState<{
    spreadId: string;
    left: RgbaImage | null;
    right: RgbaImage | null;
  } | null>(null);
  const [loadingRaw, setLoadingRaw] = useState(false);
  const [stitchMeta, setStitchMeta] = useState<{
    width: number;
    height: number;
    seamX: number;
    detectedDeltaYPct: number;
    appliedDeltaYPct: number;
    lineContinuityScore: number;
    leftBorderPx: string;
    rightBorderPx: string;
    leftSkewAngle: number;
    rightSkewAngle: number;
    leftSkewConfidence: number;
    rightSkewConfidence: number;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);

  const deskewOpts: DeskewOptions = {
    ...DEFAULT_DESKEW_OPTIONS,
    ...(profile.deskewOptions ?? {}),
  };

  const updateDeskew = (patch: Partial<DeskewOptions>) => {
    onUpdateProfile({
      deskewOptions: {
        ...deskewOpts,
        ...patch,
        pageMode: 'full',
      },
    });
  };

  // Load raw preview bitmaps whenever selected spread changes
  useEffect(() => {
    if (!currentSpread) {
      setRawHalves(null);
      return;
    }
    let cancelled = false;
    setLoadingRaw(true);

    const load = async () => {
      try {
        const leftSrc = currentSpread.left
          ? sourceMap.get(currentSpread.left.fileId)
          : undefined;
        const rightSrc = currentSpread.right
          ? sourceMap.get(currentSpread.right.fileId)
          : undefined;

        const [leftImg, rightImg] = await Promise.all([
          leftSrc && currentSpread.left
            ? renderRegisterPreviewHalf(leftSrc, currentSpread.left.pageIndex, 920)
            : Promise.resolve(null),
          rightSrc && currentSpread.right
            ? renderRegisterPreviewHalf(rightSrc, currentSpread.right.pageIndex, 920)
            : Promise.resolve(null),
        ]);

        if (!cancelled) {
          setRawHalves({
            spreadId: currentSpread.id,
            left: leftImg,
            right: rightImg,
          });
        }
      } finally {
        if (!cancelled) setLoadingRaw(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [
    currentSpread?.id,
    currentSpread?.left?.fileId,
    currentSpread?.left?.pageIndex,
    currentSpread?.right?.fileId,
    currentSpread?.right?.pageIndex,
    sourceMap,
  ]);

  // Re-compose stitched spread live whenever profile or spread overrides change
  useEffect(() => {
    if (!currentSpread || !rawHalves || rawHalves.spreadId !== currentSpread.id) {
      return;
    }

    const timer = window.setTimeout(() => {
      const result = composeRegisterSpreadRaw({
        left:
          rawHalves.left && currentSpread.left
            ? {
                rgba: rawHalves.left.data,
                width: rawHalves.left.width,
                height: rawHalves.left.height,
                rotation: resolveHalfRotation(currentSpread.left, 'left', profile),
              }
            : null,
        right:
          rawHalves.right && currentSpread.right
            ? {
                rgba: rawHalves.right.data,
                width: rawHalves.right.width,
                height: rawHalves.right.height,
                rotation: resolveHalfRotation(currentSpread.right, 'right', profile),
              }
            : null,
        profile,
        overrides: currentSpread.overrides,
        applyShadow: false,
      });

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = result.width;
        canvas.height = result.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.putImageData(
            new ImageData(
              new Uint8ClampedArray(result.rgba),
              result.width,
              result.height
            ),
            0,
            0
          );
        }
      }

      const lb = result.leftDetectedBorders;
      const rb = result.rightDetectedBorders;
      setStitchMeta({
        width: result.width,
        height: result.height,
        seamX: result.seamX,
        detectedDeltaYPct: result.detectedDeltaYPct,
        appliedDeltaYPct: result.appliedDeltaYPct,
        lineContinuityScore: result.lineContinuityScore,
        leftBorderPx: `T${lb.top} B${lb.bottom} L${lb.left} R${lb.right}`,
        rightBorderPx: `T${rb.top} B${rb.bottom} L${rb.left} R${rb.right}`,
        leftSkewAngle: result.leftSkewAngle,
        rightSkewAngle: result.rightSkewAngle,
        leftSkewConfidence: result.leftSkewConfidence,
        rightSkewConfidence: result.rightSkewConfidence,
      });
    }, 35);

    return () => window.clearTimeout(timer);
  }, [rawHalves, currentSpread, profile]);

  if (!currentSpread) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        Carica almeno un PDF nella Fase 1 per calibrare Deskew Geometrico, bordi neri e allineamento righe.
      </div>
    );
  }

  const activeVerticalOffset =
    scope === 'spread'
      ? (currentSpread.overrides?.verticalOffsetPct ?? profile.defaultVerticalOffsetPct)
      : profile.defaultVerticalOffsetPct;
  const activeRightScale =
    scope === 'spread'
      ? (currentSpread.overrides?.rightScalePct ?? profile.defaultRightScalePct)
      : profile.defaultRightScalePct;
  const activeSeamGap =
    scope === 'spread'
      ? (currentSpread.overrides?.seamGapPct ?? profile.seamGapPct)
      : profile.seamGapPct;

  const activeTrim: HalfTrimMargins =
    trimTab === 'left'
      ? scope === 'spread'
        ? (currentSpread.overrides?.leftTrim ?? profile.leftTrim)
        : profile.leftTrim
      : scope === 'spread'
        ? (currentSpread.overrides?.rightTrim ?? profile.rightTrim)
        : profile.rightTrim;

  const updateTrimField = (field: keyof HalfTrimMargins, value: number) => {
    const nextTrim: HalfTrimMargins = { ...activeTrim, [field]: value };
    if (scope === 'profile') {
      onUpdateProfile(
        trimTab === 'left' ? { leftTrim: nextTrim } : { rightTrim: nextTrim }
      );
    } else {
      onUpdateSpreadOverrides(safeIndex, {
        ...currentSpread.overrides,
        ...(trimTab === 'left' ? { leftTrim: nextTrim } : { rightTrim: nextTrim }),
      });
    }
  };

  const updateGeom = (
    field: 'verticalOffsetPct' | 'rightScalePct' | 'seamGapPct',
    value: number
  ) => {
    if (scope === 'profile') {
      if (field === 'verticalOffsetPct') onUpdateProfile({ defaultVerticalOffsetPct: value });
      else if (field === 'rightScalePct') onUpdateProfile({ defaultRightScalePct: value });
      else onUpdateProfile({ seamGapPct: value });
    } else {
      onUpdateSpreadOverrides(safeIndex, {
        ...currentSpread.overrides,
        [field]: value,
      });
    }
  };

  const jumpToNextAnomaly = () => {
    for (let step = 1; step <= spreads.length; step++) {
      const idx = (safeIndex + step) % spreads.length;
      const rep = coherenceReports.get(spreads[idx].id);
      if (rep && (rep.status === 'error' || rep.status === 'warning')) {
        onSelectSpread(idx);
        return;
      }
    }
  };

  const hasAnomalies = Array.from<CoherenceCheckReport>(coherenceReports.values()).some(
    (r) => r.status === 'error' || r.status === 'warning'
  );
  const hasSpreadOverrides = Boolean(
    currentSpread.overrides && Object.keys(currentSpread.overrides).length > 0
  );

  return (
    <div className="flex h-[calc(100vh-56px)] overflow-hidden">
      {/* Main Full-Width Canvas Stage */}
      <div className="flex-1 flex flex-col min-w-0 bg-slate-100">
        {/* Stage Sub-toolbar */}
        <div className="h-11 px-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectSpread(Math.max(0, safeIndex - 1))}
              disabled={safeIndex <= 0}
              className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded border border-slate-200"
              title="Prospetto precedente"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-xs font-mono font-semibold tabular-nums text-slate-800 px-1">
              Prospetto {safeIndex + 1} / {spreads.length}
            </span>
            <button
              type="button"
              onClick={() => onSelectSpread(Math.min(spreads.length - 1, safeIndex + 1))}
              disabled={safeIndex >= spreads.length - 1}
              className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded border border-slate-200"
              title="Prospetto successivo"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            {hasAnomalies && (
              <button
                type="button"
                onClick={jumpToNextAnomaly}
                className="ml-2 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Prossima anomalia
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            {stitchMeta && (
              <div className="hidden lg:flex items-center gap-3 font-mono tabular-nums text-[11px] text-slate-600">
                {profile.autoDeskewHalves && (
                  <>
                    <span>
                      Deskew SX:{' '}
                      <strong className="text-emerald-700">
                        {formatSignedAngle(stitchMeta.leftSkewAngle)}
                      </strong>
                      {' · '}DX:{' '}
                      <strong className="text-emerald-700">
                        {formatSignedAngle(stitchMeta.rightSkewAngle)}
                      </strong>
                    </span>
                    <span className="text-slate-300">|</span>
                  </>
                )}
                <span>
                  ΔY:{' '}
                  <strong className="text-slate-900">
                    {stitchMeta.detectedDeltaYPct > 0 ? '+' : ''}
                    {stitchMeta.detectedDeltaYPct.toFixed(2)}%
                  </strong>
                </span>
                <span className="text-slate-300">|</span>
                <span>
                  Righe:{' '}
                  <strong
                    className={
                      stitchMeta.lineContinuityScore >= 55
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                    }
                  >
                    {stitchMeta.lineContinuityScore}%
                  </strong>
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuides((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border transition-colors ${
                showGuides
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Grid className="w-3.5 h-3.5" />
              Guide righe
            </button>

            <div className="inline-flex items-center border border-slate-200 rounded bg-white">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(60, z - 20))}
                className="p-1.5 text-slate-600 hover:bg-slate-100"
                title="Riduci zoom"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 text-[11px] font-mono tabular-nums text-slate-700">
                {zoom}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(240, z + 20))}
                className="p-1.5 text-slate-600 hover:bg-slate-100"
                title="Aumenta zoom"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Interactive Spread Viewport */}
        <div className="flex-1 overflow-auto p-6 flex items-center justify-center relative">
          {loadingRaw && (
            <div className="absolute inset-0 z-10 bg-slate-100/75 flex items-center justify-center">
              <div className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded shadow-sm text-xs font-medium text-slate-700">
                <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                Caricamento prospetto #{safeIndex + 1}...
              </div>
            </div>
          )}

          <div
            className="relative inline-block shadow-md border border-slate-300 bg-white"
            style={{ width: `${zoom}%`, maxWidth: zoom <= 100 ? '100%' : 'none' }}
          >
            <canvas ref={canvasRef} className="w-full h-auto block" />
            {showGuides && stitchMeta && (
              <svg
                className="pointer-events-none absolute inset-0 w-full h-full"
                viewBox={`0 0 ${stitchMeta.width} ${stitchMeta.height}`}
                preserveAspectRatio="none"
              >
                {/* Center seam indicator */}
                <line
                  x1={stitchMeta.seamX}
                  y1={0}
                  x2={stitchMeta.seamX}
                  y2={stitchMeta.height}
                  stroke="#1D4ED8"
                  strokeWidth={Math.max(1.5, stitchMeta.width / 650)}
                  strokeDasharray="10 6"
                />
                {/* Horizontal table-row calibration guides */}
                {[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9].map((pct) => (
                  <line
                    key={pct}
                    x1={0}
                    y1={stitchMeta.height * pct}
                    x2={stitchMeta.width}
                    y2={stitchMeta.height * pct}
                    stroke="#059669"
                    strokeOpacity={0.6}
                    strokeWidth={Math.max(1, stitchMeta.width / 1000)}
                  />
                ))}
              </svg>
            )}
          </div>
        </div>
      </div>

      {/* Streamlined Right Calibration Panel */}
      <aside className="w-[340px] shrink-0 bg-white border-l border-slate-200 overflow-y-auto p-4 space-y-4">
        {/* Scope Switcher */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Ambito regolazioni
            </span>
            {hasSpreadOverrides && (
              <button
                type="button"
                onClick={() => onUpdateSpreadOverrides(safeIndex, undefined)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline"
              >
                <RotateCcw className="w-3 h-3" />
                Ripristina profilo
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 bg-slate-100 p-0.5 rounded-md border border-slate-200 text-xs">
            <button
              type="button"
              onClick={() => setScope('profile')}
              className={`py-1.5 font-semibold rounded transition-colors ${
                scope === 'profile'
                  ? 'bg-white text-blue-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Tutto il registro
            </button>
            <button
              type="button"
              onClick={() => setScope('spread')}
              className={`py-1.5 font-semibold rounded transition-colors ${
                scope === 'spread'
                  ? 'bg-white text-blue-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Solo prospetto #{safeIndex + 1}
            </button>
          </div>
        </div>

        {/* 1. Raddrizzamento Automatico (Deskew Geometrico) */}
        <section className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="font-display text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <Ruler className="w-3.5 h-3.5 text-emerald-700" />
                Raddrizzamento Automatico (Deskew Geometrico)
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                Rileva inclinazione da tabelle, bordi e testo su SX e DX e riempie in bianco i margini ruotati.
              </p>
            </div>
            <input
              type="checkbox"
              checked={profile.autoDeskewHalves}
              onChange={(e) => onUpdateProfile({ autoDeskewHalves: e.target.checked })}
              className="rounded border-slate-300 text-emerald-700 mt-0.5"
            />
          </div>

          {profile.autoDeskewHalves && (
            <div className="space-y-3">
              {/* Live detected angles for SX & DX */}
              {stitchMeta && (
                <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono tabular-nums">
                  <div className="px-2 py-1.5 rounded bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                    <span className="text-slate-600">SX</span>
                    <strong className="text-emerald-800">
                      {formatSignedAngle(stitchMeta.leftSkewAngle)}
                    </strong>
                  </div>
                  <div className="px-2 py-1.5 rounded bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                    <span className="text-slate-600">DX</span>
                    <strong className="text-emerald-800">
                      {formatSignedAngle(stitchMeta.rightSkewAngle)}
                    </strong>
                  </div>
                </div>
              )}

              {/* Geometry detection mode */}
              <div className="space-y-1">
                <span className="text-[11px] font-medium text-slate-600 block">
                  Riferimento geometrico
                </span>
                <div className="grid grid-cols-3 gap-1 text-[11px]">
                  {GEOMETRY_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => updateDeskew({ geometryMode: m.id })}
                      className={`py-1.5 px-1.5 rounded border text-center transition-colors ${
                        deskewOpts.geometryMode === m.id
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-800 font-semibold'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                      title={m.desc}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Max detection angle */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-600">Angolo massimo ricerca</span>
                  <span className="font-mono font-semibold text-slate-800">
                    ±{deskewOpts.maxAngle}°
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1 text-[11px]">
                  {MAX_ANGLE_CHOICES.map((deg) => (
                    <button
                      key={deg}
                      type="button"
                      onClick={() => updateDeskew({ maxAngle: deg })}
                      className={`py-1 rounded border font-mono font-semibold ${
                        deskewOpts.maxAngle === deg
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      ±{deg}°
                    </button>
                  ))}
                </div>
              </div>

              {/* Manual angle offset */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-600">Correzione fine angolo</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {formatSignedAngle(deskewOpts.manualOffset)}
                    </span>
                    {Math.abs(deskewOpts.manualOffset) > 0.01 && (
                      <button
                        type="button"
                        onClick={() => updateDeskew({ manualOffset: 0 })}
                        className="text-[10px] text-blue-700 hover:underline"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  min={-3}
                  max={3}
                  step={0.05}
                  value={deskewOpts.manualOffset}
                  onChange={(e) => updateDeskew({ manualOffset: Number(e.target.value) })}
                  className="w-full accent-emerald-700"
                />
              </div>

              <label className="flex items-center justify-between text-xs text-slate-700 cursor-pointer">
                <span>Zoom anti-triangoli sui bordi ruotati</span>
                <input
                  type="checkbox"
                  checked={deskewOpts.autoCrop}
                  onChange={(e) => updateDeskew({ autoCrop: e.target.checked })}
                  className="rounded border-slate-300 text-emerald-700"
                />
              </label>
            </div>
          )}
        </section>

        {/* 2. Eliminazione Aree Nere & Allineamento Reciproco SX ↔ DX */}
        <section className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Scissors className="w-3.5 h-3.5 text-blue-700" />
              Eliminazione Aree Nere
            </h3>
            <input
              type="checkbox"
              checked={profile.autoTrimBlackBorders}
              onChange={(e) =>
                onUpdateProfile({ autoTrimBlackBorders: e.target.checked })
              }
              className="rounded border-slate-300 text-blue-700"
            />
          </div>

          {profile.autoTrimBlackBorders && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => onUpdateProfile({ borderMode: 'crop' })}
                  className={`py-1.5 px-2 rounded border font-semibold ${
                    profile.borderMode === 'crop'
                      ? 'bg-blue-50 border-blue-300 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  Ritaglia via
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateProfile({ borderMode: 'whiten' })}
                  className={`py-1.5 px-2 rounded border font-semibold ${
                    profile.borderMode === 'whiten'
                      ? 'bg-blue-50 border-blue-300 text-blue-800'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  Sbianca bordi
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">Sensibilità nero / tela scura</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {profile.blackThreshold}%
                  </span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={90}
                  value={profile.blackThreshold}
                  onChange={(e) =>
                    onUpdateProfile({ blackThreshold: Number(e.target.value) })
                  }
                  className="w-full accent-blue-700"
                />
              </div>
            </div>
          )}
        </section>

        {/* 3. Allineamento Reciproco SX ↔ DX */}
        <section className="pt-4 border-t border-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <AlignHorizontalJustifyCenter className="w-3.5 h-3.5 text-blue-700" />
              Allineamento Reciproco SX ↔ DX
            </h3>
            <input
              type="checkbox"
              checked={profile.autoAlignRows}
              onChange={(e) => onUpdateProfile({ autoAlignRows: e.target.checked })}
              className="rounded border-slate-300 text-blue-700"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Offset verticale DX (ΔY manuale)</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {activeVerticalOffset > 0 ? '+' : ''}
                {activeVerticalOffset.toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min={-8}
              max={8}
              step={0.2}
              value={activeVerticalOffset}
              onChange={(e) => updateGeom('verticalOffsetPct', Number(e.target.value))}
              className="w-full accent-blue-700"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Scala altezza DX</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {activeRightScale.toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min={94}
              max={106}
              step={0.2}
              value={activeRightScale}
              onChange={(e) => updateGeom('rightScalePct', Number(e.target.value))}
              className="w-full accent-blue-700"
            />
          </div>
        </section>

        {/* 4. Collapsible Advanced Trims & Seam Stitching (reduces visual clutter) */}
        <section className="pt-3 border-t border-slate-200">
          <button
            type="button"
            onClick={() => setShowAdvancedTrims((v) => !v)}
            className="w-full flex items-center justify-between py-1 text-xs font-semibold text-slate-700 hover:text-slate-900"
          >
            <span className="inline-flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
              Rifilatura Margini &amp; Cucitura Avanzata
            </span>
            {showAdvancedTrims ? (
              <ChevronUp className="w-4 h-4 text-slate-400" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400" />
            )}
          </button>

          {showAdvancedTrims && (
            <div className="mt-3 space-y-3 pt-2 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-600">
                  Margini (%)
                </span>
                <div className="inline-flex bg-slate-100 p-0.5 rounded border border-slate-200 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setTrimTab('left')}
                    className={`px-2 py-0.5 rounded font-semibold ${
                      trimTab === 'left' ? 'bg-white text-blue-800' : 'text-slate-600'
                    }`}
                  >
                    SX
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrimTab('right')}
                    className={`px-2 py-0.5 rounded font-semibold ${
                      trimTab === 'right' ? 'bg-white text-blue-800' : 'text-slate-600'
                    }`}
                  >
                    DX
                  </button>
                </div>
              </div>

              {(
                [
                  ['Interno (piega centrale)', 'inner', 15],
                  ['Esterno (bordo foglio)', 'outer', 18],
                  ['Superiore', 'top', 15],
                  ['Inferiore', 'bottom', 15],
                ] as const
              ).map(([label, key, maxVal]) => (
                <div key={key} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-600">{label}</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900">
                      {activeTrim[key].toFixed(1)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={maxVal}
                    step={0.5}
                    value={activeTrim[key]}
                    onChange={(e) => updateTrimField(key, Number(e.target.value))}
                    className="w-full accent-blue-700"
                  />
                </div>
              ))}

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">Pulizia frangia bordo nero</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {profile.safetyMarginPx} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={16}
                  value={profile.safetyMarginPx}
                  onChange={(e) =>
                    onUpdateProfile({ safetyMarginPx: Number(e.target.value) })
                  }
                  className="w-full accent-blue-700"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">Sovrapposizione / Spazio cucitura</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {activeSeamGap > 0
                      ? `+${activeSeamGap.toFixed(1)}%`
                      : `${activeSeamGap.toFixed(1)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={-4}
                  max={2}
                  step={0.2}
                  value={activeSeamGap}
                  onChange={(e) => updateGeom('seamGapPct', Number(e.target.value))}
                  className="w-full accent-blue-700"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-600">Sfumatura giunzione centrale</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-900">
                    {profile.seamFeatherPx} px
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={18}
                  value={profile.seamFeatherPx}
                  onChange={(e) =>
                    onUpdateProfile({ seamFeatherPx: Number(e.target.value) })
                  }
                  className="w-full accent-blue-700"
                />
              </div>

              {stitchMeta && (
                <div className="text-[10px] font-mono tabular-nums text-slate-500 bg-slate-50 border border-slate-200 rounded px-2 py-1.5">
                  Bordi neri rilevati · SX: {stitchMeta.leftBorderPx} · DX: {stitchMeta.rightBorderPx}
                </div>
              )}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
};
