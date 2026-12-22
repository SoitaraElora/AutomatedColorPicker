import type { BlendMode } from 'ag-psd';
import type { CustomLayerSpec, PaintOperation } from '../paint/paintTypes.ts';
import type { GradientMapConfig, PsdLayerNode } from '../types.ts';
import {
  exportBakedPsdBufferCore,
  exportFullResPngRgbaCore,
  parsePsdBufferCore,
} from './psdCore.ts';

export interface ParsePsdRequest {
  readonly type: 'parse';
  readonly requestId: string;
  readonly fileName: string;
  /** Disk-backed File/Blob passed by reference (0 MB main-thread copy) */
  readonly file: Blob;
  readonly maxPreviewDimension: number;
}

export interface ExportPsdRequest {
  readonly type: 'export-psd';
  readonly requestId: string;
  readonly file: Blob;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides?: Record<string, BlendMode>;
  readonly opacityOverrides?: Record<string, number>;
  readonly clippingOverrides?: Record<string, boolean>;
  readonly customLayers?: readonly CustomLayerSpec[];
  readonly layerOrderOverride?: readonly string[] | null;
  readonly layerPaintOps?: Record<string, readonly PaintOperation[]>;
  readonly previewScale?: number;
  readonly keepOriginalBackup: boolean;
}

export interface ExportPngRequest {
  readonly type: 'export-png';
  readonly requestId: string;
  readonly file: Blob;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides?: Record<string, BlendMode>;
  readonly opacityOverrides?: Record<string, number>;
  readonly clippingOverrides?: Record<string, boolean>;
  readonly customLayers?: readonly CustomLayerSpec[];
  readonly layerOrderOverride?: readonly string[] | null;
  readonly layerPaintOps?: Record<string, readonly PaintOperation[]>;
  readonly previewScale?: number;
  readonly backgroundColor: string | null;
}

export type PsdWorkerRequest = ParsePsdRequest | ExportPsdRequest | ExportPngRequest;

export interface ParsePsdProgressResponse {
  readonly type: 'progress';
  readonly requestId: string;
  readonly completed: number;
  readonly total: number;
}

export interface ParsePsdResponse {
  readonly type: 'parse-ok';
  readonly requestId: string;
  readonly width: number;
  readonly height: number;
  readonly previewScale: number;
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly layers: PsdLayerNode[];
  readonly renderOrderIds: string[];
}

export interface ExportPsdResponse {
  readonly type: 'export-psd-ok';
  readonly requestId: string;
  readonly psdBytes: ArrayBuffer;
}

export interface ExportPngResponse {
  readonly type: 'export-png-ok';
  readonly requestId: string;
  readonly width: number;
  readonly height: number;
  readonly rgbaBuffer: ArrayBuffer;
}

export interface WorkerErrorResponse {
  readonly type: 'error';
  readonly requestId: string;
  readonly message: string;
}

export type PsdWorkerResponse =
  | ParsePsdProgressResponse
  | ParsePsdResponse
  | ExportPsdResponse
  | ExportPngResponse
  | WorkerErrorResponse;

async function readBlobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Response(blob).arrayBuffer();
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<PsdWorkerRequest>) => void) | null;
  postMessage: (message: PsdWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = async (event: MessageEvent<PsdWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'parse') {
      const buffer = await readBlobToArrayBuffer(req.file);
      const parsed = parsePsdBufferCore(buffer, req.maxPreviewDimension, (completed, total) => {
        workerScope.postMessage({
          type: 'progress',
          requestId: req.requestId,
          completed,
          total,
        });
      });
      workerScope.postMessage(
        {
          type: 'parse-ok',
          requestId: req.requestId,
          width: parsed.width,
          height: parsed.height,
          previewScale: parsed.previewScale,
          previewWidth: parsed.previewWidth,
          previewHeight: parsed.previewHeight,
          layers: parsed.layers,
          renderOrderIds: parsed.renderOrderIds,
        },
        parsed.transferables,
      );
    } else if (req.type === 'export-psd') {
      const rawBuffer = await readBlobToArrayBuffer(req.file);
      const psdBytes = exportBakedPsdBufferCore({
        rawBuffer,
        gradientMaps: req.gradientMaps,
        visibilityOverrides: req.visibilityOverrides,
        blendModeOverrides: req.blendModeOverrides,
        opacityOverrides: req.opacityOverrides,
        clippingOverrides: req.clippingOverrides,
        customLayers: req.customLayers,
        layerOrderOverride: req.layerOrderOverride,
        layerPaintOps: req.layerPaintOps,
        previewScale: req.previewScale,
        keepOriginalBackup: req.keepOriginalBackup,
      });
      workerScope.postMessage(
        {
          type: 'export-psd-ok',
          requestId: req.requestId,
          psdBytes,
        },
        [psdBytes],
      );
    } else if (req.type === 'export-png') {
      const rawBuffer = await readBlobToArrayBuffer(req.file);
      const png = exportFullResPngRgbaCore({
        rawBuffer,
        gradientMaps: req.gradientMaps,
        visibilityOverrides: req.visibilityOverrides,
        blendModeOverrides: req.blendModeOverrides,
        opacityOverrides: req.opacityOverrides,
        clippingOverrides: req.clippingOverrides,
        customLayers: req.customLayers,
        layerOrderOverride: req.layerOrderOverride,
        layerPaintOps: req.layerPaintOps,
        previewScale: req.previewScale,
        backgroundColor: req.backgroundColor,
      });
      workerScope.postMessage(
        {
          type: 'export-png-ok',
          requestId: req.requestId,
          width: png.width,
          height: png.height,
          rgbaBuffer: png.rgbaBuffer,
        },
        [png.rgbaBuffer],
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({
      type: 'error',
      requestId: req.requestId,
      message,
    });
  }
};
