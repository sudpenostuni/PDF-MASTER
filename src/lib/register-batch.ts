import { PDFDocument, PDFName, PDFDict, PDFStream, PDFNumber } from 'pdf-lib';
import { pdfjs } from 'react-pdf';
import { v4 as uuidv4 } from 'uuid';
import { setThumbnailRenderingPaused } from './thumbnail-cache';
import { ImageWorkerPool, getHardwareCores, getWorkerCountForMode } from './worker-pool';
import {
  rotateRgbaBuffer,
  cleanAndTrimHalf,
  extractHalfCoherenceFeatures,
  evaluateRegisterCoherence,
  type RgbaImage,
  type HalfCoherenceFeatures,
} from './register-processors';
import {
  resolveHalfRotation,
  type RegisterProfile,
  type RightAngle,
  type SourcePdfDocument,
  type SpreadPair,
  type SpreadHalfSlot,
  type CoherenceCheckReport,
} from './register-types';
import type { PageItem } from './pdf-utils';
import type { SpreadHalfTransfer } from './image-worker';

const MAX_HALF_CANVAS_DIM = 3600;
const DEFAULT_HIGH_QUALITY_SCALE = 300 / 72;

export async function loadSourcePdf(
  file: File,
  role: 'left' | 'right' | 'combined'
): Promise<SourcePdfDocument> {
  const data = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(data, { ignoreEncryption: true });
  return {
    id: uuidv4(),
    name: file.name,
    role,
    data,
    pageCount: pdfDoc.getPageCount(),
  };
}

/**
 * Generates the initial spread pairing list from loaded source PDF(s) according to
 * the active profile's acquisition mode (two separate PDFs, single alternating, or split halves).
 */
export function buildInitialSpreads(
  sources: {
    left: SourcePdfDocument | null;
    right: SourcePdfDocument | null;
    combined: SourcePdfDocument | null;
  },
  profile: RegisterProfile
): SpreadPair[] {
  const spreads: SpreadPair[] = [];

  if (profile.pairingMode === 'two_files') {
    const leftDoc = sources.left;
    const rightDoc = sources.right;
    const maxLen = Math.max(leftDoc?.pageCount ?? 0, rightDoc?.pageCount ?? 0);
    for (let i = 0; i < maxLen; i++) {
      const leftSlot: SpreadHalfSlot | null =
        leftDoc && i < leftDoc.pageCount
          ? { fileId: leftDoc.id, pageIndex: i }
          : null;
      const rightSlot: SpreadHalfSlot | null =
        rightDoc && i < rightDoc.pageCount
          ? { fileId: rightDoc.id, pageIndex: i }
          : null;
      spreads.push({
        id: uuidv4(),
        left: leftSlot,
        right: rightSlot,
        included: true,
      });
    }
    return spreads;
  }

  const combined = sources.combined;
  if (!combined || combined.pageCount === 0) return [];

  if (profile.pairingMode === 'single_alternating') {
    for (let i = 0; i < combined.pageCount; i += 2) {
      const first: SpreadHalfSlot = { fileId: combined.id, pageIndex: i };
      const second: SpreadHalfSlot | null =
        i + 1 < combined.pageCount
          ? { fileId: combined.id, pageIndex: i + 1 }
          : null;
      spreads.push({
        id: uuidv4(),
        left: profile.swapAlternatingStart ? second : first,
        right: profile.swapAlternatingStart ? first : second,
        included: true,
      });
    }
    return spreads;
  }

  // single_halves: first half is SX, second half is DX
  const splitAt = Math.ceil(combined.pageCount / 2);
  const rightCount = combined.pageCount - splitAt;
  const maxLen = Math.max(splitAt, rightCount);
  for (let i = 0; i < maxLen; i++) {
    spreads.push({
      id: uuidv4(),
      left: i < splitAt ? { fileId: combined.id, pageIndex: i } : null,
      right: i < rightCount ? { fileId: combined.id, pageIndex: splitAt + i } : null,
      included: true,
    });
  }
  return spreads;
}

