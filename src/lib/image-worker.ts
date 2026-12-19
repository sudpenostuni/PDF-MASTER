import {
  applyBindingShadowRemovalRaw,
  applyWhitenPaperRaw,
  applyGrayscaleOrBwRaw,
  applyAutoDeskewRaw,
  type ShadowRemovalOptions,
  type DeskewOptions,
} from './image-processors';
import { composeRegisterSpreadRaw } from './register-processors';
import type {
  RegisterProfile,
  RightAngle,
  SpreadOverrides,
} from './register-types';

export type WorkerJobTask =
  | { kind: 'shadow'; options: ShadowRemovalOptions }
  | { kind: 'whiten'; level: number; keepColor: boolean }
  | { kind: 'deskew'; options: DeskewOptions }
  | { kind: 'grayscale' }
  | { kind: 'bw' }
  | { kind: 'compress' };

export interface SinglePageWorkerRequest {
  type?: 'single';
  jobId: number;
  width: number;
  height: number;
  jpegQuality: number;
  buffer: ArrayBuffer;
  task: WorkerJobTask;
}

export interface SpreadHalfTransfer {
  buffer: ArrayBuffer;
  width: number;
  height: number;
  rotation: RightAngle;
}

export interface SpreadWorkerRequest {
  type: 'stitch_spread';
  jobId: number;
  left: SpreadHalfTransfer | null;
  right: SpreadHalfTransfer | null;
  profile: RegisterProfile;
  overrides?: SpreadOverrides;
  applyShadow: boolean;
  jpegQuality: number;
}

export type WorkerRequestMessage = SinglePageWorkerRequest | SpreadWorkerRequest;

export interface WorkerResponseMessage {
  jobId: number;
  encoded: boolean;
  buffer?: ArrayBuffer;
  outWidth?: number;
  outHeight?: number;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage: (msg: WorkerResponseMessage, transfer?: Transferable[]) => void;
};

async function encodeAndReply(
  jobId: number,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  jpegQuality: number
): Promise<void> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const offscreen = new OffscreenCanvas(width, height);
    const ctx = offscreen.getContext('2d');
    if (ctx) {
      // Ensure we hand a clean ArrayBuffer-backed ImageData
      const imgData = new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), width, height);
      ctx.putImageData(imgData, 0, 0);
      const blob = await offscreen.convertToBlob({
        type: 'image/jpeg',
        quality: jpegQuality,
      });
      const jpegBuffer = await blob.arrayBuffer();
      offscreen.width = 0;
      offscreen.height = 0;
      workerScope.postMessage(
        { jobId, encoded: true, buffer: jpegBuffer, outWidth: width, outHeight: height },
        [jpegBuffer]
      );
      return;
    }
  }

  // Fallback when OffscreenCanvas is unavailable in the browser
  const outBuf = rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength
    ? (rgba.buffer as ArrayBuffer)
    : rgba.slice().buffer;

  workerScope.postMessage(
    { jobId, encoded: false, buffer: outBuf, outWidth: width, outHeight: height },
    [outBuf]
  );
}

workerScope.onmessage = async (ev: MessageEvent<WorkerRequestMessage>) => {
  const msg = ev.data;

  try {
    if (msg.type === 'stitch_spread') {
      const result = composeRegisterSpreadRaw({
        left: msg.left
          ? {
              rgba: new Uint8ClampedArray(msg.left.buffer),
              width: msg.left.width,
              height: msg.left.height,
              rotation: msg.left.rotation,
            }
          : null,
        right: msg.right
          ? {
              rgba: new Uint8ClampedArray(msg.right.buffer),
              width: msg.right.width,
              height: msg.right.height,
              rotation: msg.right.rotation,
            }
          : null,
        profile: msg.profile,
        overrides: msg.overrides,
        applyShadow: msg.applyShadow,
      });

      await encodeAndReply(
        msg.jobId,
        result.rgba,
        result.width,
        result.height,
        msg.jpegQuality
      );
      return;
    }

    const { jobId, width, height, jpegQuality, buffer, task } = msg;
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

    await encodeAndReply(jobId, rgba, width, height, jpegQuality);
  } catch (err: any) {
    workerScope.postMessage({
      jobId: msg.jobId,
      encoded: false,
      error: err?.message || 'Errore nel Web Worker',
    });
  }
};
