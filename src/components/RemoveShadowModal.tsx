import React, { useState, useEffect, useRef, useMemo } from 'react';
import { pdfjs } from 'react-pdf';
import {
  X,
  Wand2,
  Palette,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  RotateCcw,
  SplitSquareHorizontal,
  Eye,
  Loader2,
  BookOpenCheck,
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
  type ShadowRemovalOptions,
  type ShadowDetailMode,
  type CpuPowerMode,
  DEFAULT_SHADOW_REMOVAL_OPTIONS,
  applyBindingShadowRemoval,
  getWorkerCountForMode,
} from '@/lib/pdf-utils';

interface RemoveShadowModalProps {
  isOpen: boolean;
  files: PDFFile[];
  pages: PageItem[];
  selectedPagesCount: number;
  onConfirm: (options: ShadowRemovalOptions) => void;
  onCancel: () => void;
}

type PreviewViewMode = 'split' | 'after' | 'before';

interface Preset {
  id: string;
  label: string;
  desc: string;
  values: Partial<ShadowRemovalOptions>;
}

const PRESETS: Preset[] = [
  {
    id: 'register',
    label: 'Registri / Penna blu',
    desc: 'Ideale per manoscritti e tabelle',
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
    desc: 'Scala di grigi nitida risparmio toner',
    values: {
      strength: 90,
      whiteCleanup: 65,
      inkContrast: 50,
      detailMode: 'standard',
      keepColor: false,
    },
  },
];