function pageItemToSlot(p: PageItem): SpreadHalfSlot | null {
  if (p.isBlank || p.fileId === 'blank' || p.pageIndex < 0) return null;
  const normalizedRot = (((p.rotation % 360) + 360) % 360) as RightAngle;
  return {
    fileId: p.fileId,
    pageIndex: p.pageIndex,
    rotationOverride: normalizedRot !== 0 ? normalizedRot : undefined,
  };
}

/**
 * Converts the canonical shared PageItem[] (from Gestione PDF) into Register Mode SpreadPair[]
 * according to the active profile pairing mode, preserving blank pages, rotations, deletions,
 * and existing spread metadata (overrides/included/verifiedOk) where possible.
 */
export function pagesToRegisterSpreads(
  pages: PageItem[],
  profile: RegisterProfile,
  roles: {
    leftFileId: string | null;
    rightFileId: string | null;
    combinedFileId: string | null;
  },
  previousSpreads: SpreadPair[] = []
): SpreadPair[] {
  if (pages.length === 0) return [];

  const spreads: SpreadPair[] = [];

  if (profile.pairingMode === 'two_files') {
    const leftPages: PageItem[] = [];
    const rightPages: PageItem[] = [];

    for (const p of pages) {
      if (p.registerSide === 'left') {
        leftPages.push(p);
      } else if (p.registerSide === 'right') {
        rightPages.push(p);
      } else if (roles.rightFileId && p.fileId === roles.rightFileId && roles.rightFileId !== roles.leftFileId) {
        rightPages.push(p);
      } else if (roles.leftFileId && p.fileId === roles.leftFileId) {
        leftPages.push(p);
      } else {
        // Fallback for blank pages added in Gestione PDF without registerSide:
        // attach to whichever side currently follows the preceding page
        if (rightPages.length > 0 && leftPages.length > 0) {
          rightPages.push(p);
        } else {
          leftPages.push(p);
        }
      }
    }

    const maxLen = Math.max(leftPages.length, rightPages.length);
    for (let i = 0; i < maxLen; i++) {
      const prev = previousSpreads[i];
      spreads.push({
        id: prev?.id ?? uuidv4(),
        left: i < leftPages.length ? pageItemToSlot(leftPages[i]) : null,
        right: i < rightPages.length ? pageItemToSlot(rightPages[i]) : null,
        included: prev?.included ?? true,
        verifiedOk: prev?.verifiedOk,
        overrides: prev?.overrides,
      });
    }
    return spreads;
  }

  if (profile.pairingMode === 'single_alternating') {
    for (let i = 0; i < pages.length; i += 2) {
      const idx = i / 2;
      const prev = previousSpreads[idx];
      const first = pageItemToSlot(pages[i]);
      const second = i + 1 < pages.length ? pageItemToSlot(pages[i + 1]) : null;
      spreads.push({
        id: prev?.id ?? uuidv4(),
        left: profile.swapAlternatingStart ? second : first,
        right: profile.swapAlternatingStart ? first : second,
        included: prev?.included ?? true,
        verifiedOk: prev?.verifiedOk,
        overrides: prev?.overrides,
      });
    }
    return spreads;
  }

  // single_halves
  const splitAt = Math.ceil(pages.length / 2);
  const leftPages = pages.slice(0, splitAt);
  const rightPages = pages.slice(splitAt);
  const maxLen = Math.max(leftPages.length, rightPages.length);
  for (let i = 0; i < maxLen; i++) {
    const prev = previousSpreads[i];
    spreads.push({
      id: prev?.id ?? uuidv4(),
      left: i < leftPages.length ? pageItemToSlot(leftPages[i]) : null,
      right: i < rightPages.length ? pageItemToSlot(rightPages[i]) : null,
      included: prev?.included ?? true,
      verifiedOk: prev?.verifiedOk,
      overrides: prev?.overrides,
    });
  }
  return spreads;
}

