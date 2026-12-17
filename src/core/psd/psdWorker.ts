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
  readonly buffer: ArrayBuffer;
  readonly maxPreviewDimension: number;
}

export interface ExportPsdRequest {
  readonly type: 'export-psd';
  readonly requestId: string;
  readonly rawBuffer: ArrayBuffer;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly keepOriginalBackup: boolean;
}

export interface ExportPngRequest {
  readonly type: 'export-png';
  readonly requestId: string;
  readonly rawBuffer: ArrayBuffer;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly backgroundColor: string | null;
}

export type PsdWorkerRequest = ParsePsdRequest | ExportPsdRequest | ExportPngRequest;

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
  | ParsePsdResponse
  | ExportPsdResponse
  | ExportPngResponse
  | WorkerErrorResponse;

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<PsdWorkerRequest>) => void) | null;
  postMessage: (message: PsdWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (event: MessageEvent<PsdWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'parse') {
      const parsed = parsePsdBufferCore(req.buffer, req.maxPreviewDimension);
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
      const psdBytes = exportBakedPsdBufferCore(req);
      workerScope.postMessage(
        {
          type: 'export-psd-ok',
          requestId: req.requestId,
          psdBytes,
        },
        [psdBytes],
      );
    } else if (req.type === 'export-png') {
      const png = exportFullResPngRgbaCore(req);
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
