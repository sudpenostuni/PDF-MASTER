import {
  applyBindingShadowRemovalRaw,
  applyWhitenPaperRaw,
  applyGrayscaleOrBwRaw,
  applyAutoDeskewRaw,
  type CpuPowerMode,
} from './image-processors';
import { composeRegisterSpreadRaw } from './register-processors';
import type {
  RegisterProfile,
  SpreadOverrides,
} from './register-types';
import type {
  WorkerJobTask,
  WorkerRequestMessage,
  WorkerResponseMessage,
  SpreadHalfTransfer,
  SpreadWorkerRequest,
} from './image-worker';

export function getHardwareCores(): number {
  if (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) {
    return Math.max(1, navigator.hardwareConcurrency);
  }
  return 4;
}

export function getDeviceMemoryGB(): number | null {
  if (typeof navigator !== 'undefined' && 'deviceMemory' in navigator) {
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    if (typeof mem === 'number' && mem > 0) return mem;
  }
  return null;
}

export function getWorkerCountForMode(mode: CpuPowerMode = 'max'): number {
  const cores = getHardwareCores();
  if (mode === 'balanced') {
    return Math.max(1, Math.floor(cores / 2));
  }
  if (mode === 'fast') {
    // All logical cores minus 1 reserved for browser UI responsiveness
    return Math.max(2, Math.min(31, cores > 2 ? cores - 1 : cores));
  }
  // 'max': harness ALL available logical CPU cores on the PC (capped safely at 32)
  return Math.max(2, Math.min(32, cores));
}

export interface SpreadEncodeResult {
  jpegBytes: ArrayBuffer;
  width: number;
  height: number;
}

interface PendingJob {
  resolve: (result: { buffer: ArrayBuffer; width: number; height: number }) => void;
  reject: (err: Error) => void;
  width: number;
  height: number;
  jpegQuality: number;
}

async function encodeRgbaOnMainThread(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  jpegQuality: number
): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context not available');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer), width, height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', jpegQuality)
  );
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new Error('Impossibile codificare la pagina');
  return await blob.arrayBuffer();
}

/**
 * Multi-core Web Worker pool with bounded concurrency and zero-copy ArrayBuffer transfers.
 * Supports both single-page image filters and full two-half register spread stitching.
 * Automatically falls back to optimized main-thread processing if Workers cannot be spawned.
 */
export class ImageWorkerPool {
  public readonly workerCount: number;
  private workers: Worker[] = [];
  private idleWorkers: Worker[] = [];
  private pendingJobs = new Map<number, PendingJob>();
  private queuedTasks: Array<{
    req: WorkerRequestMessage;
    transfers: Transferable[];
    job: PendingJob;
  }> = [];
  private nextJobId = 1;
  private useFallback = false;

  constructor(mode: CpuPowerMode = 'max', maxJobs = 999) {
    const targetCount = Math.max(1, Math.min(getWorkerCountForMode(mode), maxJobs));
    this.workerCount = targetCount;

    if (typeof Worker === 'undefined') {
      this.useFallback = true;
      return;
    }

    try {
      for (let i = 0; i < targetCount; i++) {
        const w = new Worker(new URL('./image-worker.ts', import.meta.url), {
          type: 'module',
        });
        w.onmessage = (ev: MessageEvent<WorkerResponseMessage>) => {
          this.handleWorkerMessage(w, ev.data);
        };
        w.onerror = (err) => {
          console.error('Worker error:', err);
          this.failAll(new Error("Errore durante l'elaborazione parallela"));
        };
        this.workers.push(w);
        this.idleWorkers.push(w);
      }
    } catch {
      this.terminate();
      this.useFallback = true;
    }
  }

  private handleWorkerMessage(worker: Worker, msg: WorkerResponseMessage) {
    const job = this.pendingJobs.get(msg.jobId);
    this.pendingJobs.delete(msg.jobId);

    // Immediately dispatch next queued task to this worker before awaiting fallback encoding
    const nextItem = this.queuedTasks.shift();
    if (nextItem) {
      this.dispatch(worker, nextItem.req, nextItem.transfers, nextItem.job);
    } else {
      this.idleWorkers.push(worker);
    }

    if (!job) return;

    if (msg.error || !msg.buffer) {
      job.reject(new Error(msg.error || 'Elaborazione pagina fallita'));
      return;
    }

    const finalW = msg.outWidth ?? job.width;
    const finalH = msg.outHeight ?? job.height;

    if (msg.encoded) {
      job.resolve({ buffer: msg.buffer, width: finalW, height: finalH });
    } else {
      encodeRgbaOnMainThread(msg.buffer, finalW, finalH, job.jpegQuality)
        .then((jpegBytes) => job.resolve({ buffer: jpegBytes, width: finalW, height: finalH }))
        .catch(job.reject);
    }
  }

  private dispatch(
    worker: Worker,
    req: WorkerRequestMessage,
    transfers: Transferable[],
    job: PendingJob
  ) {
    this.pendingJobs.set(req.jobId, job);
    worker.postMessage(req, transfers);
  }

  private failAll(err: Error) {
    for (const job of this.pendingJobs.values()) {
      job.reject(err);
    }
    this.pendingJobs.clear();
    for (const item of this.queuedTasks) {
      item.job.reject(err);
    }
    this.queuedTasks.length = 0;
  }

