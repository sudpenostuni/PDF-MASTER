import React, { useState, useEffect, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  BookOpenCheck,
  Loader2,
  Palette,
  SlidersHorizontal,
  Wand2,
} from 'lucide-react';
import { renderRegisterPreviewHalf } from '../../lib/register-batch';
import {
  composeRegisterSpreadRaw,
  type RgbaImage,
} from '../../lib/register-processors';
import {
  applyBindingShadowRemovalRaw,
  type ShadowDetailMode,
  type ShadowRemovalOptions,
} from '../../lib/image-processors';
import {
  resolveHalfRotation,
  type RegisterProfile,
  type SourcePdfDocument,
  type SpreadPair,
  type SpreadOverrides,
} from '../../lib/register-types';

interface ShadowPreset {
  id: string;
  label: string;
  desc: string;
  values: Partial<ShadowRemovalOptions>;
}

// Reused directly from RemoveShadowModal for proven adaptive background normalization
const SHADOW_PRESETS: ShadowPreset[] = [
  {
    id: 'register',
    label: 'Registri / Penna blu',
    desc: 'Manoscritti e tabelle a colori',
    values: {
      strength: 85,
      whiteCleanup: 55,
      inkContrast: 35,
      detailMode: 'standard',
      keepColor: true,
    },
  },
  {
    id: 'deep',
    label: 'Ombra molto scura',
    desc: 'Rilegature spesse e curve forti',
    values: {
      strength: 95,
      whiteCleanup: 65,
      inkContrast: 45,
      detailMode: 'fine',
      keepColor: true,
    },
  },
  {
    id: 'bw_print',
    label: 'Stampa B/N pulita',
    desc: 'Grigi nitidi risparmio toner',
    values: {
      strength: 90,
      whiteCleanup: 65,
      inkContrast: 50,
      detailMode: 'standard',
      keepColor: false,
    },
  },
];

interface RegisterShadowStepProps {
  profile: RegisterProfile;
  sourceMap: Map<string, SourcePdfDocument>;
  spreads: SpreadPair[];
  selectedIndex: number;
  onSelectSpread: (index: number) => void;
  onUpdateProfile: (patch: Partial<RegisterProfile>) => void;
  onUpdateSpreadOverrides: (
    index: number,
    overrides: SpreadOverrides | undefined
  ) => void;
}

