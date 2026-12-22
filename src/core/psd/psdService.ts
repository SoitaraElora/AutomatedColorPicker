import { Effect } from 'effect';
import { PsdExportError, PsdParseError } from '../errors.ts';
import type { GradientMapConfig, PsdDocumentModel } from '../types.ts';
import {
  exportBakedPsdBufferCore,
  exportFullResPngRgbaCore,
  parsePsdBufferCore,
  type PsdProgressCallback,
} from './psdCore.ts';
import type { PsdWorkerRequest, PsdWorkerResponse } from './psdWorker.ts';
import PsdWorkerConstructor from './psdWorker.ts?worker';

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let reqCounter = 0;

interface PendingRequest {
  readonly resolve: (res: PsdWorkerResponse) => void;
  readonly reject: (err: Error) => void;
  readonly onProgress?: PsdProgressCallback;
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
        if (msg.type === 'progress') {
          entry.onProgress?.(msg.completed, msg.total);
          return;
        }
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
  onProgress?: PsdProgressCallback,
): Promise<PsdWorkerResponse> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    if (!worker) {
      reject(new Error('WORKER_UNAVAILABLE'));
      return;
    }
    pending.set(request.requestId, { resolve, reject, onProgress });
    worker.postMessage(request);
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
 * Picks an iPad-safe preview dimension scaled adaptively by file size so 200MB+ PSDs
 * stay well inside iOS Safari's per-tab RAM & WebGL texture budget.
 */
export function getSafePreviewMaxDimension(fileSizeBytes = 0): number {
  if (typeof navigator === 'undefined') return 1400;
  const ua = navigator.userAgent || '';
  const isTouchApple =
    /iPad|iPhone|iPod/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua));
  const sizeMb = fileSizeBytes / (1024 * 1024);

  if (isTouchApple) {
    if (sizeMb >= 120) return 896;
    if (sizeMb >= 50) return 1024;
    return 1152;
  }
  if (sizeMb >= 150) return 1280;
  return 1600;
}

/**
 * Effect-TS service operation: parses a PSD File/Blob inside the Web Worker using streaming
 * `useRawData` layer-by-layer decoding (0 MB main-thread copy, ~10x lower peak RAM on iPad!).
 */
export function parsePsdEffect(
  fileName: string,
  file: Blob,
  options?: {
    readonly maxPreviewDimension?: number;
    readonly onProgress?: PsdProgressCallback;
  },
): Effect.Effect<PsdDocumentModel, PsdParseError> {
  const maxPreviewDimension =
    options?.maxPreviewDimension ?? getSafePreviewMaxDimension(file.size);

  return Effect.tryPromise({
    try: async () => {
      if (!workerDisabled) {
        try {
          const res = await postWorkerRequest(
            {
              type: 'parse',
              requestId: nextReqId('parse'),
              fileName,
              file,
              maxPreviewDimension,
            },
            options?.onProgress,
          );
          if (res.type === 'parse-ok') {
            return {
              fileName,
              fileSizeBytes: file.size,
              width: res.width,
              height: res.height,
              previewScale: res.previewScale,
              previewWidth: res.previewWidth,
              previewHeight: res.previewHeight,
              layers: res.layers,
              renderOrderIds: res.renderOrderIds,
              sourceFile: file,
            };
          }
        } catch (workerErr) {
          // Only fall back to main thread if the Worker itself couldn't boot;
          // propagate genuine PSD format errors directly so users see the exact reason.
          if (!workerDisabled) {
            throw workerErr;
          }
        }
      }

      await yieldMacrotask();
      const buffer = await file.arrayBuffer();
      const parsed = parsePsdBufferCore(buffer, maxPreviewDimension, options?.onProgress);
      return {
        fileName,
        fileSizeBytes: file.size,
        width: parsed.width,
        height: parsed.height,
        previewScale: parsed.previewScale,
        previewWidth: parsed.previewWidth,
        previewHeight: parsed.previewHeight,
        layers: parsed.layers,
        renderOrderIds: parsed.renderOrderIds,
        sourceFile: file,
      };
    },
    catch: (cause) => {
      const detail = cause instanceof Error ? cause.message : String(cause);
      const sizeMb = (file.size / (1024 * 1024)).toFixed(0);
      return new PsdParseError({
        message: `PSD 解析失败（${sizeMb} MB）：${detail}`,
        cause,
      });
    },
  });
}

/**
 * Effect-TS service operation: bakes active Gradient Maps at 100% original resolution into a
 * Procreate-compatible PSD using zero-recode pass-through for untouched layers.
 */
