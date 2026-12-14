import React, { forwardRef, memo, useEffect, useRef, useState } from 'react';
import { RotateCw, Trash2, GripVertical, Copy, FilePlus, FileInput, Check, Maximize2 } from 'lucide-react';
import { PageItem, PDFFile } from '@/lib/pdf-utils';
import { getCachedThumbnail, requestPageThumbnail } from '@/lib/thumbnail-cache';
import { cn } from '@/lib/utils';

interface PageThumbnailProps extends React.HTMLAttributes<HTMLDivElement> {
  page: PageItem;
  file?: PDFFile;
  isDragging?: boolean;
  isSelected?: boolean;
  onToggleSelection?: (id: string) => void;
  onRotate?: (id: string) => void;
  onRemove?: (id: string) => void;
  onDuplicate?: (id: string) => void;
  onInsertBlankPage?: (id: string) => void;
  onInsertFile?: (id: string) => void;
  onViewFullscreen?: (id: string) => void;
  isDoubleView?: boolean;
  dragHandleProps?: any;
}

const PageThumbnailInner = forwardRef<HTMLDivElement, PageThumbnailProps>(
  ({ page, file, isDragging, isSelected, onToggleSelection, onRotate, onRemove, onDuplicate, onInsertBlankPage, onInsertFile, onViewFullscreen, isDoubleView, dragHandleProps, className, style, ...props }, ref) => {
    // Deliberately lightweight low-res thumbnails (1x DPR, JPEG 0.62) to preserve CPU & RAM for batch work
    const targetWidth = isDoubleView ? 240 : 140;
    const fileId = file?.id;
    const pageIndex = page.pageIndex;

    const previewRef = useRef<HTMLDivElement | null>(null);
    const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
      fileId && !page.isBlank ? getCachedThumbnail(fileId, pageIndex, targetWidth) : null
    );
    const [isVisible, setIsVisible] = useState<boolean>(() => Boolean(thumbUrl));
    const [hasError, setHasError] = useState(false);

    // Sync immediately from cache if file/page/view mode changes
    useEffect(() => {
      if (!fileId || page.isBlank) {
        setThumbUrl(null);
        setHasError(false);
        return;
      }
      const cached = getCachedThumbnail(fileId, pageIndex, targetWidth);
      if (cached) {
        setThumbUrl(cached);
        setHasError(false);
        setIsVisible(true);
      } else {
        setThumbUrl(null);
        setHasError(false);
      }
    }, [fileId, pageIndex, targetWidth, page.isBlank]);

    // Lazy-load only thumbnails near the viewport
    useEffect(() => {
      if (page.isBlank || !fileId || thumbUrl) return;
      const el = previewRef.current;
      if (!el) return;

      if (typeof IntersectionObserver === 'undefined') {
        setIsVisible(true);
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setIsVisible(true);
            observer.disconnect();
          }
        },
        { rootMargin: '250px' }
      );

      observer.observe(el);
      return () => observer.disconnect();
    }, [page.isBlank, fileId, thumbUrl]);

    // Render low-res thumbnail via shared PDFDocumentProxy cache when visible
    useEffect(() => {
      if (page.isBlank || !file || !isVisible || thumbUrl) return;

      const controller = new AbortController();
      let active = true;

      requestPageThumbnail(file, pageIndex, targetWidth, controller.signal)
        .then((url) => {
          if (active) {
            setThumbUrl(url);
            setHasError(false);
          }
        })
        .catch((err) => {
          if (!active) return;
          if (err && (err as DOMException).name === 'AbortError') return;
          setHasError(true);
        });

      return () => {
        active = false;
        controller.abort();
      };
    }, [page.isBlank, file, pageIndex, targetWidth, isVisible, thumbUrl]);

    return (
      <div
        ref={ref}
        style={style}
        className={cn(
          "relative group bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden hover:shadow-md transition-shadow",
          isDragging && "opacity-50 ring-2 ring-indigo-500",
          isSelected && "ring-2 ring-indigo-500 border-indigo-500",
          className
        )}
        {...props}
      >
        {/* Drag Handle */}
        <div 
          {...dragHandleProps}
          className="absolute top-2 left-2 z-10 p-1.5 bg-black/50 text-white rounded-md cursor-grab active:cursor-grabbing opacity-0 group-hover:opacity-100 transition-opacity"
        >
          <GripVertical className="w-4 h-4" />
        </div>

        {/* Selection Checkbox */}
        {onToggleSelection && (
          <div 
            className={cn(
              "absolute top-2 right-2 z-20 cursor-pointer transition-opacity",
              isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100"
            )}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelection(page.id);
            }}
          >
            <div className={cn(
              "w-6 h-6 rounded-md border flex items-center justify-center transition-colors shadow-sm",
              isSelected 
                ? "bg-indigo-600 border-indigo-600 text-white" 
                : "bg-white border-slate-300 hover:border-indigo-400"
            )}>
              {isSelected && <Check className="w-4 h-4" />}
            </div>
          </div>
        )}

        {/* Top Actions (Duplicate, Insert) */}
        <div className="absolute top-10 right-2 z-10 flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {onInsertFile && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onInsertFile(page.id);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="p-1.5 bg-white text-indigo-600 rounded-md shadow-sm hover:bg-indigo-50 border border-slate-200"
              title="Inserisci file dopo"
            >
              <FileInput className="w-4 h-4" />
            </button>
          )}
          {onInsertBlankPage && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onInsertBlankPage(page.id);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="p-1.5 bg-white text-indigo-600 rounded-md shadow-sm hover:bg-indigo-50 border border-slate-200"
              title="Inserisci pagina vuota dopo"
            >
              <FilePlus className="w-4 h-4" />
            </button>
          )}
          {onDuplicate && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate(page.id);
              }}
              onPointerDown={(e) => e.stopPropagation()}
              className="p-1.5 bg-white text-slate-700 rounded-md shadow-sm hover:bg-slate-50 border border-slate-200"
              title="Duplica pagina"
            >
              <Copy className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Preview */}
        <div
          ref={previewRef}
          onDoubleClick={() => onViewFullscreen?.(page.id)}
          className={cn(
            "aspect-[1/1.414] bg-slate-100 flex items-center justify-center overflow-hidden relative",
            onViewFullscreen && "cursor-zoom-in"
          )}
          title={onViewFullscreen ? "Doppio clic per visualizzare a tutto schermo" : undefined}
        >
          {page.isBlank ? (
            <div className="text-slate-400 text-sm font-medium">Pagina vuota</div>
          ) : file ? (
            <div 
              className="w-full h-full flex items-center justify-center origin-center transition-transform p-1"
              style={{ transform: `rotate(${page.rotation}deg)` }}
            >
              {thumbUrl ? (
                <img
                  src={thumbUrl}
                  alt={`Pagina ${page.pageIndex + 1}`}
                  decoding="async"
                  draggable={false}
                  className="pdf-page-thumbnail max-w-full max-h-full object-contain shadow-sm bg-white select-none"
                />
              ) : hasError ? (
                <div className="text-slate-400 text-xs text-center px-2">Anteprima non disponibile</div>
              ) : (
                <div className="animate-pulse bg-slate-200 w-full h-full rounded" />
              )}
            </div>
          ) : (
            <div className="text-red-400 text-xs">File non trovato</div>
          )}
        </div>

        {/* Footer Info & Actions */}
        <div className="px-3 py-2 bg-white border-t border-slate-100 flex justify-between items-center text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
              {page.isBlank ? '-' : page.pageIndex + 1}
            </span>
          </div>
          
          <div className="flex items-center gap-1">
            {onViewFullscreen && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onViewFullscreen(page.id);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                className="p-1 hover:bg-indigo-50 rounded text-slate-600 hover:text-indigo-600 transition-colors"
                title="Visualizza a tutto schermo"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            )}
             {onRotate && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onRotate(page.id);
                }}
                className="p-1 hover:bg-slate-100 rounded text-slate-600 hover:text-slate-900 transition-colors"
                title="Ruota 90°"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
            )}
            {onRemove && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(page.id);
                }}
                className="p-1 hover:bg-red-50 rounded text-slate-400 hover:text-red-600 transition-colors"
                title="Rimuovi pagina"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
);

PageThumbnailInner.displayName = 'PageThumbnail';

export const PageThumbnail = memo(PageThumbnailInner);