function slotToPageItem(
  slot: SpreadHalfSlot | null,
  registerSide?: 'left' | 'right'
): PageItem {
  if (!slot) {
    return {
      id: uuidv4(),
      fileId: 'blank',
      pageIndex: -1,
      rotation: 0,
      isBlank: true,
      registerSide,
    };
  }
  return {
    id: uuidv4(),
    fileId: slot.fileId,
    pageIndex: slot.pageIndex,
    rotation: slot.rotationOverride ?? 0,
    registerSide,
  };
}

/**
 * Projects Register Mode SpreadPair[] back into the canonical shared PageItem[]
 * so switching back to Gestione PDF reflects every blank plate, shift, swap, deletion, and rotation.
 */
export function registerSpreadsToPages(
  spreads: SpreadPair[],
  profile: RegisterProfile
): PageItem[] {
  if (spreads.length === 0) return [];

  if (profile.pairingMode === 'single_alternating') {
    const flat: Array<SpreadHalfSlot | null> = [];
    for (const sp of spreads) {
      if (profile.swapAlternatingStart) {
        flat.push(sp.right, sp.left);
      } else {
        flat.push(sp.left, sp.right);
      }
    }
    // Trim only a single trailing synthetic null if the last spread was unpaired (e.g. odd page count)
    // while keeping explicit internal blanks and explicit trailing blanks if both halves were null
    while (flat.length > 0 && flat[flat.length - 1] === null) {
      // Keep the trailing null ONLY if it's paired with a null before it? No: if user inserted a blank at the end,
      // check if the spread had no real partner; otherwise an odd PDF (89p) has flat[89] = null which shouldn't become a fake 90th page!
      flat.pop();
    }
    return flat.map((slot) => slotToPageItem(slot));
  }

  // two_files or single_halves: left stream followed by right stream
  const leftSlots = spreads.map((s) => s.left);
  const rightSlots = spreads.map((s) => s.right);
  // Trim trailing synthetic nulls that exist only because the other stream is longer
  while (leftSlots.length > 0 && leftSlots[leftSlots.length - 1] === null) {
    leftSlots.pop();
  }
  while (rightSlots.length > 0 && rightSlots[rightSlots.length - 1] === null) {
    rightSlots.pop();
  }

  const sideTag = profile.pairingMode === 'two_files';
  return [
    ...leftSlots.map((slot) => slotToPageItem(slot, sideTag ? 'left' : undefined)),
    ...rightSlots.map((slot) => slotToPageItem(slot, sideTag ? 'right' : undefined)),
  ];
}

// Lightweight preview PDF document cache for Register Mode Steps 2, 3 & Seam Inspection
const previewDocCache = new Map<string, Promise<any>>();
const previewRawCache = new Map<string, RgbaImage>();
const MAX_PREVIEW_RAW_ENTRIES = 16;

function getPreviewPdfDoc(doc: SourcePdfDocument): Promise<any> {
  const existing = previewDocCache.get(doc.id);
  if (existing) return existing;

  const p = pdfjs
    .getDocument({
      data: doc.data.slice(0),
      disableAutoFetch: true,
      disableStream: true,
    })
    .promise.catch((err) => {
      if (previewDocCache.get(doc.id) === p) {
        previewDocCache.delete(doc.id);
      }
      throw err;
    });

  previewDocCache.set(doc.id, p);
  return p;
}

export function clearRegisterPreviewCache(): void {
  previewRawCache.clear();
  for (const docPromise of previewDocCache.values()) {
    docPromise
      .then((d) => {
        try {
          return d.destroy();
        } catch {
          return undefined;
        }
      })
      .catch(() => {
        // ignore
      });
  }
  previewDocCache.clear();
}

/**
 * Renders a single half-page to an RGBA buffer sized cleanly to `maxDim` (longest side)
 * for snappy interactive calibration in Steps 2, 3, and the Seam Inspection modal.
 */