export function RemoveShadowModal({
  isOpen,
  files,
  pages,
  selectedPagesCount,
  onConfirm,
  onCancel,
}: RemoveShadowModalProps) {
  const [options, setOptions] = useState<ShadowRemovalOptions>(DEFAULT_SHADOW_REMOVAL_OPTIONS);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [viewMode, setViewMode] = useState<PreviewViewMode>('split');
  const [splitPercent, setSplitPercent] = useState(45);
  const [previewZoom, setPreviewZoom] = useState(1.0);
  const [isFullscreenPreview, setIsFullscreenPreview] = useState(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isLoadingPage, setIsLoadingPage] = useState(false);
  const [isProcessingPreview, setIsProcessingPreview] = useState(false);
  const [previewDimensions, setPreviewDimensions] = useState<{ w: number; h: number } | null>(null);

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

  // Render the selected preview page into originalImageDataRef
  useEffect(() => {
    if (!isOpen || nonBlankPages.length === 0) return;

    let cancelled = false;
    const clampedIdx = Math.min(previewIdx, nonBlankPages.length - 1);
    const pageItem = nonBlankPages[clampedIdx];
    const file = files.find((f) => f.id === pageItem.fileId);
    if (!file) return;

    const loadPreviewPage = async () => {
      setIsLoadingPage(true);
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

        // Paint original canvas
        if (originalCanvasRef.current) {
          originalCanvasRef.current.width = w;
          originalCanvasRef.current.height = h;
          const origCtx = originalCanvasRef.current.getContext('2d');
          origCtx?.putImageData(imgData, 0, 0);
        }

        offscreen.width = 0;
        offscreen.height = 0;
      } catch (err) {
        console.error('Errore caricamento anteprima:', err);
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

  // Re-run shadow removal on preview whenever options or loaded page change (debounced)
  useEffect(() => {
    if (!isOpen || !previewDimensions || !originalImageDataRef.current) return;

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

      applyBindingShadowRemoval(cloned, options);

      dstCanvas.width = src.width;
      dstCanvas.height = src.height;
      const dstCtx = dstCanvas.getContext('2d');
      dstCtx?.putImageData(cloned, 0, 0);
      setIsProcessingPreview(false);
    }, 60);

    return () => window.clearTimeout(timer);
  }, [
    isOpen,
    previewDimensions,
    options.strength,
    options.whiteCleanup,
    options.inkContrast,
    options.detailMode,
    options.keepColor,
    options.cleanCenterGutter,
    options.gutterPosition,
    options.gutterWidth,
  ]);

  // Handle interactive split divider dragging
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

  const updateOption = <K extends keyof ShadowRemovalOptions>(
    key: K,
    value: ShadowRemovalOptions[K]
  ) => {
    setOptions((prev) => ({ ...prev, [key]: value }));
  };

  const applyPreset = (preset: Preset) => {
    setOptions((prev) => ({ ...prev, ...preset.values }));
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

  const detailModes: { id: ShadowDetailMode; label: string }[] = [
    { id: 'fine', label: 'Fine' },
    { id: 'standard', label: 'Standard' },
    { id: 'wide', label: 'Ampio' },
  ];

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
            <div className="w-8 h-8 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center">
              <BookOpenCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                Rimuovi Ombra Rilegatura
              </h3>
              <p className="text-xs text-slate-500">
                Normalizzazione adattiva dello sfondo: elimina l&apos;ombra centrale preservando scrittura e tabelle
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

        {/* Body: Left Live Preview + Right Controls */}
        <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
          {/* Preview Panel */}
          <div className="flex-1 bg-slate-100 flex flex-col min-h-[260px] lg:min-h-0 border-b lg:border-b-0 lg:border-r border-slate-200 overflow-hidden">
            {/* Preview Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-white/90 border-b border-slate-200 flex-shrink-0">
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                <button
                  onClick={() => setViewMode('split')}
                  className={cn(
                    'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                    viewMode === 'split'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  <SplitSquareHorizontal className="w-3.5 h-3.5" />
                  Confronto
                </button>
                <button
                  onClick={() => setViewMode('after')}
                  className={cn(
                    'flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                    viewMode === 'after'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  <Eye className="w-3.5 h-3.5" />
                  Risultato
                </button>
                <button
                  onClick={() => setViewMode('before')}
                  className={cn(
                    'px-2.5 py-1 rounded-md text-xs font-medium transition-all',
                    viewMode === 'before'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  )}
                >
                  Originale
                </button>
              </div>

              <div className="flex items-center gap-2">
                {/* Preview Zoom Controls */}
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
                    className="px-1.5 text-[11px] font-mono font-semibold text-slate-700 hover:text-indigo-600"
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
                      ? 'bg-indigo-600 border-indigo-600 text-white'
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

            {/* Canvas Comparison Area */}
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
                  {/* Base Canvas: Processed Result */}
                  <canvas
                    ref={processedCanvasRef}
                    className={cn(
                      'block',
                      previewZoom !== 1.0
                        ? 'w-full h-auto'
                        : isFullscreenPreview
                        ? 'max-w-full max-h-[80vh] w-auto h-auto'
                        : 'max-w-full max-h-[55vh] lg:max-h-[66vh] w-auto h-auto',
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

                  {/* Optional Center Gutter Guide */}
                  {options.cleanCenterGutter && (
                    <div
                      className="absolute top-0 bottom-0 border-x border-dashed border-indigo-500/80 bg-indigo-500/10 pointer-events-none z-10"
                      style={{
                        left: `${options.gutterPosition - options.gutterWidth / 2}%`,
                        width: `${options.gutterWidth}%`,
                      }}
                    />
                  )}

                  {/* Split Handle */}
                  {viewMode === 'split' && !isLoadingPage && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-indigo-600 shadow-[0_0_6px_rgba(0,0,0,0.35)] pointer-events-none z-20"
                      style={{ left: `${splitPercent}%` }}
                    >
                      <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-indigo-600 text-white shadow-md border-2 border-white flex items-center justify-center">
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
                      <span className="absolute top-2 right-2 z-20 px-2 py-0.5 rounded bg-indigo-600/90 text-white text-[11px] font-medium pointer-events-none">
                        Senza Ombra
                      </span>
                    </>
                  )}

                  {/* Loading / Updating Indicator */}
                  {(isLoadingPage || isProcessingPreview) && (
                    <div className="absolute inset-0 bg-white/50 backdrop-blur-[1px] flex items-center justify-center z-30">
                      <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-full shadow border border-slate-200 text-xs font-medium text-slate-700">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                        {isLoadingPage ? 'Caricamento pagina...' : 'Aggiornamento...'}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {viewMode === 'split' && (
              <div className="px-4 py-1.5 bg-slate-100 border-t border-slate-200 text-center text-[11px] text-slate-500 flex-shrink-0">
                Trascina la barra verticale sull&apos;anteprima per confrontare prima e dopo
              </div>
            )}
          </div>

          {/* Right Controls Sidebar */}
          <div className="w-full lg:w-[360px] flex-shrink-0 bg-white overflow-y-auto p-5 space-y-5">
            {/* Batch Scope Badge */}
            <div>
              {selectedPagesCount > 0 ? (
                <div className="text-xs bg-indigo-50 text-indigo-800 border border-indigo-200 px-3 py-2 rounded-lg font-medium">
                  Verrà applicato in batch alle <strong>{selectedPagesCount}</strong> pagine selezionate.
                </div>
              ) : (
                <div className="text-xs bg-amber-50 text-amber-900 border border-amber-200 px-3 py-2 rounded-lg font-medium">
                  Nessuna selezione: verrà applicato in batch a <strong>tutte le {pages.length} pagine</strong>.
                </div>
              )}
            </div>

            {/* Presets */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Profili Rapidi
                </span>
                <button
                  onClick={() => setOptions(DEFAULT_SHADOW_REMOVAL_OPTIONS)}
                  className="text-xs text-slate-500 hover:text-indigo-600 flex items-center gap-1 transition-colors"
                  title="Ripristina predefiniti"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {PRESETS.map((preset) => {
                  const isActive =
                    options.strength === preset.values.strength &&
                    options.whiteCleanup === preset.values.whiteCleanup &&
                    options.inkContrast === preset.values.inkContrast &&
                    options.keepColor === preset.values.keepColor &&
                    options.detailMode === preset.values.detailMode;
                  return (
                    <button
                      key={preset.id}
                      onClick={() => applyPreset(preset)}
                      className={cn(
                        'text-left px-3 py-2 rounded-lg border transition-all',
                        isActive
                          ? 'border-indigo-600 bg-indigo-50/70 shadow-sm'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50/40'
                      )}
                    >
                      <div className="text-xs font-semibold text-slate-800">{preset.label}</div>
                      <div className="text-[11px] text-slate-500">{preset.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Fine Controls */}
            <div className="space-y-4 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Regolazione Fine
              </div>

              {/* Strength */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Intensità rimozione ombra</span>
                  <span className="font-mono text-indigo-700 font-semibold">{options.strength}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={options.strength}
                  onChange={(e) => updateOption('strength', Number(e.target.value))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>

              {/* White Cleanup */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Pulizia sfondo bianco</span>
                  <span className="font-mono text-indigo-700 font-semibold">{options.whiteCleanup}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={options.whiteCleanup}
                  onChange={(e) => updateOption('whiteCleanup', Number(e.target.value))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>

              {/* Ink Contrast */}
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="font-medium text-slate-700">Nitidezza testo e righe</span>
                  <span className="font-mono text-indigo-700 font-semibold">{options.inkContrast}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={options.inkContrast}
                  onChange={(e) => updateOption('inkContrast', Number(e.target.value))}
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>

              {/* Adaptive Radius Mode */}
              <div>
                <div className="text-xs font-medium text-slate-700 mb-1.5">
                  Raggio analisi ombra
                </div>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-lg">
                  {detailModes.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => updateOption('detailMode', m.id)}
                      className={cn(
                        'py-1.5 text-xs font-medium rounded-md transition-all',
                        options.detailMode === m.id
                          ? 'bg-white text-indigo-700 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Toggles */}
            <div className="space-y-3 pt-2 border-t border-slate-100">
              {/* Preserve Colors */}
              <div className="flex items-center justify-between bg-slate-50 p-3 rounded-xl border border-slate-100">
                <div className="flex items-center gap-2.5 pr-2">
                  <Palette className="w-4 h-4 text-indigo-600 flex-shrink-0" />
                  <div>
                    <div className="text-xs font-semibold text-slate-800">Preserva colori (penna blu)</div>
                    <div className="text-[11px] text-slate-500">Disattiva per scala di grigi</div>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer flex-shrink-0">
                  <input
                    type="checkbox"
                    checked={options.keepColor}
                    onChange={(e) => updateOption('keepColor', e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600" />
                </label>
              </div>

              {/* Optional Center Gutter Strip */}
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="pr-2">
                    <div className="text-xs font-semibold text-slate-800">Pulisci fascia piega centrale</div>
                    <div className="text-[11px] text-slate-500">Fascia bianca opzionale sulla cucitura</div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer flex-shrink-0">
                    <input
                      type="checkbox"
                      checked={options.cleanCenterGutter}
                      onChange={(e) => updateOption('cleanCenterGutter', e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-10 h-5 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600" />
                  </label>
                </div>

                {options.cleanCenterGutter && (
                  <div className="space-y-2 pt-2 border-t border-slate-200/70">
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                        <span>Posizione piega</span>
                        <span className="font-mono">{options.gutterPosition.toFixed(1)}%</span>
                      </div>
                      <input
                        type="range"
                        min={35}
                        max={65}
                        step={0.5}
                        value={options.gutterPosition}
                        onChange={(e) => updateOption('gutterPosition', Number(e.target.value))}
                        className="w-full accent-indigo-600 cursor-pointer"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                        <span>Larghezza fascia</span>
                        <span className="font-mono">{options.gutterWidth.toFixed(1)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={8}
                        step={0.5}
                        value={options.gutterWidth}
                        onChange={(e) => updateOption('gutterWidth', Number(e.target.value))}
                        className="w-full accent-indigo-600 cursor-pointer"
                      />
                    </div>
                  </div>
                )}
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
                        ? 'bg-white text-indigo-700 shadow-sm'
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
                        ? 'bg-white text-indigo-700 shadow-sm'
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
                        ? 'bg-white text-indigo-700 shadow-sm'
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
                    <Cpu className="w-3.5 h-3.5 text-indigo-600" />
                    Potenza CPU (Batch Parallelo)
                  </span>
                  <span className="text-[11px] font-mono text-indigo-700 font-semibold">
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
                          ? 'bg-white text-indigo-700 shadow-sm'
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
            className="flex items-center gap-2 px-5 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 active:bg-indigo-800 shadow-md transition-colors"
          >
            <Wand2 className="w-4 h-4" />
            {selectedPagesCount > 0
              ? `Applica a ${selectedPagesCount} pagine`
              : `Applica a tutte (${pages.length} pag.)`}
          </button>
        </div>
      </div>
    </div>
  );
}
