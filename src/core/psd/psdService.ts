import { Effect } from 'effect';
import { PsdExportError, PsdParseError } from '../errors.ts';
import type { GradientMapConfig, PsdDocumentModel } from '../types.ts';
import {
  exportBakedPsdBufferCore,
  exportFullResPngRgbaCore,
  parsePsdBufferCore,
} from './psdCore.ts';
import type { PsdWorkerRequest, PsdWorkerResponse } from './psdWorker.ts';
import PsdWorkerConstructor from './psdWorker.ts?worker';

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let reqCounter = 0;

interface PendingRequest {
  readonly resolve: (res: PsdWorkerResponse) => void;
  readonly reject: (err: Error) => void;
}

const pending = new Map<string, PendingRequest>();

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') {
    return null;
  }
  if (!sharedWorker) {
    try {
      sharedWorker = new PsdWorkerConstructor();
      sharedWorker.onmessage = (event: MessageEvent<PsdWorkerResponse>) => {
        const msg = event.data;
        const entry = pending.get(msg.requestId);
        if (!entry) return;
        pending.delete(msg.requestId);
        if (msg.type === 'error') {
          entry.reject(new Error(msg.message));
        } else {
          entry.resolve(msg);
        }
      };
      sharedWorker.onerror = (event: ErrorEvent) => {
        workerDisabled = true;
        const detail = [event.message, event.filename, event.lineno].filter(Boolean).join(':');
        const err = new Error(detail || 'PSD Worker unavailable');
        for (const entry of pending.values()) {
          entry.reject(err);
        }
        pending.clear();
        sharedWorker?.terminate();
        sharedWorker = null;
      };
    } catch {
      workerDisabled = true;
      return null;
    }
  }
  return sharedWorker;
}

function postWorkerRequest(
  request: PsdWorkerRequest,
  transferables: Transferable[] = [],
): Promise<PsdWorkerResponse> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    if (!worker) {
      reject(new Error('WORKER_UNAVAILABLE'));
      return;
    }
    pending.set(request.requestId, { resolve, reject });
    worker.postMessage(request, transferables);
  });
}

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function nextReqId(prefix: string): string {
  reqCounter += 1;
  return `${prefix}_${Date.now()}_${reqCounter}`;
}

/**
 * Picks an iPad-safe preview dimension so large 4K/6K PSDs never exhaust iOS Safari WebGL/Canvas RAM.
 */
export function getSafePreviewMaxDimension(): number {
  if (typeof navigator === 'undefined') return 1400;
  const ua = navigator.userAgent || '';
  const isTouchApple =
    /iPad|iPhone|iPod/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua));
  return isTouchApple ? 1152 : 1600;
}

/**
 * Effect-TS service operation: parses a PSD ArrayBuffer inside the Vite Web Worker
 * (with automatic transparent async fallback if Worker execution is blocked).
 */
export function parsePsdEffect(
  fileName: string,
  buffer: ArrayBuffer,
  maxPreviewDimension = getSafePreviewMaxDimension(),
): Effect.Effect<PsdDocumentModel, PsdParseError> {
  return Effect.tryPromise({
    try: async () => {
      const rawBuffer = buffer.slice(0);

      if (!workerDisabled) {
        try {
          const workerCopy = buffer.slice(0);
          const res = await postWorkerRequest(
            {
              type: 'parse',
              requestId: nextReqId('parse'),
              fileName,
              buffer: workerCopy,
              maxPreviewDimension,
            },
            [workerCopy],
          );
          if (res.type === 'parse-ok') {
            return {
              fileName,
              width: res.width,
              height: res.height,
              previewScale: res.previewScale,
              previewWidth: res.previewWidth,
              previewHeight: res.previewHeight,
              layers: res.layers,
              renderOrderIds: res.renderOrderIds,
              rawBuffer,
            };
          }
        } catch {
          // Fall through seamlessly to main-thread async execution if worker failed to boot
          if (!workerDisabled) throw new Error('PSD Worker failed while parsing');
        }
      }

      await yieldMacrotask();
      const parsed = parsePsdBufferCore(rawBuffer.slice(0), maxPreviewDimension);
      return {
        fileName,
        width: parsed.width,
        height: parsed.height,
        previewScale: parsed.previewScale,
        previewWidth: parsed.previewWidth,
        previewHeight: parsed.previewHeight,
        layers: parsed.layers,
        renderOrderIds: parsed.renderOrderIds,
        rawBuffer,
      };
    },
    catch: (cause) =>
      new PsdParseError({
        message:
          cause instanceof Error
            ? `PSD 解析失败：${cause.message}`
            : 'PSD 解析失败，请检查文件是否为标准 RGB PSD 格式',
        cause,
      }),
  });
}