  /**
   * Submits an RGBA buffer (transferred zero-copy) and resolves with encoded JPEG bytes.
   */
  public submit(
    rgbaBuffer: ArrayBuffer,
    width: number,
    height: number,
    jpegQuality: number,
    task: WorkerJobTask
  ): Promise<ArrayBuffer> {
    if (this.useFallback) {
      return this.runOnMainThread(rgbaBuffer, width, height, jpegQuality, task);
    }

    return new Promise<ArrayBuffer>((resolve, reject) => {
      const jobId = this.nextJobId++;
      const req: WorkerRequestMessage = {
        type: 'single',
        jobId,
        width,
        height,
        jpegQuality,
        buffer: rgbaBuffer,
        task,
      };
      const job: PendingJob = {
        resolve: ({ buffer }) => resolve(buffer),
        reject,
        width,
        height,
        jpegQuality,
      };
      const transfers: Transferable[] = [rgbaBuffer];

      const idle = this.idleWorkers.pop();
      if (idle) {
        this.dispatch(idle, req, transfers, job);
      } else {
        this.queuedTasks.push({ req, transfers, job });
      }
    });
  }

  /**
   * Submits Left and/or Right register halves (transferred zero-copy) for full stitching,
   * border cleanup, row alignment, optional shadow removal, and JPEG encoding off-thread.
   */
  public submitSpread(params: {
    left: SpreadHalfTransfer | null;
    right: SpreadHalfTransfer | null;
    profile: RegisterProfile;
    overrides?: SpreadOverrides;
    applyShadow: boolean;
    jpegQuality: number;
  }): Promise<SpreadEncodeResult> {
    if (this.useFallback) {
      return this.runSpreadOnMainThread(params);
    }

    return new Promise<SpreadEncodeResult>((resolve, reject) => {
      const jobId = this.nextJobId++;
      const req: SpreadWorkerRequest = {
        type: 'stitch_spread',
        jobId,
        left: params.left,
        right: params.right,
        profile: params.profile,
        overrides: params.overrides,
        applyShadow: params.applyShadow,
        jpegQuality: params.jpegQuality,
      };
      const transfers: Transferable[] = [];
      if (params.left) transfers.push(params.left.buffer);
      if (params.right) transfers.push(params.right.buffer);

      const fallbackW = (params.left?.width ?? 0) + (params.right?.width ?? 0);
      const fallbackH = Math.max(params.left?.height ?? 0, params.right?.height ?? 0);

      const job: PendingJob = {
        resolve: ({ buffer, width, height }) => resolve({ jpegBytes: buffer, width, height }),
        reject,
        width: fallbackW,
        height: fallbackH,
        jpegQuality: params.jpegQuality,
      };

      const idle = this.idleWorkers.pop();
      if (idle) {
        this.dispatch(idle, req, transfers, job);
      } else {
        this.queuedTasks.push({ req, transfers, job });
      }
    });
  }

  private async runOnMainThread(
    buffer: ArrayBuffer,
    width: number,
    height: number,
    jpegQuality: number,
    task: WorkerJobTask
  ): Promise<ArrayBuffer> {
    const rgba = new Uint8ClampedArray(buffer);
    if (task.kind === 'shadow') {
      applyBindingShadowRemovalRaw(rgba, width, height, task.options);
    } else if (task.kind === 'whiten') {
      applyWhitenPaperRaw(rgba, task.level, task.keepColor);
    } else if (task.kind === 'deskew') {
      applyAutoDeskewRaw(rgba, width, height, task.options);
    } else if (task.kind === 'grayscale' || task.kind === 'bw') {
      applyGrayscaleOrBwRaw(rgba, task.kind);
    }
    return encodeRgbaOnMainThread(rgba.buffer, width, height, jpegQuality);
  }

  private async runSpreadOnMainThread(params: {
    left: SpreadHalfTransfer | null;
    right: SpreadHalfTransfer | null;
    profile: RegisterProfile;
    overrides?: SpreadOverrides;
    applyShadow: boolean;
    jpegQuality: number;
  }): Promise<SpreadEncodeResult> {
    const result = composeRegisterSpreadRaw({
      left: params.left
        ? {
            rgba: new Uint8ClampedArray(params.left.buffer),
            width: params.left.width,
            height: params.left.height,
            rotation: params.left.rotation,
          }
        : null,
      right: params.right
        ? {
            rgba: new Uint8ClampedArray(params.right.buffer),
            width: params.right.width,
            height: params.right.height,
            rotation: params.right.rotation,
          }
        : null,
      profile: params.profile,
      overrides: params.overrides,
      applyShadow: params.applyShadow,
    });
    const outBuf =
      result.rgba.byteOffset === 0 && result.rgba.byteLength === result.rgba.buffer.byteLength
        ? (result.rgba.buffer as ArrayBuffer)
        : result.rgba.slice().buffer;
    const jpegBytes = await encodeRgbaOnMainThread(
      outBuf,
      result.width,
      result.height,
      params.jpegQuality
    );
    return { jpegBytes, width: result.width, height: result.height };
  }

  public terminate() {
    for (const w of this.workers) {
      try {
        w.terminate();
      } catch {
        // ignore
      }
    }
    this.workers = [];
    this.idleWorkers = [];
    this.queuedTasks = [];
    this.pendingJobs.clear();
  }
}