export const RegisterShadowStep: React.FC<RegisterShadowStepProps> = ({
  profile,
  sourceMap,
  spreads,
  selectedIndex,
  onSelectSpread,
  onUpdateProfile,
  onUpdateSpreadOverrides,
}) => {
  const safeIndex = Math.max(0, Math.min(spreads.length - 1, selectedIndex));
  const currentSpread = spreads[safeIndex];

  const [viewMode, setViewMode] = useState<'split' | 'after' | 'before'>('split');
  const [splitPct, setSplitPct] = useState(50);
  const [zoom, setZoom] = useState(100);
  const [loading, setLoading] = useState(false);
  const [stitchedBefore, setStitchedBefore] = useState<RgbaImage | null>(null);

  const beforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const afterCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageBoxRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  // Compose stitched spread (before shadow cleanup) whenever spread/geometry/deskew changes
  useEffect(() => {
    if (!currentSpread) {
      setStitchedBefore(null);
      return;
    }
    let cancelled = false;
    setLoading(true);

    const run = async () => {
      try {
        const leftSrc = currentSpread.left
          ? sourceMap.get(currentSpread.left.fileId)
          : undefined;
        const rightSrc = currentSpread.right
          ? sourceMap.get(currentSpread.right.fileId)
          : undefined;
        const [leftRaw, rightRaw] = await Promise.all([
          leftSrc && currentSpread.left
            ? renderRegisterPreviewHalf(leftSrc, currentSpread.left.pageIndex, 920)
            : Promise.resolve(null),
          rightSrc && currentSpread.right
            ? renderRegisterPreviewHalf(rightSrc, currentSpread.right.pageIndex, 920)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        const stitched = composeRegisterSpreadRaw({
          left:
            leftRaw && currentSpread.left
              ? {
                  rgba: leftRaw.data,
                  width: leftRaw.width,
                  height: leftRaw.height,
                  rotation: resolveHalfRotation(currentSpread.left, 'left', profile),
                }
              : null,
          right:
            rightRaw && currentSpread.right
              ? {
                  rgba: rightRaw.data,
                  width: rightRaw.width,
                  height: rightRaw.height,
                  rotation: resolveHalfRotation(currentSpread.right, 'right', profile),
                }
              : null,
          profile,
          overrides: currentSpread.overrides,
          applyShadow: false,
        });
        if (cancelled) return;

        setStitchedBefore({
          data: stitched.rgba,
          width: stitched.width,
          height: stitched.height,
        });

        const bCanvas = beforeCanvasRef.current;
        if (bCanvas) {
          bCanvas.width = stitched.width;
          bCanvas.height = stitched.height;
          const bCtx = bCanvas.getContext('2d');
          if (bCtx) {
            bCtx.putImageData(
              new ImageData(
                new Uint8ClampedArray(stitched.rgba),
                stitched.width,
                stitched.height
              ),
              0,
              0
            );
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [
    currentSpread?.id,
    currentSpread?.left,
    currentSpread?.right,
    currentSpread?.overrides?.verticalOffsetPct,
    currentSpread?.overrides?.rightScalePct,
    currentSpread?.overrides?.seamGapPct,
    currentSpread?.overrides?.leftTrim,
    currentSpread?.overrides?.rightTrim,
    profile.autoTrimBlackBorders,
    profile.blackThreshold,
    profile.borderMode,
    profile.safetyMarginPx,
    profile.leftTrim,
    profile.rightTrim,
    profile.autoAlignRows,
    profile.autoDeskewHalves,
    profile.deskewOptions,
    profile.defaultVerticalOffsetPct,
    profile.defaultRightScalePct,
    profile.seamGapPct,
    profile.seamFeatherPx,
    profile.leftOddRotation,
    profile.leftEvenRotation,
    profile.rightOddRotation,
    profile.rightEvenRotation,
    sourceMap,
  ]);

  // Apply adaptive binding shadow cleanup live to the "after" canvas
  useEffect(() => {
    if (!stitchedBefore || !currentSpread) return;

    const timer = window.setTimeout(() => {
      const copy = new Uint8ClampedArray(stitchedBefore.data);
      const shouldApply =
        profile.enableShadowRemoval && !currentSpread.overrides?.skipShadowRemoval;
      if (shouldApply) {
        applyBindingShadowRemovalRaw(
          copy,
          stitchedBefore.width,
          stitchedBefore.height,
          profile.shadowOptions
        );
      }

      const aCanvas = afterCanvasRef.current;
      if (aCanvas) {
        aCanvas.width = stitchedBefore.width;
        aCanvas.height = stitchedBefore.height;
        const aCtx = aCanvas.getContext('2d');
        if (aCtx) {
          aCtx.putImageData(
            new ImageData(copy, stitchedBefore.width, stitchedBefore.height),
            0,
            0
          );
        }
      }
    }, 35);

    return () => window.clearTimeout(timer);
  }, [
    stitchedBefore,
    profile.enableShadowRemoval,
    profile.shadowOptions,
    currentSpread?.overrides?.skipShadowRemoval,
  ]);

  // Pointer drag for split handle
  const updateSplitFromClientX = (clientX: number) => {
    const box = stageBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    setSplitPct(Math.max(4, Math.min(96, pct)));
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (draggingRef.current) updateSplitFromClientX(e.clientX);
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  if (!currentSpread) {
    return (
      <div className="p-8 text-center text-sm text-slate-500">
        Carica almeno un PDF nella Fase 1 per calibrare la pulizia dell&apos;ombra di rilegatura.
      </div>
    );
  }

  const updateShadow = (patch: Partial<ShadowRemovalOptions>) => {
    onUpdateProfile({
      shadowOptions: { ...profile.shadowOptions, ...patch },
    });
  };

  const applyPreset = (preset: ShadowPreset) => {
    onUpdateProfile({
      enableShadowRemoval: true,
      shadowOptions: { ...profile.shadowOptions, ...preset.values },
    });
  };

  const skipThisSpread = Boolean(currentSpread.overrides?.skipShadowRemoval);

  return (
    <div className="flex h-[calc(100vh-56px)] overflow-hidden">
      {/* Main Split-Screen Stage */}
      <div className="flex-1 flex flex-col min-w-0 bg-slate-100">
        <div className="h-11 px-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectSpread(Math.max(0, safeIndex - 1))}
              disabled={safeIndex <= 0}
              className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded border border-slate-200"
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
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-3">
            <div className="inline-flex bg-slate-100 p-0.5 rounded border border-slate-200 text-xs">
              {(
                [
                  ['split', 'Confronto Prima/Dopo'],
                  ['after', 'Solo Pulito'],
                  ['before', 'Solo Originale'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMode(m)}
                  className={`px-2.5 py-1 rounded font-semibold transition-colors ${
                    viewMode === m
                      ? 'bg-white text-blue-800 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center border border-slate-200 rounded bg-white">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(60, z - 20))}
                className="p-1.5 text-slate-600 hover:bg-slate-100"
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
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-6 flex items-center justify-center relative">
          {loading && (
            <div className="absolute inset-0 z-20 bg-slate-100/75 flex items-center justify-center">
              <div className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded shadow-sm text-xs font-medium text-slate-700">
                <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                Elaborazione anteprima pulizia ombra...
              </div>
            </div>
          )}

          <div
            ref={stageBoxRef}
            className="relative inline-block shadow-md border border-slate-300 bg-white select-none overflow-hidden"
            style={{ width: `${zoom}%`, maxWidth: zoom <= 100 ? '100%' : 'none' }}
          >
            {/* Base layer: Cleaned (After) */}
            <canvas
              ref={afterCanvasRef}
              className={`w-full h-auto block ${viewMode === 'before' ? 'opacity-0' : ''}`}
            />

            {/* Overlay layer: Original (Before), clipped in split mode */}
            <canvas
              ref={beforeCanvasRef}
              className={`absolute inset-0 w-full h-full block pointer-events-none ${
                viewMode === 'after' ? 'hidden' : ''
              }`}
              style={
                viewMode === 'split'
                  ? { clipPath: `inset(0 ${100 - splitPct}% 0 0)` }
                  : undefined
              }
            />

            {/* Labels + Interactive Split Handle */}
            {viewMode === 'split' && (
              <>
                <span className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 text-[10px] font-mono font-semibold bg-slate-900/75 text-white rounded">
                  PRIMA (ORIGINALE)
                </span>
                <span className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 text-[10px] font-mono font-semibold bg-blue-800/90 text-white rounded">
                  DOPO (PULITO)
                </span>
                <div
                  role="slider"
                  aria-label="Divisore confronto prima e dopo"
                  aria-valuenow={Math.round(splitPct)}
                  aria-valuemin={4}
                  aria-valuemax={96}
                  tabIndex={0}
                  onPointerDown={(e) => {
                    draggingRef.current = true;
                    updateSplitFromClientX(e.clientX);
                  }}
                  className="absolute top-0 bottom-0 w-1 bg-blue-700 cursor-ew-resize z-10"
                  style={{ left: `${splitPct}%` }}
                >
                  <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-blue-700 text-white shadow flex items-center justify-center border-2 border-white">
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Right Shadow Controls Panel (powered by RemoveShadowModal engine & presets) */}
      <aside className="w-[340px] shrink-0 bg-white border-l border-slate-200 overflow-y-auto p-4 space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <BookOpenCheck className="w-3.5 h-3.5 text-indigo-700" />
              Rimuovi Ombra Rilegatura
            </h3>
            <input
              type="checkbox"
              checked={profile.enableShadowRemoval}
              onChange={(e) =>
                onUpdateProfile({ enableShadowRemoval: e.target.checked })
              }
              className="rounded border-slate-300 text-indigo-700"
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Normalizzazione adattiva dello sfondo: elimina l&apos;ombra centrale preservando scrittura e tabelle.
          </p>
        </div>

        {/* 1-Click Proven Presets from RemoveShadowModal */}
        <div className="pt-3 border-t border-slate-200 space-y-2">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Wand2 className="w-3 h-3 text-indigo-600" />
            Preset Rapidi
          </span>
          <div className="space-y-1.5">
            {SHADOW_PRESETS.map((preset) => {
              const isMatch =
                profile.enableShadowRemoval &&
                profile.shadowOptions.strength === preset.values.strength &&
                profile.shadowOptions.whiteCleanup === preset.values.whiteCleanup &&
                profile.shadowOptions.inkContrast === preset.values.inkContrast &&
                profile.shadowOptions.keepColor === preset.values.keepColor;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={`w-full text-left px-2.5 py-2 rounded-md border transition-colors ${
                    isMatch
                      ? 'bg-indigo-50 border-indigo-300 text-indigo-950'
                      : 'bg-slate-50/70 border-slate-200 hover:border-indigo-300 hover:bg-white text-slate-800'
                  }`}
                >
                  <div className="text-xs font-semibold leading-tight">{preset.label}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{preset.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pt-3 border-t border-slate-200 space-y-3.5">
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Intensità rimozione ombra</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {profile.shadowOptions.strength}%
              </span>
            </div>
            <input
              type="range"
              min={20}
              max={100}
              disabled={!profile.enableShadowRemoval}
              value={profile.shadowOptions.strength}
              onChange={(e) => updateShadow({ strength: Number(e.target.value) })}
              className="w-full accent-indigo-700 disabled:opacity-40"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Sbiancamento carta</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {profile.shadowOptions.whiteCleanup}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={80}
              disabled={!profile.enableShadowRemoval}
              value={profile.shadowOptions.whiteCleanup}
              onChange={(e) => updateShadow({ whiteCleanup: Number(e.target.value) })}
              className="w-full accent-indigo-700 disabled:opacity-40"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-slate-600">Contrasto inchiostro e righe</span>
              <span className="font-mono tabular-nums font-semibold text-slate-900">
                {profile.shadowOptions.inkContrast}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              disabled={!profile.enableShadowRemoval}
              value={profile.shadowOptions.inkContrast}
              onChange={(e) => updateShadow({ inkContrast: Number(e.target.value) })}
              className="w-full accent-indigo-700 disabled:opacity-40"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs text-slate-600 block">
              Raggio adattivo (dettaglio ombra)
            </span>
            <div className="grid grid-cols-3 gap-1.5 text-xs">
              {(
                [
                  ['fine', 'Fine'],
                  ['standard', 'Standard'],
                  ['wide', 'Ampio'],
                ] as Array<[ShadowDetailMode, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!profile.enableShadowRemoval}
                  onClick={() => updateShadow({ detailMode: mode })}
                  className={`py-1.5 rounded border font-semibold disabled:opacity-40 ${
                    profile.shadowOptions.detailMode === mode
                      ? 'bg-indigo-50 border-indigo-300 text-indigo-800'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 space-y-2.5">
            <label className="flex items-start justify-between gap-2 text-xs text-slate-700 cursor-pointer">
              <span className="flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-indigo-700 shrink-0" />
                <span>Preserva colori (penna blu, timbri rossi)</span>
              </span>
              <input
                type="checkbox"
                disabled={!profile.enableShadowRemoval}
                checked={profile.shadowOptions.keepColor}
                onChange={(e) => updateShadow({ keepColor: e.target.checked })}
                className="rounded border-slate-300 text-indigo-700 mt-0.5"
              />
            </label>

            <label className="flex items-start justify-between gap-2 text-xs text-slate-700 cursor-pointer">
              <span>Pulizia extra fascia centrale piega</span>
              <input
                type="checkbox"
                disabled={!profile.enableShadowRemoval}
                checked={profile.shadowOptions.cleanCenterGutter}
                onChange={(e) => updateShadow({ cleanCenterGutter: e.target.checked })}
                className="rounded border-slate-300 text-indigo-700 mt-0.5"
              />
            </label>

            {profile.enableShadowRemoval && profile.shadowOptions.cleanCenterGutter && (
              <div className="pl-2 border-l-2 border-indigo-200 space-y-2.5 py-1">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600">Posizione piega centrale</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-800">
                      {profile.shadowOptions.gutterPosition}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={35}
                    max={65}
                    value={profile.shadowOptions.gutterPosition}
                    onChange={(e) =>
                      updateShadow({ gutterPosition: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-700"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-600">Larghezza fascia piega</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-800">
                      {profile.shadowOptions.gutterWidth}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={24}
                    value={profile.shadowOptions.gutterWidth}
                    onChange={(e) =>
                      updateShadow({ gutterWidth: Number(e.target.value) })
                    }
                    className="w-full accent-indigo-700"
                  />
                </div>
              </div>
            )}

            <label className="flex items-start justify-between gap-2 text-xs text-slate-700 cursor-pointer pt-2 border-t border-slate-100">
              <span>Escludi pulizia ombra solo per prospetto #{safeIndex + 1}</span>
              <input
                type="checkbox"
                checked={skipThisSpread}
                onChange={(e) =>
                  onUpdateSpreadOverrides(safeIndex, {
                    ...currentSpread.overrides,
                    skipShadowRemoval: e.target.checked ? true : undefined,
                  })
                }
                className="rounded border-slate-300 text-indigo-700 mt-0.5"
              />
            </label>
          </div>
        </div>
      </aside>
    </div>
  );
};