export async function renderRegisterPreviewHalf(
  doc: SourcePdfDocument,
  pageIndex: number,
  maxDim = 1050
): Promise<RgbaImage> {
  const cacheKey = `${doc.id}:${pageIndex}:${maxDim}`;
  const cached = previewRawCache.get(cacheKey);
  if (cached) return cached;

  const pdfDoc = await getPreviewPdfDoc(doc);
  const page = await pdfDoc.getPage(pageIndex + 1);
  const baseVp = page.getViewport({ scale: 1.0 });
  const longest = Math.max(1, baseVp.width, baseVp.height);
  const scale = Math.max(0.2, Math.min(2.6, maxDim / longest));
  const viewport = page.getViewport({ scale });
  const w = Math.max(1, Math.round(viewport.width));
  const h = Math.max(1, Math.round(viewport.height));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error('Contesto canvas non disponibile');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  try {
    await (page.render as any)({ canvasContext: ctx, viewport }).promise;
    const imgData = ctx.getImageData(0, 0, w, h);
    const result: RgbaImage = {
      data: imgData.data,
      width: w,
      height: h,
    };
    if (previewRawCache.size >= MAX_PREVIEW_RAW_ENTRIES) {
      const oldestKey = previewRawCache.keys().next().value;
      if (oldestKey) previewRawCache.delete(oldestKey);
    }
    previewRawCache.set(cacheKey, result);
    return result;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    try {
      page.cleanup();
    } catch {
      // ignore
    }
  }
}

/**
 * Runs deterministic multi-signal coherence verification across all spreads in the register:
 * renders compact ~260px bitmaps, applies each half's rotation + black-border trim,
 * extracts ink-band, seam-line, header, and perceptual fingerprints, then diagnoses
 * blank/written mismatches, row discontinuities, duplicate scans, and ±1 shifts.
 */