/**
 * Effect-TS service operation: bakes all active Gradient Maps at 100% original resolution into a Procreate-compatible PSD.
 */
export function exportBakedPsdEffect(params: {
  readonly doc: PsdDocumentModel;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly keepOriginalBackup: boolean;
}): Effect.Effect<Blob, PsdExportError> {
  return Effect.tryPromise({
    try: async () => {
      if (!workerDisabled) {
        try {
          const workerBuffer = params.doc.rawBuffer.slice(0);
          const res = await postWorkerRequest(
            {
              type: 'export-psd',
              requestId: nextReqId('exp_psd'),
              rawBuffer: workerBuffer,
              gradientMaps: params.gradientMaps,
              visibilityOverrides: params.visibilityOverrides,
              keepOriginalBackup: params.keepOriginalBackup,
            },
            [workerBuffer],
          );
          if (res.type === 'export-psd-ok') {
            return new Blob([res.psdBytes], { type: 'image/vnd.adobe.photoshop' });
          }
        } catch {
          if (!workerDisabled) throw new Error('PSD Worker failed while exporting PSD');
        }
      }

      await yieldMacrotask();
      const psdBytes = exportBakedPsdBufferCore({
        rawBuffer: params.doc.rawBuffer.slice(0),
        gradientMaps: params.gradientMaps,
        visibilityOverrides: params.visibilityOverrides,
        keepOriginalBackup: params.keepOriginalBackup,
      });
      return new Blob([psdBytes], { type: 'image/vnd.adobe.photoshop' });
    },
    catch: (cause) =>
      new PsdExportError({
        message: cause instanceof Error ? `PSD 导出失败：${cause.message}` : 'PSD 导出失败',
        cause,
      }),
  });
}

/**
 * Effect-TS service operation: composites all visible layers with active Gradient Maps at 100% original PSD resolution into a PNG Blob.
 */
export function exportFullResPngEffect(params: {
  readonly doc: PsdDocumentModel;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly backgroundColor: string | null;
}): Effect.Effect<Blob, PsdExportError> {
  return Effect.tryPromise({
    try: async () => {
      let width = params.doc.width;
      let height = params.doc.height;
      let rgbaBuffer: ArrayBuffer | null = null;

      if (!workerDisabled) {
        try {
          const workerBuffer = params.doc.rawBuffer.slice(0);
          const res = await postWorkerRequest(
            {
              type: 'export-png',
              requestId: nextReqId('exp_png'),
              rawBuffer: workerBuffer,
              gradientMaps: params.gradientMaps,
              visibilityOverrides: params.visibilityOverrides,
              backgroundColor: params.backgroundColor,
            },
            [workerBuffer],
          );
          if (res.type === 'export-png-ok') {
            width = res.width;
            height = res.height;
            rgbaBuffer = res.rgbaBuffer;
          }
        } catch {
          if (!workerDisabled) throw new Error('PSD Worker failed while exporting PNG');
        }
      }

      if (!rgbaBuffer) {
        await yieldMacrotask();
        const res = exportFullResPngRgbaCore({
          rawBuffer: params.doc.rawBuffer.slice(0),
          gradientMaps: params.gradientMaps,
          visibilityOverrides: params.visibilityOverrides,
          backgroundColor: params.backgroundColor,
        });
        width = res.width;
        height = res.height;
        rgbaBuffer = res.rgbaBuffer;
      }

      const rgba = new Uint8ClampedArray(rgbaBuffer);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('无法创建 2D Canvas 上下文');
      }
      const imgData = new ImageData(rgba, width, height);
      ctx.putImageData(imgData, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png'),
      );
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) {
        throw new Error('PNG 编码失败');
      }
      return blob;
    },
    catch: (cause) =>
      new PsdExportError({
        message: cause instanceof Error ? `PNG 导出失败：${cause.message}` : 'PNG 导出失败',
        cause,
      }),
  });
}
