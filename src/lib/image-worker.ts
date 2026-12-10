import {
  applyBindingShadowRemovalRaw,
  applyWhitenPaperRaw,
  applyGrayscaleOrBwRaw,
  applyAutoDeskewRaw,
  type ShadowRemovalOptions,
  type DeskewOptions,
} from './image-processors';

export type WorkerJobTask =
  | { kind: 'shadow'; options: ShadowRemovalOptions }
  | { kind: 'whiten'; level: number; keepColor: boolean }
  | { kind: 'deskew'; options: DeskewOptions }
  | { kind: 'grayscale' }
  | { kind: 'bw' }
  | { kind: 'compress' };

export interface WorkerRequestMessage {
  jobId: number;
  width: number;
  height: number;
  jpegQuality: number;
  buffer: ArrayBuffer;
  task: WorkerJobTask;
}

export interface WorkerResponseMessage {
  jobId: number;
  encoded: boolean;
  buffer?: ArrayBuffer;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage: (msg: WorkerResponseMessage, transfer?: Transferable[]) => void;
};

workerScope.onmessage = async (ev: MessageEvent<WorkerRequestMessage>) => {
  const { jobId, width, height, jpegQuality, buffer, task } = ev.data;

  try {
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
    // 'compress' leaves pixels untouched and encodes directly to JPEG off-thread

    if (typeof OffscreenCanvas !== 'undefined') {
      const offscreen = new OffscreenCanvas(width, height);
      const ctx = offscreen.getContext('2d');
      if (ctx) {
        const imgData = new ImageData(rgba, width, height);
        ctx.putImageData(imgData, 0, 0);
        const blob = await offscreen.convertToBlob({
          type: 'image/jpeg',
          quality: jpegQuality,
        });
        const jpegBuffer = await blob.arrayBuffer();
        offscreen.width = 0;
        offscreen.height = 0;
        workerScope.postMessage(
          { jobId, encoded: true, buffer: jpegBuffer },
          [jpegBuffer]
        );
        return;
      }
    }

    // Fallback when OffscreenCanvas is unavailable in the browser
    workerScope.postMessage(
      { jobId, encoded: false, buffer: rgba.buffer },
      [rgba.buffer]
    );
  } catch (err: any) {
    workerScope.postMessage({
      jobId,
      encoded: false,
      error: err?.message || 'Errore nel Web Worker',
    });
  }
};
