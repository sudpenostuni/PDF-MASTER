import {
  applyBindingShadowRemovalRaw,
  applyWhitenPaperRaw,
  applyGrayscaleOrBwRaw,
  applyAutoDeskewRaw,
  type CpuPowerMode,
} from './image-processors';
import type {
  WorkerJobTask,
  WorkerRequestMessage,
  WorkerResponseMessage,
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

interface PendingJob {
  resolve: (jpegBytes: ArrayBuffer) => void;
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
 * Automatically falls back to optimized main-thread processing if Workers cannot be spawned.
 */
export class ImageWorkerPool {
  public readonly workerCount: number;
  private workers: Worker[] = [];
  private idleWorkers: Worker[] = [];
  private pendingJobs = new Map<number, PendingJob>();
  private queuedTasks: Array<{
    req: WorkerRequestMessage;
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
          this.failAll(new Error('Errore durante l\'elaborazione parallela'));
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
      this.dispatch(worker, nextItem.req, nextItem.job);
    } else {
      this.idleWorkers.push(worker);
    }

    if (!job) return;

    if (msg.error || !msg.buffer) {
      job.reject(new Error(msg.error || 'Elaborazione pagina fallita'));
      return;
    }

    if (msg.encoded) {
      job.resolve(msg.buffer);
    } else {
      encodeRgbaOnMainThread(msg.buffer, job.width, job.height, job.jpegQuality)
        .then(job.resolve)
        .catch(job.reject);
    }
  }

  private dispatch(worker: Worker, req: WorkerRequestMessage, job: PendingJob) {
    this.pendingJobs.set(req.jobId, job);
    worker.postMessage(req, [req.buffer]);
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
        jobId,
        width,
        height,
        jpegQuality,
        buffer: rgbaBuffer,
        task,
      };
      const job: PendingJob = { resolve, reject, width, height, jpegQuality };

      const idle = this.idleWorkers.pop();
      if (idle) {
        this.dispatch(idle, req, job);
      } else {
        this.queuedTasks.push({ req, job });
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
