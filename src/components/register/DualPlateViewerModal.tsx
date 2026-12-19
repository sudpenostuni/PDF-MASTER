import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Grid,
  Scissors,
  RotateCw,
  ArrowLeftRight,
  PlusSquare,
  MinusSquare,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Sparkles,
  Maximize2,
} from 'lucide-react';
import { renderRegisterPreviewHalf } from '../../lib/register-batch';
import {
  rotateRgbaBuffer,
  cleanAndTrimHalf,
  type RgbaImage,
} from '../../lib/register-processors';
import {
  resolveHalfRotation,
  type RegisterProfile,
  type SourcePdfDocument,
  type SpreadPair,
  type CoherenceCheckReport,
  type CoherenceSuggestionType,
} from '../../lib/register-types';

interface DualPlateViewerModalProps {
  spreads: SpreadPair[];
  currentIndex: number;
  sourceMap: Map<string, SourcePdfDocument>;
  profile: RegisterProfile;
  coherenceReports: Map<string, CoherenceCheckReport>;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
  onRequestInsertBlank: (index: number, side: 'left' | 'right') => void;
  onRemoveHalfShift: (index: number, side: 'left' | 'right') => void;
  onRotateHalfOverride: (index: number, side: 'left' | 'right') => void;
  onSwapSpread: (index: number) => void;
  onMarkVerified: (spreadId: string) => void;
  onApplySuggestion: (index: number, type: CoherenceSuggestionType) => void;
  isChildModalOpen?: boolean;
}