export function exportBakedPsdEffect(params: {
  readonly doc: PsdDocumentModel;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides?: Record<string, import('ag-psd').BlendMode>;
  readonly opacityOverrides?: Record<string, number>;
  readonly clippingOverrides?: Record<string, boolean>;
  readonly customLayers?: readonly import('../paint/paintTypes.ts').CustomLayerSpec[];
  readonly layerOrderOverride?: readonly string[] | null;
  readonly layerPaintOps?: Record<string, readonly import('../paint/paintTypes.ts').PaintOperation[]>;
  readonly keepOriginalBackup: boolean;
}): Effect.Effect<Blob, PsdExportError> {
  return Effect.tryPromise({
    try: async () => {
      if (!workerDisabled) {
        try {
          const res = await postWorkerRequest({
            type: 'export-psd',
            requestId: nextReqId('exp_psd'),
            file: params.doc.sourceFile,
            gradientMaps: params.gradientMaps,
            visibilityOverrides: params.visibilityOverrides,
            blendModeOverrides: params.blendModeOverrides,
            opacityOverrides: params.opacityOverrides,
            clippingOverrides: params.clippingOverrides,
            customLayers: params.customLayers,
            layerOrderOverride: params.layerOrderOverride,
            layerPaintOps: params.layerPaintOps,
            previewScale: params.doc.previewScale,
            keepOriginalBackup: params.keepOriginalBackup,
          });
          if (res.type === 'export-psd-ok') {
            return new Blob([res.psdBytes], { type: 'image/vnd.adobe.photoshop' });
          }
        } catch (workerErr) {
          if (!workerDisabled) throw workerErr;
        }
      }

      await yieldMacrotask();
      const rawBuffer = await params.doc.sourceFile.arrayBuffer();
      const psdBytes = exportBakedPsdBufferCore({
        rawBuffer,
        gradientMaps: params.gradientMaps,
        visibilityOverrides: params.visibilityOverrides,
        blendModeOverrides: params.blendModeOverrides,
        opacityOverrides: params.opacityOverrides,
        clippingOverrides: params.clippingOverrides,
        customLayers: params.customLayers,
        layerOrderOverride: params.layerOrderOverride,
        layerPaintOps: params.layerPaintOps,
        previewScale: params.doc.previewScale,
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
 * Effect-TS service operation: stream-composites all visible layers at 100% original PSD resolution
 * into a PNG Blob (1 decoded layer in RAM at a time).
 */
export function exportFullResPngEffect(params: {
  readonly doc: PsdDocumentModel;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides?: Record<string, import('ag-psd').BlendMode>;
  readonly opacityOverrides?: Record<string, number>;
  readonly clippingOverrides?: Record<string, boolean>;
  readonly customLayers?: readonly import('../paint/paintTypes.ts').CustomLayerSpec[];
  readonly layerOrderOverride?: readonly string[] | null;
  readonly layerPaintOps?: Record<string, readonly import('../paint/paintTypes.ts').PaintOperation[]>;
  readonly backgroundColor: string | null;
}): Effect.Effect<Blob, PsdExportError> {
  return Effect.tryPromise({
    try: async () => {
      let width = params.doc.width;
      let height = params.doc.height;
      let rgbaBuffer: ArrayBuffer | null = null;

      if (!workerDisabled) {
        try {
          const res = await postWorkerRequest({
            type: 'export-png',
            requestId: nextReqId('exp_png'),
            file: params.doc.sourceFile,
            gradientMaps: params.gradientMaps,
            visibilityOverrides: params.visibilityOverrides,
            blendModeOverrides: params.blendModeOverrides,
            opacityOverrides: params.opacityOverrides,
            clippingOverrides: params.clippingOverrides,
            customLayers: params.customLayers,
            layerOrderOverride: params.layerOrderOverride,
            layerPaintOps: params.layerPaintOps,
            previewScale: params.doc.previewScale,
            backgroundColor: params.backgroundColor,
          });
          if (res.type === 'export-png-ok') {
            width = res.width;
            height = res.height;
            rgbaBuffer = res.rgbaBuffer;
          }
        } catch (workerErr) {
          if (!workerDisabled) throw workerErr;
        }
      }

      if (!rgbaBuffer) {
        await yieldMacrotask();
        const rawBuffer = await params.doc.sourceFile.arrayBuffer();
        const res = exportFullResPngRgbaCore({
          rawBuffer,
          gradientMaps: params.gradientMaps,
          visibilityOverrides: params.visibilityOverrides,
          blendModeOverrides: params.blendModeOverrides,
          opacityOverrides: params.opacityOverrides,
          clippingOverrides: params.clippingOverrides,
          customLayers: params.customLayers,
          layerOrderOverride: params.layerOrderOverride,
          layerPaintOps: params.layerPaintOps,
          previewScale: params.doc.previewScale,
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
