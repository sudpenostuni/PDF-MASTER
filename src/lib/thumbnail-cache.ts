import { pdfjs } from 'react-pdf';

export interface ThumbnailFileSource {
  id: string;
  data: ArrayBuffer;
}

const MAX_CONCURRENT_THUMBS = 2;
const THUMB_JPEG_QUALITY = 0.62;

interface QueueTask {
  key: string;
  file: ThumbnailFileSource;
  pageIndex: number;
  targetWidth: number;
  epoch: number;
  signal?: AbortSignal;
  resolve: (url: string) => void;
  reject: (err: unknown) => void;
}

const docPromises = new Map<string, Promise<any>>();
const thumbCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string>>();
const pendingQueue: QueueTask[] = [];

let activeCount = 0;
let isPaused = false;
let cacheEpoch = 0;

function makeKey(fileId: string, pageIndex: number, targetWidth: number): string {
  return `${fileId}:${pageIndex}:${targetWidth}`;
}

function getSharedPdfDoc(file: ThumbnailFileSource): Promise<any> {
  const existing = docPromises.get(file.id);
  if (existing) return existing;

  const currentEpoch = cacheEpoch;
  // Pass a slice copy so pdf.js worker transfer never detaches file.data
  const promise = pdfjs
    .getDocument({
      data: file.data.slice(0),
      disableAutoFetch: true,
      disableStream: true,
    })
    .promise.then((doc) => {
      if (currentEpoch !== cacheEpoch) {
        try {
          doc.destroy();
        } catch {
          // ignore
        }
        throw new Error('Thumbnail cache cleared');
      }
      return doc;
    })
    .catch((err) => {
      if (docPromises.get(file.id) === promise) {
        docPromises.delete(file.id);
      }
      throw err;
    });

  docPromises.set(file.id, promise);
  return promise;
}

async function renderThumbnailBitmap(
  file: ThumbnailFileSource,
  pageIndex: number,
  targetWidth: number,
  epoch: number
): Promise<string> {
  const pdfDoc = await getSharedPdfDoc(file);
  if (epoch !== cacheEpoch) {
    throw new Error('Thumbnail cache cleared');
  }

  const page = await pdfDoc.getPage(pageIndex + 1);
  if (epoch !== cacheEpoch) {
    throw new Error('Thumbnail cache cleared');
  }

  const baseViewport = page.getViewport({ scale: 1.0 });
  // Intentionally render at 1x CSS pixel scale (no DPR multiplication) for ultra-low CPU & RAM cost
  const scale = Math.max(0.1, Math.min(1.5, targetWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });

  const w = Math.max(1, Math.round(viewport.width));
  const h = Math.max(1, Math.round(viewport.height));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Canvas context not available');
  }

  // alpha: false initializes canvas to black, so pre-fill white paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  try {
    await (page.render as any)({ canvasContext: ctx, viewport }).promise;
    if (epoch !== cacheEpoch) {
      throw new Error('Thumbnail cache cleared');
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', THUMB_JPEG_QUALITY)
    );
    if (!blob) {
      throw new Error('Impossibile generare anteprima miniatura');
    }

    const url = URL.createObjectURL(blob);
    if (epoch !== cacheEpoch) {
      URL.revokeObjectURL(url);
      throw new Error('Thumbnail cache cleared');
    }

    return url;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    try {
      page.cleanup();
    } catch {
      // ignore cleanup errors
    }
  }
}

function pumpQueue(): void {
  if (isPaused) return;

  while (activeCount < MAX_CONCURRENT_THUMBS && pendingQueue.length > 0) {
    const task = pendingQueue.shift()!;

    if (task.epoch !== cacheEpoch || task.signal?.aborted) {
      task.reject(new DOMException('Aborted', 'AbortError'));
      continue;
    }

    const cached = thumbCache.get(task.key);
    if (cached) {
      task.resolve(cached);
      continue;
    }

    activeCount++;
    renderThumbnailBitmap(task.file, task.pageIndex, task.targetWidth, task.epoch)
      .then((url) => {
        if (task.epoch === cacheEpoch) {
          thumbCache.set(task.key, url);
          task.resolve(url);
        } else {
          URL.revokeObjectURL(url);
          task.reject(new DOMException('Aborted', 'AbortError'));
        }
      })
      .catch((err) => {
        task.reject(err);
      })
      .finally(() => {
        activeCount--;
        // Yield briefly to avoid starving UI scroll events
        setTimeout(pumpQueue, 0);
      });
  }
}

export function getCachedThumbnail(
  fileId: string,
  pageIndex: number,
  targetWidth: number
): string | null {
  return thumbCache.get(makeKey(fileId, pageIndex, targetWidth)) ?? null;
}

export function requestPageThumbnail(
  file: ThumbnailFileSource,
  pageIndex: number,
  targetWidth: number,
  signal?: AbortSignal
): Promise<string> {
  const key = makeKey(file.id, pageIndex, targetWidth);
  const cached = thumbCache.get(key);
  if (cached) {
    return Promise.resolve(cached);
  }

  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }

  const existingInFlight = inFlightRequests.get(key);
  if (existingInFlight) {
    return existingInFlight;
  }

  const epoch = cacheEpoch;
  const promise = new Promise<string>((resolve, reject) => {
    const task: QueueTask = {
      key,
      file,
      pageIndex,
      targetWidth,
      epoch,
      signal,
      resolve,
      reject,
    };

    if (signal) {
      const onAbort = () => {
        const idx = pendingQueue.indexOf(task);
        if (idx !== -1) {
          pendingQueue.splice(idx, 1);
          reject(new DOMException('Aborted', 'AbortError'));
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingQueue.push(task);
    pumpQueue();
  }).finally(() => {
    if (inFlightRequests.get(key) === promise) {
      inFlightRequests.delete(key);
    }
  });

  inFlightRequests.set(key, promise);
  return promise;
}

/**
 * Pauses or resumes background thumbnail rendering so heavy multi-core batch
 * processing gets 100% of available CPU threads and memory bandwidth.
 */
export function setThumbnailRenderingPaused(paused: boolean): void {
  isPaused = paused;
  if (!paused) {
    pumpQueue();
  }
}

/**
 * Releases all cached thumbnail object URLs and destroys shared PDF.js document
 * handles to immediately reclaim RAM.
 */
export function clearThumbnailCache(): void {
  cacheEpoch++;

  while (pendingQueue.length > 0) {
    const task = pendingQueue.shift()!;
    task.reject(new DOMException('Cleared', 'AbortError'));
  }

  inFlightRequests.clear();

  for (const url of thumbCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
  thumbCache.clear();

  for (const docPromise of docPromises.values()) {
    docPromise
      .then((doc) => {
        try {
          return doc.destroy();
        } catch {
          return undefined;
        }
      })
      .catch(() => {
        // ignore
      });
  }
  docPromises.clear();
}
