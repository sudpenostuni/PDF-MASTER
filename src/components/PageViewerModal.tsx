import React, { useState, useEffect, useRef, useCallback } from 'react';
import { pdfjs } from 'react-pdf';
import {
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Loader2,
  Scan,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { type PDFFile, type PageItem } from '@/lib/pdf-utils';

interface PageViewerModalProps {
  isOpen: boolean;
  files: PDFFile[];
  pages: PageItem[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onRotate?: (pageId: string) => void;
  onClose: () => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5.0;
const ZOOM_STEP = 0.25;

export function PageViewerModal({
  isOpen,
  files,
  pages,
  currentIndex,
  onChangeIndex,
  onRotate,
  onClose,
}: PageViewerModalProps) {
  const [zoom, setZoom] = useState<number>(1.0); // Relative to fit-to-screen (1.0 = Fit)
  const [fitScale, setFitScale] = useState<number>(1.0);
  const [pageBaseSize, setPageBaseSize] = useState<{ width: number; height: number } | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panStartRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number }>({
    x: 0,
    y: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });

  const safeIndex = Math.max(0, Math.min(currentIndex, pages.length - 1));
  const currentPage = pages[safeIndex];
  const currentFile = currentPage ? files.find((f) => f.id === currentPage.fileId) : undefined;

  const handleZoomIn = useCallback(() => {
    setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 100) / 100));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 100) / 100));
  }, []);

  const handleFitScreen = useCallback(() => {
    setZoom(1.0);
  }, []);

  const handleActualSize = useCallback(() => {
    if (fitScale > 0) {
      // 100% native 1.5x reading size relative to PDF points
      const target = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, 1.5 / fitScale));
      setZoom(Math.round(target * 100) / 100);
    }
  }, [fitScale]);

  // Reset zoom to fit when opening or changing page
  useEffect(() => {
    if (isOpen) {
      setZoom(1.0);
    }
  }, [isOpen, safeIndex]);

  // Keyboard shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft') {
        if (safeIndex > 0) onChangeIndex(safeIndex - 1);
      } else if (e.key === 'ArrowRight') {
        if (safeIndex < pages.length - 1) onChangeIndex(safeIndex + 1);
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        handleFitScreen();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, safeIndex, pages.length, onChangeIndex, onClose, handleZoomIn, handleZoomOut, handleFitScreen]);

  // Render crisp PDF page to canvas whenever page, rotation, or zoom changes
  useEffect(() => {
    if (!isOpen || !currentPage || currentPage.isBlank || !currentFile) {
      setPageBaseSize(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    let renderTask: any = null;
    let pdfDoc: any = null;

    const renderPage = async () => {
      setIsLoading(true);
      try {
        pdfDoc = await pdfjs.getDocument({ data: currentFile.data.slice(0) }).promise;
        if (cancelled) return;

        const page = await pdfDoc.getPage(currentPage.pageIndex + 1);
        if (cancelled) return;

        const baseVp = page.getViewport({ scale: 1.0, rotation: currentPage.rotation || 0 });
        setPageBaseSize({ width: baseVp.width, height: baseVp.height });

        // Compute scale that fits cleanly inside the fullscreen viewport
        const container = viewportRef.current;
        const availW = (container?.clientWidth || window.innerWidth) - 48;
        const availH = (container?.clientHeight || window.innerHeight - 100) - 48;
        const computedFit = Math.min(availW / baseVp.width, availH / baseVp.height);
        setFitScale(computedFit);

        const cssScale = computedFit * zoom;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        // Cap render resolution safely while staying razor sharp at high zoom
        const maxDim = 4400;
        const desiredRenderScale = cssScale * dpr;
        const cappedRenderScale = Math.min(
          desiredRenderScale,
          maxDim / Math.max(baseVp.width, baseVp.height)
        );

        const renderVp = page.getViewport({
          scale: Math.max(0.5, cappedRenderScale),
          rotation: currentPage.rotation || 0,
        });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.round(renderVp.width);
        canvas.height = Math.round(renderVp.height);
        canvas.style.width = `${Math.round(baseVp.width * cssScale)}px`;
        canvas.style.height = `${Math.round(baseVp.height * cssScale)}px`;

        renderTask = (page.render as any)({ canvasContext: ctx, viewport: renderVp });
        await renderTask.promise;
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException') {
          console.error('Errore rendering pagina a tutto schermo:', err);
        }
      } finally {
        if (pdfDoc) {
          try {
            await pdfDoc.destroy();
          } catch {
            // ignore
          }
        }
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    const timer = window.setTimeout(renderPage, 30);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [isOpen, currentPage, currentFile, zoom]);

  // Ctrl+Wheel (or wheel when holding Ctrl/Meta) zoom support
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (e.deltaY < 0) {
        handleZoomIn();
      } else {
        handleZoomOut();
      }
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!viewportRef.current) return;
    setIsPanning(true);
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: viewportRef.current.scrollLeft,
      scrollTop: viewportRef.current.scrollTop,
    };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isPanning || !viewportRef.current) return;
    const dx = e.clientX - panStartRef.current.x;
    const dy = e.clientY - panStartRef.current.y;
    viewportRef.current.scrollLeft = panStartRef.current.scrollLeft - dx;
    viewportRef.current.scrollTop = panStartRef.current.scrollTop - dy;
  };

  const handleMouseUp = () => {
    setIsPanning(false);
  };

  if (!isOpen || !currentPage) return null;

  const displayPercent = Math.round(zoom * 100);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/95 flex flex-col animate-in fade-in duration-150">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-slate-900 border-b border-slate-800 text-slate-100 flex-shrink-0">
        {/* Left: Page Info */}
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-semibold text-white whitespace-nowrap">
            Pagina {safeIndex + 1} di {pages.length}
          </span>
          {currentFile && (
            <span className="text-xs text-slate-400 truncate max-w-[200px] sm:max-w-xs hidden sm:inline">
              {currentFile.name}
            </span>
          )}
        </div>

        {/* Center: Zoom & Page Navigation */}
        <div className="flex items-center gap-1.5">
          {/* Page Navigation */}
          <div className="flex items-center bg-slate-800 rounded-lg p-0.5 mr-2">
            <button
              onClick={() => onChangeIndex(Math.max(0, safeIndex - 1))}
              disabled={safeIndex === 0}
              className="p-1.5 rounded-md hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              title="Pagina precedente (←)"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => onChangeIndex(Math.min(pages.length - 1, safeIndex + 1))}
              disabled={safeIndex >= pages.length - 1}
              className="p-1.5 rounded-md hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              title="Pagina successiva (→)"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Zoom Controls */}
          <div className="flex items-center bg-slate-800 rounded-lg p-0.5 gap-0.5">
            <button
              onClick={handleZoomOut}
              disabled={zoom <= MIN_ZOOM}
              className="p-1.5 rounded-md hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              title="Riduci zoom (-)"
            >
              <ZoomOut className="w-4 h-4" />
            </button>

            <select
              value={
                [25, 50, 75, 100, 125, 150, 200, 300, 400, 500].includes(displayPercent)
                  ? displayPercent
                  : 'custom'
              }
              onChange={(e) => {
                const v = Number(e.target.value);
                if (!Number.isNaN(v)) setZoom(v / 100);
              }}
              className="bg-transparent text-xs font-mono text-center text-slate-100 px-1.5 py-1 focus:outline-none cursor-pointer"
              title="Livello di zoom"
            >
              {![25, 50, 75, 100, 125, 150, 200, 300, 400, 500].includes(displayPercent) && (
                <option value="custom" className="bg-slate-900">
                  {displayPercent}%
                </option>
              )}
              {[25, 50, 75, 100, 125, 150, 200, 300, 400, 500].map((pct) => (
                <option key={pct} value={pct} className="bg-slate-900">
                  {pct}%
                </option>
              ))}
            </select>

            <button
              onClick={handleZoomIn}
              disabled={zoom >= MAX_ZOOM}
              className="p-1.5 rounded-md hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
              title="Aumenta zoom (+)"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>

          <button
            onClick={handleFitScreen}
            className={cn(
              'px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-colors',
              zoom === 1.0
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            )}
            title="Adatta allo schermo (0)"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Adatta</span>
          </button>

          <button
            onClick={handleActualSize}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 hover:bg-slate-700 flex items-center gap-1 transition-colors"
            title="Zoom dettaglio"
          >
            <Scan className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Dettaglio</span>
          </button>

          {onRotate && !currentPage.isBlank && (
            <button
              onClick={() => onRotate(currentPage.id)}
              className="p-1.5 rounded-lg bg-slate-800 text-slate-200 hover:bg-slate-700 transition-colors"
              title="Ruota 90°"
            >
              <RotateCw className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Right: Close */}
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:bg-red-600 hover:text-white transition-colors"
          title="Chiudi tutto schermo (Esc)"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Main Scrollable / Pannable Fullscreen Canvas Area */}
      <div
        ref={viewportRef}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        className={cn(
          'flex-1 overflow-auto flex items-center justify-center p-6 relative select-none',
          zoom > 1.0 ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
        )}
      >
        {currentPage.isBlank ? (
          <div className="bg-white text-slate-400 rounded-lg shadow-2xl w-[500px] h-[700px] max-w-full max-h-full flex items-center justify-center text-lg font-medium">
            Pagina vuota
          </div>
        ) : (
          <div className="relative m-auto flex items-center justify-center">
            <canvas
              ref={canvasRef}
              className="bg-white shadow-2xl rounded-sm block"
            />
            {isLoading && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-950/30 rounded-sm">
                <div className="flex items-center gap-2 bg-slate-900/90 text-white px-3.5 py-2 rounded-full text-xs font-medium shadow-lg border border-slate-700">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                  Rendering ad alta nitidezza...
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Subtle Footer Hint */}
      <div className="px-4 py-1.5 bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400 flex items-center justify-between flex-shrink-0">
        <span>Trascina per spostarti quando lo zoom è attivo • Ctrl + Rotellina per zoomare</span>
        {pageBaseSize && (
          <span className="font-mono hidden sm:inline">
            {Math.round(pageBaseSize.width)} × {Math.round(pageBaseSize.height)} pt
          </span>
        )}
      </div>
    </div>
  );
}