export const DualPlateViewerModal: React.FC<DualPlateViewerModalProps> = ({
  spreads,
  currentIndex,
  sourceMap,
  profile,
  coherenceReports,
  onChangeIndex,
  onClose,
  onRequestInsertBlank,
  onRemoveHalfShift,
  onRotateHalfOverride,
  onSwapSpread,
  onMarkVerified,
  onApplySuggestion,
  isChildModalOpen = false,
}) => {
  const safeIndex = Math.max(0, Math.min(spreads.length - 1, currentIndex));
  const spread = spreads[safeIndex];
  const report = spread ? coherenceReports.get(spread.id) : undefined;

  const [showGuides, setShowGuides] = useState(true);
  const [applyTrim, setApplyTrim] = useState(true);
  const [zoom, setZoom] = useState(100);
  const [loading, setLoading] = useState(false);

  const leftCanvasRef = useRef<HTMLCanvasElement>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement>(null);

  const [renderedSizes, setRenderedSizes] = useState<{
    left: { w: number; h: number } | null;
    right: { w: number; h: number } | null;
  }>({ left: null, right: null });

  // Keyboard navigation (paused while InsertBlankPageModal is open on top)
  useEffect(() => {
    if (isChildModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onChangeIndex(Math.max(0, safeIndex - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onChangeIndex(Math.min(spreads.length - 1, safeIndex + 1));
      } else if (e.key.toLowerCase() === 'g') {
        setShowGuides((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [safeIndex, spreads.length, onChangeIndex, onClose, isChildModalOpen]);

  // Render crisp full-page dual plates (Left & Right)
  useEffect(() => {
    if (!spread) return;
    let cancelled = false;
    setLoading(true);

    const drawToCanvas = (canvas: HTMLCanvasElement | null, img: RgbaImage | null) => {
      if (!canvas) return;
      if (!img) {
        canvas.width = 0;
        canvas.height = 0;
        return;
      }
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(img.data), img.width, img.height),
          0,
          0
        );
      }
    };

    const run = async () => {
      try {
        const leftSrc = spread.left ? sourceMap.get(spread.left.fileId) : undefined;
        const rightSrc = spread.right ? sourceMap.get(spread.right.fileId) : undefined;

        const [leftRaw, rightRaw] = await Promise.all([
          leftSrc && spread.left
            ? renderRegisterPreviewHalf(leftSrc, spread.left.pageIndex, 1350)
            : Promise.resolve(null),
          rightSrc && spread.right
            ? renderRegisterPreviewHalf(rightSrc, spread.right.pageIndex, 1350)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        let finalLeft: RgbaImage | null = null;
        if (leftRaw && spread.left) {
          const rotL = resolveHalfRotation(spread.left, 'left', profile);
          const rotated = rotateRgbaBuffer(leftRaw.data, leftRaw.width, leftRaw.height, rotL);
          finalLeft = applyTrim
            ? cleanAndTrimHalf(rotated, 'left', profile, spread.overrides?.leftTrim).image
            : rotated;
        }

        let finalRight: RgbaImage | null = null;
        if (rightRaw && spread.right) {
          const rotR = resolveHalfRotation(spread.right, 'right', profile);
          const rotated = rotateRgbaBuffer(rightRaw.data, rightRaw.width, rightRaw.height, rotR);
          finalRight = applyTrim
            ? cleanAndTrimHalf(rotated, 'right', profile, spread.overrides?.rightTrim).image
            : rotated;
        }

        drawToCanvas(leftCanvasRef.current, finalLeft);
        drawToCanvas(rightCanvasRef.current, finalRight);

        setRenderedSizes({
          left: finalLeft ? { w: finalLeft.width, h: finalLeft.height } : null,
          right: finalRight ? { w: finalRight.width, h: finalRight.height } : null,
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [
    spread?.id,
    spread?.left?.fileId,
    spread?.left?.pageIndex,
    spread?.left?.rotationOverride,
    spread?.right?.fileId,
    spread?.right?.pageIndex,
    spread?.right?.rotationOverride,
    sourceMap,
    profile,
    applyTrim,
  ]);

  if (!spread) return null;

  const jumpToNextAnomaly = () => {
    for (let step = 1; step <= spreads.length; step++) {
      const idx = (safeIndex + step) % spreads.length;
      const rep = coherenceReports.get(spreads[idx].id);
      if (rep && (rep.status === 'error' || rep.status === 'warning')) {
        onChangeIndex(idx);
        return;
      }
    }
  };

  const hasAnomalies = Array.from<CoherenceCheckReport>(coherenceReports.values()).some(
    (r) => r.status === 'error' || r.status === 'warning'
  );

  const leftRot = spread.left ? resolveHalfRotation(spread.left, 'left', profile) : 0;
  const rightRot = spread.right ? resolveHalfRotation(spread.right, 'right', profile) : 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Full-Page Bar */}
      <header className="h-13 px-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2">
            <Maximize2 className="w-4 h-4 text-blue-400 shrink-0" />
            <h3 className="font-display text-sm font-bold text-white whitespace-nowrap">
              Verifica Visiva 2 Plance
            </h3>
          </div>

          <div className="h-5 w-px bg-slate-700" />

          {/* Spread Navigator */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChangeIndex(Math.max(0, safeIndex - 1))}
              disabled={safeIndex <= 0}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-35 rounded border border-slate-700"
              title="Prospetto precedente (Freccia Sinistra)"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1 text-xs font-mono tabular-nums px-1">
              <span className="text-slate-400">#</span>
              <input
                type="number"
                min={1}
                max={spreads.length}
                value={safeIndex + 1}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (!Number.isNaN(val) && val >= 1 && val <= spreads.length) {
                    onChangeIndex(val - 1);
                  }
                }}
                className="w-12 px-1.5 py-0.5 text-center bg-slate-800 border border-slate-700 rounded text-white font-mono"
              />
              <span className="text-slate-400">/ {spreads.length}</span>
            </div>
            <button
              type="button"
              onClick={() => onChangeIndex(Math.min(spreads.length - 1, safeIndex + 1))}
              disabled={safeIndex >= spreads.length - 1}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-35 rounded border border-slate-700"
              title="Prospetto successivo (Freccia Destra)"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            {hasAnomalies && (
              <button
                type="button"
                onClick={jumpToNextAnomaly}
                className="ml-1 inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-amber-200 bg-amber-900/50 hover:bg-amber-900/80 border border-amber-700 rounded"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                Prossima anomalia
              </button>
            )}
          </div>
        </div>

        {/* Center/Right Display Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {report && (
            <span
              className={`hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded border ${
                report.status === 'error'
                  ? 'bg-red-950/70 border-red-700 text-red-200'
                  : report.status === 'warning'
                    ? 'bg-amber-950/70 border-amber-700 text-amber-200'
                    : 'bg-emerald-950/70 border-emerald-700 text-emerald-200'
              }`}
            >
              {report.status === 'error' ? (
                <XCircle className="w-3.5 h-3.5" />
              ) : report.status === 'warning' ? (
                <AlertTriangle className="w-3.5 h-3.5" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span className="font-mono tabular-nums">
                {report.status === 'verified' ? 'Verificato OK' : `${report.score}%`}
              </span>
            </span>
          )}

          <button
            type="button"
            onClick={() => setApplyTrim((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors ${
              applyTrim
                ? 'bg-blue-900/60 border-blue-600 text-blue-100'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
            title="Mostra le plance con bordi neri già rifilati oppure intere grezze"
          >
            <Scissors className="w-3.5 h-3.5" />
            {applyTrim ? 'Bordi rifilati' : 'Scansione grezza'}
          </button>

          <button
            type="button"
            onClick={() => setShowGuides((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors ${
              showGuides
                ? 'bg-emerald-900/60 border-emerald-600 text-emerald-100'
                : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
            title="Mostra/nascondi guide orizzontali su entrambe le plance (tasto G)"
          >
            <Grid className="w-3.5 h-3.5" />
            Guide righe
          </button>

          <div className="inline-flex items-center border border-slate-700 rounded bg-slate-800">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(70, z - 20))}
              className="p-1.5 text-slate-300 hover:bg-slate-700"
              title="Riduci zoom"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(100)}
              className="px-2 text-[11px] font-mono tabular-nums text-slate-200 hover:text-white"
              title="Adatta alla finestra"
            >
              {zoom}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(240, z + 20))}
              className="p-1.5 text-slate-300 hover:bg-slate-700"
              title="Aumenta zoom"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 rounded"
            title="Chiudi vista a pagina intera (Esc)"
          >
            <X className="w-4 h-4" />
            Chiudi
          </button>
        </div>
      </header>

      {/* Optional Coherence Suggestion Banner */}
      {report && (report.status === 'error' || report.status === 'warning') && (
        <div
          className={`px-4 py-2 border-b text-xs flex flex-wrap items-center justify-between gap-3 shrink-0 ${
            report.status === 'error'
              ? 'bg-red-950/80 border-red-800 text-red-100'
              : 'bg-amber-950/80 border-amber-800 text-amber-100'
          }`}
        >
          <div>
            <strong>{report.summary}</strong>
            {report.suggestion && (
              <span className="ml-2 opacity-90">— {report.suggestion.message}</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {report.suggestion && (
              <button
                type="button"
                onClick={() => onApplySuggestion(safeIndex, report.suggestion!.type)}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Applica correzione suggerita
              </button>
            )}
            <button
              type="button"
              onClick={() => onMarkVerified(spread.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-emerald-700 hover:bg-emerald-600 text-white rounded"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Segna OK
            </button>
          </div>
        </div>
      )}

      {/* Full-Page Side-by-Side 2 Plates Canvas Viewport */}
      <div className="flex-1 overflow-auto p-3 flex items-center justify-center relative bg-slate-950">
        {loading && (
          <div className="absolute inset-0 z-20 bg-slate-950/60 flex items-center justify-center">
            <div className="flex items-center gap-2 px-4 py-2 bg-slate-900 border border-slate-700 rounded-md text-xs text-slate-200">
              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              Caricamento 2 plance ad alta leggibilità...
            </div>
          </div>
        )}

        <div
          className="relative flex items-stretch justify-center gap-0.5 mx-auto"
          style={{
            width: zoom === 100 ? '100%' : `${zoom}%`,
            maxWidth: zoom === 100 ? '1800px' : 'none',
            height: zoom === 100 ? '100%' : 'auto',
          }}
        >
          {/* Left Plate (Plancia SX) */}
          <div className="flex-1 min-w-0 flex flex-col items-end justify-center relative">
            <div className="relative h-full max-h-[calc(100vh-158px)] flex items-center justify-end">
              {spread.left ? (
                <div className="relative inline-flex max-h-full">
                  <canvas
                    ref={leftCanvasRef}
                    className={`bg-white shadow-lg border border-slate-700 block ${
                      zoom === 100
                        ? 'max-h-[calc(100vh-164px)] max-w-full w-auto h-auto object-contain'
                        : 'w-full h-auto'
                    }`}
                  />
                  <span className="pointer-events-none absolute top-2 left-2 px-2 py-0.5 text-[11px] font-mono tabular-nums font-semibold bg-slate-900/85 text-white border border-slate-700 rounded">
                    PLANCIA SX · pag. {spread.left.pageIndex + 1} ({leftRot}°)
                  </span>
                </div>
              ) : (
                <div className="w-[34vw] h-[72vh] border-2 border-dashed border-slate-700 bg-slate-900/60 rounded flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                  <span className="font-mono font-bold text-slate-300">PLANCIA SX VUOTA</span>
                  <span>Nessuna facciata assegnata in questo slot</span>
                </div>
              )}
            </div>
          </div>

          {/* Center Spine Hairline */}
          <div className="w-0.5 bg-blue-500/70 shrink-0 self-stretch" />

          {/* Right Plate (Plancia DX) */}
          <div className="flex-1 min-w-0 flex flex-col items-start justify-center relative">
            <div className="relative h-full max-h-[calc(100vh-158px)] flex items-center justify-start">
              {spread.right ? (
                <div className="relative inline-flex max-h-full">
                  <canvas
                    ref={rightCanvasRef}
                    className={`bg-white shadow-lg border border-slate-700 block ${
                      zoom === 100
                        ? 'max-h-[calc(100vh-164px)] max-w-full w-auto h-auto object-contain'
                        : 'w-full h-auto'
                    }`}
                  />
                  <span className="pointer-events-none absolute top-2 right-2 px-2 py-0.5 text-[11px] font-mono tabular-nums font-semibold bg-slate-900/85 text-white border border-slate-700 rounded">
                    PLANCIA DX · pag. {spread.right.pageIndex + 1} ({rightRot}°)
                  </span>
                </div>
              ) : (
                <div className="w-[34vw] h-[72vh] border-2 border-dashed border-slate-700 bg-slate-900/60 rounded flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
                  <span className="font-mono font-bold text-slate-300">PLANCIA DX VUOTA</span>
                  <span>Nessuna facciata assegnata in questo slot</span>
                </div>
              )}
            </div>
          </div>

          {/* Continuous Horizontal Alignment Guides spanning across BOTH plates */}
          {showGuides && (renderedSizes.left || renderedSizes.right) && (
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-evenly">
              {[0, 1, 2, 3, 4, 5, 6, 7].map((idx) => (
                <div
                  key={idx}
                  className="w-full border-t border-emerald-400/55"
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Interactive Correction Bar */}
      <footer className="px-4 py-2.5 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
        {/* SX Quick Actions */}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-mono font-bold text-slate-400 mr-1">SX:</span>
          <button
            type="button"
            onClick={() => onRotateHalfOverride(safeIndex, 'left')}
            disabled={!spread.left}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-35 border border-slate-700 rounded text-slate-200"
          >
            <RotateCw className="w-3.5 h-3.5" />
            +90°
          </button>
          <button
            type="button"
            onClick={() => onRequestInsertBlank(safeIndex, 'left')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-900/70 hover:bg-blue-800 border border-blue-700 rounded text-blue-100 font-semibold"
          >
            <PlusSquare className="w-3.5 h-3.5" />
            Inserisci pagina vuota SX...
          </button>
          <button
            type="button"
            onClick={() => onRemoveHalfShift(safeIndex, 'left')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 hover:bg-red-900/70 border border-slate-700 hover:border-red-700 rounded text-slate-200"
          >
            <MinusSquare className="w-3.5 h-3.5" />
            Rimuovi SX (risali)
          </button>
        </div>

        {/* Center Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSwapSpread(safeIndex)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200 font-medium"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            Inverti SX ↔ DX
          </button>
          <button
            type="button"
            onClick={() => onMarkVerified(spread.id)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 rounded text-white font-semibold"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            Verificato OK
          </button>
        </div>

        {/* DX Quick Actions */}
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-mono font-bold text-slate-400 mr-1">DX:</span>
          <button
            type="button"
            onClick={() => onRotateHalfOverride(safeIndex, 'right')}
            disabled={!spread.right}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-35 border border-slate-700 rounded text-slate-200"
          >
            <RotateCw className="w-3.5 h-3.5" />
            +90°
          </button>
          <button
            type="button"
            onClick={() => onRequestInsertBlank(safeIndex, 'right')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-900/70 hover:bg-blue-800 border border-blue-700 rounded text-blue-100 font-semibold"
          >
            <PlusSquare className="w-3.5 h-3.5" />
            Inserisci pagina vuota DX...
          </button>
          <button
            type="button"
            onClick={() => onRemoveHalfShift(safeIndex, 'right')}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-800 hover:bg-red-900/70 border border-slate-700 hover:border-red-700 rounded text-slate-200"
          >
            <MinusSquare className="w-3.5 h-3.5" />
            Rimuovi DX (risali)
          </button>
        </div>
      </footer>
    </div>
  );
};