export async function runRegisterCoherenceBatch(
  sourceMap: Map<string, SourcePdfDocument>,
  spreads: SpreadPair[],
  profile: RegisterProfile,
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<CoherenceCheckReport[]> {
  if (spreads.length === 0) return [];

  setThumbnailRenderingPaused(true);

  const docsByFileId = new Map<string, any>();
  const workers: any[] = [];

  try {
    for (const [fileId, src] of sourceMap.entries()) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const worker = new (pdfjs as any).PDFWorker();
      workers.push(worker);
      const doc = await pdfjs.getDocument({
        data: src.data.slice(0),
        worker,
        disableAutoFetch: true,
        disableStream: true,
      }).promise;
      docsByFileId.set(fileId, doc);
    }

    const renderCompactHalf = async (
      slot: SpreadHalfSlot,
      side: 'left' | 'right',
      spreadId: string
    ): Promise<HalfCoherenceFeatures | null> => {
      const doc = docsByFileId.get(slot.fileId);
      if (!doc) return null;
      const page = await doc.getPage(slot.pageIndex + 1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const longest = Math.max(1, baseVp.width, baseVp.height);
      const scale = Math.max(0.15, Math.min(1.0, 280 / longest));
      const viewport = page.getViewport({ scale });
      const w = Math.max(16, Math.round(viewport.width));
      const h = Math.max(16, Math.round(viewport.height));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        return null;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      try {
        await (page.render as any)({ canvasContext: ctx, viewport }).promise;
        const imgData = ctx.getImageData(0, 0, w, h);
        const rot = resolveHalfRotation(slot, side, profile);
        const rotated = rotateRgbaBuffer(imgData.data, w, h, rot);
        const trimmed = cleanAndTrimHalf(rotated, side, profile).image;
        return extractHalfCoherenceFeatures(spreadId, slot.pageIndex, trimmed, side);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    };

    const collected: Array<{
      id: string;
      verifiedOk?: boolean;
      left: HalfCoherenceFeatures | null;
      right: HalfCoherenceFeatures | null;
    }> = [];

    for (let i = 0; i < spreads.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const sp = spreads[i];
      const [leftFeat, rightFeat] = await Promise.all([
        sp.left ? renderCompactHalf(sp.left, 'left', sp.id) : Promise.resolve(null),
        sp.right ? renderCompactHalf(sp.right, 'right', sp.id) : Promise.resolve(null),
      ]);
      collected.push({
        id: sp.id,
        verifiedOk: sp.verifiedOk,
        left: leftFeat,
        right: rightFeat,
      });
      onProgress?.(i + 1, spreads.length);

      // Yield briefly every 4 spreads so Cancel button & progress bar stay responsive
      if ((i + 1) % 4 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    return evaluateRegisterCoherence(collected);
  } finally {
    for (const doc of docsByFileId.values()) {
      try {
        await doc.destroy();
      } catch {
        // ignore
      }
    }
    for (const w of workers) {
      try {
        w.destroy();
      } catch {
        // ignore
      }
    }
    setThumbnailRenderingPaused(false);
  }
}

function getNativeHalfScale(
  pdfLibDoc: PDFDocument | undefined,
  pageIndex: number,
  vpW: number,
  vpH: number
): number {
  let targetScale = DEFAULT_HIGH_QUALITY_SCALE;
  if (pdfLibDoc) {
    try {
      const page = pdfLibDoc.getPage(pageIndex);
      const resources = page.node.Resources();
      const xObjects = resources?.lookup(PDFName.of('XObject'));
      if (xObjects instanceof PDFDict) {
        let maxLong = 0;
        let maxShort = 0;
        for (const [, ref] of xObjects.entries()) {
          const obj = pdfLibDoc.context.lookup(ref);
          if (obj instanceof PDFStream) {
            const subtype = obj.dict.lookup(PDFName.of('Subtype'));
            if (subtype === PDFName.of('Image')) {
              const wObj = obj.dict.lookup(PDFName.of('Width'));
              const hObj = obj.dict.lookup(PDFName.of('Height'));
              if (wObj instanceof PDFNumber && hObj instanceof PDFNumber) {
                const iw = wObj.asNumber();
                const ih = hObj.asNumber();
                if (iw * ih > maxLong * maxShort) {
                  maxLong = Math.max(iw, ih);
                  maxShort = Math.min(iw, ih);
                }
              }
            }
          }
        }
        if (maxLong > 0 && maxShort > 0) {
          const detected = Math.max(
            maxLong / Math.max(vpW, vpH),
            maxShort / Math.min(vpW, vpH)
          );
          if (detected >= 1.2) {
            targetScale = detected;
          }
        }
      }
    } catch {
      // fallback
    }
  }
  const maxAllowed = MAX_HALF_CANVAS_DIM / Math.max(1, vpW, vpH);
  return Math.max(1.0, Math.min(targetScale, maxAllowed));
}

export interface RegisterExportOptions {
  /** 1-based inclusive start index among included spreads */
  rangeStart?: number;
  /** 1-based inclusive end index among included spreads */
  rangeEnd?: number;
  signal?: AbortSignal;
}

export interface RegisterExportProgress {
  completed: number;
  total: number;
  phase: 'preparing' | 'processing' | 'saving';
  activeWorkers: number;
}

/**
 * Full multi-core batch export of reconstructed register spreads into a single archival PDF.
 * Runs parallel PDF.js decoding pipelines + full-CPU Web Worker pool for zero-copy stitching,
 * border removal, row alignment, binding shadow cleanup, and JPEG encoding.
 */
export async function exportRegisterSpreadsPdf(
  sourceMap: Map<string, SourcePdfDocument>,
  spreads: SpreadPair[],
  profile: RegisterProfile,
  options: RegisterExportOptions = {},
  onProgress?: (progress: RegisterExportProgress) => void
): Promise<Uint8Array> {
  const includedSpreads = spreads.filter((s) => s.included && (s.left || s.right));
  if (includedSpreads.length === 0) {
    throw new Error('Nessun prospetto incluso da esportare.');
  }

  const startIdx = Math.max(0, (options.rangeStart ?? 1) - 1);
  const endIdx = Math.min(
    includedSpreads.length,
    options.rangeEnd ?? includedSpreads.length
  );
  const targetSpreads = includedSpreads.slice(startIdx, endIdx);
  if (targetSpreads.length === 0) {
    throw new Error('Intervallo di esportazione non valido.');
  }

  setThumbnailRenderingPaused(true);

  const workerCount = getWorkerCountForMode(profile.cpuPower);
  const cores = getHardwareCores();
  const decodeSlotsCount = Math.max(
    1,
    Math.min(
      targetSpreads.length,
      profile.cpuPower === 'balanced' ? 2 : Math.min(4, Math.max(2, Math.ceil(cores / 3)))
    )
  );

  onProgress?.({
    completed: 0,
    total: targetSpreads.length,
    phase: 'preparing',
    activeWorkers: workerCount,
  });

  const pool = new ImageWorkerPool(profile.cpuPower, targetSpreads.length);
  const pdfLibDocs = new Map<string, PDFDocument>();
  const decodeSlots: Array<{
    docs: Map<string, any>;
    workers: any[];
  }> = [];

  try {
    if (profile.qualityMode === 'original') {
      for (const [fileId, src] of sourceMap.entries()) {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const libDoc = await PDFDocument.load(src.data, { ignoreEncryption: true });
        pdfLibDocs.set(fileId, libDoc);
      }
    }

    for (let s = 0; s < decodeSlotsCount; s++) {
      if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const slotDocs = new Map<string, any>();
      const slotWorkers: any[] = [];
      for (const [fileId, src] of sourceMap.entries()) {
        const w = new (pdfjs as any).PDFWorker();
        slotWorkers.push(w);
        const doc = await pdfjs.getDocument({
          data: src.data.slice(0),
          worker: w,
          disableAutoFetch: true,
          disableStream: true,
        }).promise;
        slotDocs.set(fileId, doc);
      }
      decodeSlots.push({ docs: slotDocs, workers: slotWorkers });
    }

    const jpegQuality =
      profile.qualityMode === 'original'
        ? 0.93
        : profile.qualityMode === 'compact'
          ? 0.85
          : 0.78;

    const renderHalfForExport = async (
      slotDocs: Map<string, any>,
      half: SpreadHalfSlot,
      side: 'left' | 'right'
    ): Promise<SpreadHalfTransfer> => {
      const pdfDoc = slotDocs.get(half.fileId);
      if (!pdfDoc) {
        throw new Error('Documento PDF sorgente non trovato');
      }
      const page = await pdfDoc.getPage(half.pageIndex + 1);
      const baseVp = page.getViewport({ scale: 1.0 });
      let renderScale: number;
      if (profile.qualityMode === 'original') {
        renderScale = getNativeHalfScale(
          pdfLibDocs.get(half.fileId),
          half.pageIndex,
          baseVp.width,
          baseVp.height
        );
      } else if (profile.qualityMode === 'compact') {
        renderScale = Math.min(1.65, MAX_HALF_CANVAS_DIM / Math.max(1, baseVp.width, baseVp.height));
      } else {
        renderScale = Math.min(1.15, MAX_HALF_CANVAS_DIM / Math.max(1, baseVp.width, baseVp.height));
      }

      const viewport = page.getViewport({ scale: renderScale });
      const w = Math.max(1, Math.round(viewport.width));
      const h = Math.max(1, Math.round(viewport.height));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      if (!ctx) {
        canvas.width = 0;
        canvas.height = 0;
        throw new Error('Impossibile creare contesto canvas');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      try {
        await (page.render as any)({ canvasContext: ctx, viewport }).promise;
        const imgData = ctx.getImageData(0, 0, w, h);
        return {
          buffer: imgData.data.buffer as ArrayBuffer,
          width: w,
          height: h,
          rotation: resolveHalfRotation(half, side, profile),
        };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }
    };

    const results: Array<{ jpegBytes: ArrayBuffer; width: number; height: number } | null> =
      new Array(targetSpreads.length).fill(null);

    let nextIndex = 0;
    let completed = 0;
    const maxInFlight = Math.max(2, Math.min(workerCount * 2, 16));
    let inFlight = 0;

    const runSlot = async (slotIdx: number): Promise<void> => {
      const slot = decodeSlots[slotIdx];
      while (true) {
        if (options.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (inFlight >= maxInFlight) {
          await new Promise((r) => setTimeout(r, 15));
          continue;
        }
        const idx = nextIndex++;
        if (idx >= targetSpreads.length) return;

        const spread = targetSpreads[idx];
        const [leftTransfer, rightTransfer] = await Promise.all([
          spread.left ? renderHalfForExport(slot.docs, spread.left, 'left') : Promise.resolve(null),
          spread.right ? renderHalfForExport(slot.docs, spread.right, 'right') : Promise.resolve(null),
        ]);

        if (options.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        inFlight++;
        const jobPromise = pool
          .submitSpread({
            left: leftTransfer,
            right: rightTransfer,
            profile,
            overrides: spread.overrides,
            applyShadow: profile.enableShadowRemoval,
            jpegQuality,
          })
          .then((encoded) => {
            results[idx] = encoded;
            completed++;
            onProgress?.({
              completed,
              total: targetSpreads.length,
              phase: 'processing',
              activeWorkers: pool.workerCount,
            });
          })
          .finally(() => {
            inFlight--;
          });

        // Await when near memory cap so we never accumulate too many uncompressed buffers
        if (inFlight >= maxInFlight) {
          await jobPromise;
        } else {
          // Track promise completion at the end via activePromises
          activePromises.push(jobPromise);
        }
      }
    };

    const activePromises: Promise<void>[] = [];
    await Promise.all(decodeSlots.map((_, idx) => runSlot(idx)));
    await Promise.all(activePromises);

    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    onProgress?.({
      completed: targetSpreads.length,
      total: targetSpreads.length,
      phase: 'saving',
      activeWorkers: pool.workerCount,
    });

    const outPdf = await PDFDocument.create();

    // Calculate uniform PDF page height (in PDF points, ~A3 landscape height = 841.89 pt)
    const targetUniformHeightPt = 841.89;
    const medianAspect = (() => {
      const aspects = results
        .filter((r): r is { jpegBytes: ArrayBuffer; width: number; height: number } => r !== null)
        .map((r) => r.width / Math.max(1, r.height))
        .sort((a, b) => a - b);
      return aspects.length > 0 ? aspects[Math.floor(aspects.length / 2)] : 1.414;
    })();
    const uniformWidthPt = targetUniformHeightPt * medianAspect;

    for (const item of results) {
      if (!item) continue;
      const embedded = await outPdf.embedJpg(item.jpegBytes);
      if (profile.uniformPageSize) {
        const page = outPdf.addPage([uniformWidthPt, targetUniformHeightPt]);
        const scale = Math.min(
          uniformWidthPt / item.width,
          targetUniformHeightPt / item.height
        );
        const drawW = item.width * scale;
        const drawH = item.height * scale;
        page.drawImage(embedded, {
          x: (uniformWidthPt - drawW) / 2,
          y: (targetUniformHeightPt - drawH) / 2,
          width: drawW,
          height: drawH,
        });
      } else {
        // Preserve native aspect ratio at ~150-300 DPI equivalent (72 pt/in normalized to ~A3 scale)
        const scalePt = targetUniformHeightPt / Math.max(1, item.height);
        const pageW = item.width * scalePt;
        const pageH = targetUniformHeightPt;
        const page = outPdf.addPage([pageW, pageH]);
        page.drawImage(embedded, {
          x: 0,
          y: 0,
          width: pageW,
          height: pageH,
        });
      }
    }

    return await outPdf.save();
  } finally {
    pool.terminate();
    for (const slot of decodeSlots) {
      for (const doc of slot.docs.values()) {
        try {
          await doc.destroy();
        } catch {
          // ignore
        }
      }
      for (const w of slot.workers) {
        try {
          w.destroy();
        } catch {
          // ignore
        }
      }
    }
    setThumbnailRenderingPaused(false);
  }
}
