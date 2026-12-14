import React, { useState, useEffect, useRef, useMemo } from 'react';
import { pdfjs } from 'react-pdf';
import {
  X,
  Wand2,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  RotateCcw,
  SplitSquareHorizontal,
  Eye,
  Loader2,
  Ruler,
  Grid3x3,
  Crop,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  Cpu,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  type PDFFile,
  type PageItem,
  type DeskewOptions,
  type DeskewGeometryMode,
  type DeskewDetectionResult,
  type CpuPowerMode,
  DEFAULT_DESKEW_OPTIONS,
  detectDeskewAngles,
  applyDeskewWithAngles,
  getWorkerCountForMode,
} from '@/lib/pdf-utils';

interface DeskewModalProps {
  isOpen: boolean;
  files: PDFFile[];
  pages: PageItem[];
  selectedPagesCount: number;
  onConfirm: (options: DeskewOptions) => void;
  onCancel: () => void;
}

type PreviewViewMode = 'split' | 'after' | 'before';

function formatSignedAngle(val: number): string {
  const fixed = Math.abs(val) < 0.005 ? '0.00' : val.toFixed(2);
  if (val > 0.005) return `+${fixed}°`;
  return `${fixed}°`;
}

export function DeskewModal({
  isOpen,
  files,
  pages,
  selectedPagesCount,
  onConfirm,
  onCancel,
}: DeskewModalProps) {
  const [options, setOptions] = useState<DeskewOptions>(DEFAULT_DESKEW_OPTIONS);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [viewMode, setViewMode] = useState<PreviewViewMode>('after');
  const [showGrid, setShowGrid] = useState(true);
  const [splitPercent, setSplitPercent] = useState(50);
  const [previewZoom, setPreviewZoom] = useState(1.0);
  const [isFullscreenPreview, setIsFullscreenPreview] = useState(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isLoadingPage, setIsLoadingPage] = useState(false);
  const [isProcessingPreview, setIsProcessingPreview] = useState(false);
  const [previewDimensions, setPreviewDimensions] = useState<{ w: number; h: number } | null>(null);
  const [baseDetection, setBaseDetection] = useState<DeskewDetectionResult | null>(null);

  const originalCanvasRef = useRef<HTMLCanvasElement>(null);
  const processedCanvasRef = useRef<HTMLCanvasElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);
  const originalImageDataRef = useRef<ImageData | null>(null);

  const nonBlankPages = useMemo(() => pages.filter((p) => !p.isBlank), [pages]);

  useEffect(() => {
    if (isOpen) {
      setPreviewIdx(0);
      setPreviewZoom(1.0);
      setIsFullscreenPreview(false);
    }
  }, [isOpen]);

  // 1. Render selected preview page into originalImageDataRef
  useEffect(() => {
    if (!isOpen || nonBlankPages.length === 0) return;

    let cancelled = false;
    const clampedIdx = Math.min(previewIdx, nonBlankPages.length - 1);
    const pageItem = nonBlankPages[clampedIdx];
    const file = files.find((f) => f.id === pageItem.fileId);
    if (!file) return;

    const loadPreviewPage = async () => {
      setIsLoadingPage(true);
      setBaseDetection(null);
      let pdfDoc: any = null;
      try {
        pdfDoc = await pdfjs.getDocument({ data: file.data.slice(0) }).promise;
        if (cancelled) return;

        const page = await pdfDoc.getPage(pageItem.pageIndex + 1);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1.0, rotation: pageItem.rotation || 0 });
        const maxPreviewDim = 1100;
        const scale = Math.min(1.8, maxPreviewDim / Math.max(baseVp.width, baseVp.height));
        const viewport = page.getViewport({ scale, rotation: pageItem.rotation || 0 });

        const w = Math.max(1, Math.round(viewport.width));
        const h = Math.max(1, Math.round(viewport.height));

        const offscreen = document.createElement('canvas');
        offscreen.width = w;
        offscreen.height = h;
        const offCtx = offscreen.getContext('2d', { willReadFrequently: true, alpha: false });
        if (!offCtx) return;

        offCtx.fillStyle = '#ffffff';
        offCtx.fillRect(0, 0, w, h);

        await (page.render as any)({ canvasContext: offCtx, viewport }).promise;
        if (cancelled) return;

        const imgData = offCtx.getImageData(0, 0, w, h);
        originalImageDataRef.current = imgData;
        setPreviewDimensions({ w, h });

        if (originalCanvasRef.current) {
          originalCanvasRef.current.width = w;
          originalCanvasRef.current.height = h;
          const origCtx = originalCanvasRef.current.getContext('2d');
          origCtx?.putImageData(imgData, 0, 0);
        }

        offscreen.width = 0;
        offscreen.height = 0;
      } catch (err) {
        console.error('Errore caricamento anteprima deskew:', err);
      } finally {
        if (pdfDoc) {
          try {
            await pdfDoc.destroy();
          } catch {
            // ignore
          }
        }
        if (!cancelled) {
          setIsLoadingPage(false);
        }
      }
    };

    loadPreviewPage();

    return () => {
      cancelled = true;
    };
  }, [isOpen, previewIdx, nonBlankPages, files]);

  // 2. Detect geometric skew angles whenever page or detection parameters change
  useEffect(() => {
    if (!isOpen || !previewDimensions || !originalImageDataRef.current) return;

    setIsProcessingPreview(true);
    const timer = window.setTimeout(() => {
      const src = originalImageDataRef.current;
      if (!src) {
        setIsProcessingPreview(false);
        return;
      }
      const detected = detectDeskewAngles(src, {
        ...options,
        manualOffset: 0,
      });
      setBaseDetection(detected);
    }, 30);

    return () => window.clearTimeout(timer);
  }, [
    isOpen,
    previewDimensions,
    options.pageMode,
    options.splitPosition,
    options.maxAngle,
    options.geometryMode,
    options.minAngleThreshold,
  ]);

  // Derive effective detection with manualOffset applied
  const effectiveDetection = useMemo<DeskewDetectionResult | null>(() => {
    if (!baseDetection) return null;
    if (options.pageMode === 'spread') {
      const leftBase = baseDetection.appliedLeftAngle ?? 0;
      const rightBase = baseDetection.appliedRightAngle ?? 0;
      const appliedLeft = Math.round((leftBase + options.manualOffset) * 100) / 100;
      const appliedRight = Math.round((rightBase + options.manualOffset) * 100) / 100;
      return {
        ...baseDetection,
        appliedAngle: Math.round(((appliedLeft + appliedRight) / 2) * 100) / 100,
        appliedLeftAngle: appliedLeft,
        appliedRightAngle: appliedRight,
      };
    }
    const applied = Math.round((baseDetection.appliedAngle + options.manualOffset) * 100) / 100;
    return {
      ...baseDetection,
      appliedAngle: applied,
    };
  }, [baseDetection, options.pageMode, options.manualOffset]);

  // 3. Apply bilinear rotation with white fill & optional autoCrop to processed preview canvas
  useEffect(() => {
    if (!isOpen || !previewDimensions || !originalImageDataRef.current || !effectiveDetection) return;

    setIsProcessingPreview(true);
    const timer = window.setTimeout(() => {
      const src = originalImageDataRef.current;
      const dstCanvas = processedCanvasRef.current;
      if (!src || !dstCanvas) {
        setIsProcessingPreview(false);
        return;
      }

      const cloned = new ImageData(
        new Uint8ClampedArray(src.data),
        src.width,
        src.height
      );

      applyDeskewWithAngles(cloned, effectiveDetection, options);

      dstCanvas.width = src.width;
      dstCanvas.height = src.height;
      const dstCtx = dstCanvas.getContext('2d');
      dstCtx?.putImageData(cloned, 0, 0);
      setIsProcessingPreview(false);
    }, 40);

    return () => window.clearTimeout(timer);
  }, [
    isOpen,
    previewDimensions,
    effectiveDetection,
    options.pageMode,
    options.splitPosition,
    options.autoCrop,
  ]);

  // Interactive split divider dragging
  useEffect(() => {
    if (!isDraggingSplit) return;

    const updateSplitFromClientX = (clientX: number) => {
      const container = previewContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.max(2, Math.min(98, pct)));
    };

    const handleMove = (e: MouseEvent) => updateSplitFromClientX(e.clientX);
    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        updateSplitFromClientX(e.touches[0].clientX);
      }
    };
    const handleUp = () => setIsDraggingSplit(false);

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('touchmove', handleTouchMove);
    window.addEventListener('touchend', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleUp);
    };
  }, [isDraggingSplit]);

  if (!isOpen) return null;

  const updateOption = <K extends keyof DeskewOptions>(
    key: K,
    value: DeskewOptions[K]
  ) => {
    setOptions((prev) => ({ ...prev, [key]: value }));
  };

  const handlePointerDownPreview = (e: React.MouseEvent<HTMLDivElement>) => {
    if (viewMode !== 'split') return;
    const container = previewContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setSplitPercent(Math.max(2, Math.min(98, pct)));
    setIsDraggingSplit(true);
  };

  const geometryModes: { id: DeskewGeometryMode; label: string; desc: string }[] = [
    { id: 'all', label: 'Tutti', desc: 'Linee + Testo' },
    { id: 'lines', label: 'Tabelle', desc: 'Righe forti' },
    { id: 'horizontal', label: 'Orizzontali', desc: 'Solo righe' },
  ];

  const maxAngleChoices = [5, 10, 15];
  const minThresholdChoices = [0.1, 0.15, 0.3];

  const cpuModes: { id: CpuPowerMode; label: string; cores: number }[] = [
    { id: 'balanced', label: 'Bilanciata', cores: getWorkerCountForMode('balanced') },
    { id: 'fast', label: 'Veloce', cores: getWorkerCountForMode('fast') },
    { id: 'max', label: 'Massima', cores: getWorkerCountForMode('max') },
  ];

  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm overflow-hidden',
        isFullscreenPreview ? 'p-0' : 'p-3 sm:p-4'
      )}
    >
      <div
        className={cn(
          'bg-white shadow-2xl w-full flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200',
          isFullscreenPreview
            ? 'h-screen max-w-none max-h-none rounded-none'
            : 'rounded-2xl max-w-6xl max-h-[calc(100vh-1.5rem)]'
        )}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <Ruler className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                Raddrizzamento Automatico (Deskew Geometrico)
              </h3>
              <p className="text-xs text-slate-500">
                Rileva automaticamente l&apos;inclinazione da tabelle, bordi e righe di testo e riempie in bianco i margini ruotati
              </p>
            </div>
          </div>
          <button
            onClick={onCancel}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
            title="Chiudi"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Left Preview Panel */}
          <div className="flex-1 bg-slate-100 flex flex-col min-h-[260px] lg:min-h-0 border-b lg:border-b-0 lg:border-r border-slate-200 overflow-hidden">
            {/* Preview Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-white/90 border-b border-slate-200 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                  <button
                    onClick={() => setViewMode('after')}
                    className={cn(
                      'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                      viewMode === 'after'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Raddrizzata
                  </button>
                  <button
                    onClick={() => setViewMode('split')}
                    className={cn(
                      'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                      viewMode === 'split'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    <SplitSquareHorizontal className="w-3.5 h-3.5" />
                    Confronto
                  </button>
                  <button
                    onClick={() => setViewMode('before')}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                      viewMode === 'before'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    Originale
                  </button>
                </div>

                {/* Alignment Grid Toggle */}
                <button
                  onClick={() => setShowGrid((g) => !g)}
                  className={cn(
                    'flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors',
                    showGrid
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  )}
                  title="Mostra/nascondi griglia di allineamento"
                >
                  <Grid3x3 className="w-3.5 h-3.5" />
                  Griglia
                </button>
              </div>

              <div className="flex items-center gap-2">
                {/* Preview Zoom */}
                <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg">
                  <button
                    onClick={() => setPreviewZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                    disabled={previewZoom <= 0.5}
                    className="p-1 rounded hover:bg-white hover:shadow-sm disabled:opacity-40 text-slate-600"
                    title="Riduci zoom anteprima"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setPreviewZoom(1.0)}
                    className="px-1.5 text-[11px] font-mono font-semibold text-slate-700 hover:text-emerald-700"
                    title="Ripristina 100%"
                  >
                    {Math.round(previewZoom * 100)}%
                  </button>
                  <button
                    onClick={() => setPreviewZoom((z) => Math.min(3.5, Math.round((z + 0.25) * 100) / 100))}
                    disabled={previewZoom >= 3.5}
                    className="p-1 rounded hover:bg-white hover:shadow-sm disabled:opacity-40 text-slate-600"
                    title="Aumenta zoom anteprima"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Fullscreen Preview Toggle */}
                <button
                  onClick={() => setIsFullscreenPreview((v) => !v)}
                  className={cn(
                    'p-1.5 rounded-lg border transition-colors',
                    isFullscreenPreview
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                  )}
                  title={isFullscreenPreview ? 'Esci da tutto schermo' : 'Espandi a tutto schermo'}
                >
                  {isFullscreenPreview ? (
                    <Minimize2 className="w-3.5 h-3.5" />
                  ) : (
                    <Maximize2 className="w-3.5 h-3.5" />
                  )}
                </button>

                {nonBlankPages.length > 1 && (
                  <div className="flex items-center gap-1 text-xs text-slate-600 pl-1 border-l border-slate-200">
                    <button
                      onClick={() => setPreviewIdx((i) => Math.max(0, i - 1))}
                      disabled={previewIdx === 0}
                      className="p-1 rounded hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                      title="Pagina precedente"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="font-medium tabular-nums">
                      {previewIdx + 1}/{nonBlankPages.length}
                    </span>
                    <button
                      onClick={() => setPreviewIdx((i) => Math.min(nonBlankPages.length - 1, i + 1))}
                      disabled={previewIdx >= nonBlankPages.length - 1}
                      className="p-1 rounded hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
                      title="Pagina successiva"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Detected Angle Readout Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-slate-50 border-b border-slate-200 text-xs flex-shrink-0">
              {effectiveDetection ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
                    {options.pageMode === 'spread' ? (
                      <>
                        <span>
                          Rilevato SX:{' '}
                          <strong className="font-mono text-slate-900">
                            {formatSignedAngle(effectiveDetection.leftAngle ?? 0)}
                          </strong>
                          {' · '}Applicato:{' '}
                          <strong className="font-mono text-emerald-700">
                            {formatSignedAngle(-(effectiveDetection.appliedLeftAngle ?? 0))}
                          </strong>
                        </span>
                        <span className="text-slate-300">|</span>
                        <span>
                          DX:{' '}
                          <strong className="font-mono text-slate-900">
                            {formatSignedAngle(effectiveDetection.rightAngle ?? 0)}
                          </strong>
                          {' · '}Applicato:{' '}
                          <strong className="font-mono text-emerald-700">
                            {formatSignedAngle(-(effectiveDetection.appliedRightAngle ?? 0))}
                          </strong>
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          Inclinazione rilevata:{' '}
                          <strong className="font-mono text-slate-900">
                            {formatSignedAngle(effectiveDetection.angle)}
                          </strong>
                        </span>
                        <span className="text-slate-300">→</span>
                        <span>
                          Rotazione correttiva:{' '}
                          <strong className="font-mono text-emerald-700">
                            {Math.abs(effectiveDetection.appliedAngle) < 0.02
                              ? '0.00° (già dritta)'
                              : formatSignedAngle(-effectiveDetection.appliedAngle)}
                          </strong>
                        </span>
                      </>
                    )}
                  </div>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[11px] font-semibold',
                      effectiveDetection.confidence >= 60
                        ? 'bg-emerald-100 text-emerald-800'
                        : effectiveDetection.confidence >= 25
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-slate-200 text-slate-700'
                    )}
                  >
                    Affidabilità {effectiveDetection.confidence}%
                  </span>
                </>
              ) : (
                <span className="text-slate-500">Analisi geometria della pagina in corso...</span>
              )}
            </div>

            {/* Canvas Area */}
            <div className="flex-1 flex items-center justify-center p-4 overflow-auto relative">
              {nonBlankPages.length === 0 ? (
                <p className="text-sm text-slate-500">Nessuna pagina disponibile per l&apos;anteprima.</p>
              ) : (
                <div
                  ref={previewContainerRef}
                  onMouseDown={handlePointerDownPreview}
                  className={cn(
                    'relative inline-block shadow-lg rounded border border-slate-300 bg-white select-none overflow-hidden m-auto flex-shrink-0',
                    viewMode === 'split' && 'cursor-ew-resize'
                  )}
                  style={
                    previewZoom !== 1.0 && previewDimensions
                      ? {
                          width: `${Math.round(previewDimensions.w * 0.55 * previewZoom)}px`,
                        }
                      : undefined
                  }
                >
                  {/* Base Canvas: Deskewed Result */}
                  <canvas
                    ref={processedCanvasRef}
                    className={cn(
                      'block',
                      previewZoom !== 1.0
                        ? 'w-full h-auto'
                        : isFullscreenPreview
                        ? 'max-w-full max-h-[76vh] w-auto h-auto'
                        : 'max-w-full max-h-[52vh] lg:max-h-[62vh] w-auto h-auto',
                      viewMode === 'before' && 'opacity-0'
                    )}
                  />

                  {/* Overlay Canvas: Original */}
                  <canvas
                    ref={originalCanvasRef}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    style={{
                      clipPath:
                        viewMode === 'before'
                          ? 'inset(0 0 0 0)'
                          : viewMode === 'after'
                          ? 'inset(0 100% 0 0)'
                          : `inset(0 ${100 - splitPercent}% 0 0)`,
                    }}
                  />

                  {/* Precision Alignment Grid Overlay */}
                  {showGrid && !isLoadingPage && (
                    <div
                      className="absolute inset-0 pointer-events-none z-10"
                      style={{
                        backgroundImage:
                          'linear-gradient(to right, rgba(16, 185, 129, 0.35) 1px, transparent 1px), linear-gradient(to bottom, rgba(16, 185, 129, 0.35) 1px, transparent 1px)',
                        backgroundSize: '10% 10%',
                      }}
                    />
                  )}

                  {/* Independent Spread Split Center Line */}
                  {options.pageMode === 'spread' && !isLoadingPage && (
                    <div
                      className="absolute top-0 bottom-0 border-l-2 border-dashed border-amber-500/90 pointer-events-none z-10"
                      style={{ left: `${options.splitPosition}%` }}
                    />
                  )}

                  {/* Split Handle */}
                  {viewMode === 'split' && !isLoadingPage && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-emerald-600 shadow-[0_0_6px_rgba(0,0,0,0.35)] pointer-events-none z-20"
                      style={{ left: `${splitPercent}%` }}
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-emerald-600 text-white shadow-md border-2 border-white flex items-center justify-center">
                        <SplitSquareHorizontal className="w-3.5 h-3.5" />
                      </div>
                    </div>
                  )}

                  {/* Corner Labels */}
                  {viewMode === 'split' && !isLoadingPage && (
                    <>
                      <span className="absolute top-2 left-2 z-20 px-2 py-0.5 rounded bg-slate-900/70 text-white text-[11px] font-medium pointer-events-none">
                        Originale
                      </span>
                      <span className="absolute top-2 right-2 z-20 px-2 py-0.5 rounded bg-emerald-600/90 text-white text-[11px] font-medium pointer-events-none">
                        Raddrizzata
                      </span>
                    </>
                  )}

                  {/* Loading / Updating Indicator */}
                  {(isLoadingPage || isProcessingPreview) && (
                    <div className="absolute inset-0 bg-white/50 backdrop-blur-[1px] flex items-center justify-center z-30">
                      <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-full shadow border border-slate-200 text-xs font-medium text-slate-700">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                        {isLoadingPage ? 'Caricamento pagina...' : 'Analisi geometria...'}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-4 py-1.5 bg-slate-100 border-t border-slate-200 text-center text-[11px] text-slate-500 flex-shrink-0">
              {viewMode === 'split'
                ? 'Trascina la barra verticale sull\'anteprima per confrontare prima e dopo'
                : 'Usa la griglia verde per verificare l\'allineamento di tabelle, bordi e righe di testo'}
            </div>
          </div>

          {/* Right Controls Sidebar */}
          <div className="w-full lg:w-[360px] flex-shrink-0 bg-white overflow-y-auto p-5 space-y-5">
            {/* Batch Scope Badge */}
            <div>
              {selectedPagesCount > 0 ? (
                <div className="text-xs bg-emerald-50 text-emerald-900 border border-emerald-200 px-3 py-2 rounded-lg font-medium">
                  Ogni pagina verrà analizzata e raddrizzata individualmente sulle <strong>{selectedPagesCount}</strong> pagine selezionate.
                </div>
              ) : (
                <div className="text-xs bg-amber-50 text-amber-900 border border-amber-200 px-3 py-2 rounded-lg font-medium">
                  Nessuna selezione: verrà applicato in batch a <strong>tutte le {pages.length} pagine</strong> (angolo calcolato pagina per pagina).
                </div>
              )}
            </div>

            {/* Page Mode: Full vs Spread */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Modalità Pagina
                </span>
                <button
                  onClick={() => setOptions(DEFAULT_DESKEW_OPTIONS)}
                  className="text-xs text-slate-500 hover:text-emerald-700 flex items-center gap-1 transition-colors"
                  title="Ripristina predefiniti"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-lg">
                <button
                  onClick={() => updateOption('pageMode', 'full')}
                  className={cn(
                    'py-2 px-2 text-xs font-medium rounded-md transition-all text-center',
                    options.pageMode === 'full'
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  Pagina intera
                </button>
                <button
                  onClick={() => updateOption('pageMode', 'spread')}
                  className={cn(
                    'py-2 px-2 text-xs font-medium rounded-md transition-all text-center',
                    options.pageMode === 'spread'
                      ? 'bg-white text-emerald-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  Doppia pagina (SX/DX)
                </button>
              </div>

              {options.pageMode === 'spread' && (
                <div className="bg-amber-50/70 border border-amber-200/70 rounded-lg p-3 space-y-1.5">
                  <div className="flex justify-between text-[11px] text-amber-950 font-medium">
                    <span>Linea divisione SX / DX</span>
                    <span className="font-mono">{options.splitPosition.toFixed(1)}%</span>
                  </div>
                  <input
                    type="range"
                    min={40}
                    max={60}
                    step={0.5}
                    value={options.splitPosition}
                    onChange={(e) => updateOption('splitPosition', Number(e.target.value))}
                    className="w-full accent-emerald-600 cursor-pointer"
                  />
                  <p className="text-[11px] text-amber-800 leading-snug">
                    Calcola e corregge separatamente l&apos;inclinazione della metà sinistra e destra (ideale per registri aperti).
                  </p>
                </div>
              )}
            </div>

            {/* Geometric Analysis Controls */}
            <div className="space-y-4 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Analisi Geometrica
              </div>

              {/* Reference Geometry Elements */}
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1.5">
                  Elementi geometrici di riferimento
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  {geometryModes.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => updateOption('geometryMode', m.id)}
                      className={cn(
                        'py-1.5 px-1 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                        options.geometryMode === m.id
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      <span>{m.label}</span>
                      <span className="text-[10px] opacity-75">{m.desc}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Max Search Angle */}
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1.5">
                  Range massimo piccoli errori di scansione
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  {maxAngleChoices.map((deg) => (
                    <button
                      key={deg}
                      onClick={() => updateOption('maxAngle', deg)}
                      className={cn(
                        'py-1.5 text-xs font-medium rounded-md transition-all font-mono',
                        options.maxAngle === deg
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      ±{deg}°
                    </button>
                  ))}
                </div>
              </div>

              {/* Minimum Angle Threshold */}
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1.5">
                  Soglia minima (ignora pagine già dritte)
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  {minThresholdChoices.map((th) => (
                    <button
                      key={th}
                      onClick={() => updateOption('minAngleThreshold', th)}
                      className={cn(
                        'py-1.5 text-xs font-medium rounded-md transition-all font-mono',
                        options.minAngleThreshold === th
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      {th.toFixed(2)}°
                    </button>
                  ))}
                </div>
              </div>

              {/* Optional Manual Fine-Tuning */}
              <div>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Rifinitura manuale aggiuntiva</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-emerald-700 font-semibold">
                      {formatSignedAngle(options.manualOffset)}
                    </span>
                    {Math.abs(options.manualOffset) >= 0.01 && (
                      <button
                        onClick={() => updateOption('manualOffset', 0)}
                        className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600"
                      >
                        0°
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  min={-5}
                  max={5}
                  step={0.05}
                  value={options.manualOffset}
                  onChange={(e) => updateOption('manualOffset', Number(e.target.value))}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
              </div>
            </div>

            {/* Borders, Quality & CPU */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              {/* Auto-crop optional toggle (white fill always enabled) */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5 pr-2">
                    <Crop className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-slate-800">Ritaglio automatico angoli</div>
                      <div className="text-[11px] text-slate-500">
                        Disattivo: riempie in bianco senza tagliare nulla
                      </div>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer flex-shrink-0">
                    <input
                      type="checkbox"
                      checked={options.autoCrop}
                      onChange={(e) => updateOption('autoCrop', e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-10 h-5 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
                  </label>
                </div>
                <p className="text-[11px] text-slate-500 border-t border-slate-200/70 pt-1.5">
                  I bordi esterni generati dalla rotazione vengono sempre riempiti in <strong>bianco puro</strong>.
                </p>
              </div>

              {/* Batch Resolution */}
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1.5">
                  Qualità elaborazione
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  <button
                    onClick={() => updateOption('qualityMode', 'original')}
                    className={cn(
                      'py-1.5 px-1 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                      (options.qualityMode ?? 'original') === 'original'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    <span>Originale</span>
                    <span className="text-[10px] opacity-75">1:1</span>
                  </button>
                  <button
                    onClick={() => updateOption('qualityMode', 'compact')}
                    className={cn(
                      'py-1.5 px-1 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                      options.qualityMode === 'compact'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    <span>Compatta</span>
                    <span className="text-[10px] opacity-75">Veloce</span>
                  </button>
                  <button
                    onClick={() => updateOption('qualityMode', 'fast_draft')}
                    className={cn(
                      'py-1.5 px-1 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                      options.qualityMode === 'fast_draft'
                        ? 'bg-white text-emerald-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    )}
                  >
                    <span>Ultra-Veloce</span>
                    <span className="text-[10px] opacity-75">Leggera</span>
                  </button>
                </div>
              </div>

              {/* Parallel CPU Power */}
              <div>
                <div className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1.5">
                  <span className="flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-emerald-600" />
                    Potenza CPU (Batch Parallelo)
                  </span>
                  <span className="text-[11px] font-mono text-emerald-700 font-semibold">
                    {getWorkerCountForMode(options.cpuPower ?? 'max')} core
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  {cpuModes.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => updateOption('cpuPower', m.id)}
                      className={cn(
                        'py-1.5 px-1 text-xs font-medium rounded-md transition-all flex flex-col items-center leading-tight',
                        (options.cpuPower ?? 'max') === m.id
                          ? 'bg-white text-emerald-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      <span>{m.label}</span>
                      <span className="text-[10px] opacity-75 font-mono">
                        {m.id === 'max' ? `${m.cores} (tutti)` : `${m.cores} core`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex-shrink-0">
          <button
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-200/60 rounded-lg transition-colors"
          >
            Annulla
          </button>
          <button
            onClick={() => onConfirm(options)}
            className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 text-white rounded-lg text-sm font-semibold hover:bg-emerald-700 active:bg-emerald-800 shadow-md transition-colors"
          >
            <Wand2 className="w-4 h-4" />
            {selectedPagesCount > 0
              ? `Raddrizza ${selectedPagesCount} pagine`
              : `Raddrizza tutte (${pages.length} pag.)`}
          </button>
        </div>
      </div>
    </div>
  );
}
