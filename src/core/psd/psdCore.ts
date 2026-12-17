import {
  getLayerImageData,
  getLayerMaskImageData,
  initializeCanvas,
  readPsd,
  writePsdUint8Array,
  type BlendMode,
  type Layer,
  type PixelData,
  type Psd,
} from 'ag-psd';
import { applyGradientMapToPixels } from '../color/gradient.ts';
import { clampByte, rgbToHex } from '../color/oklab.ts';
import type { GradientMapConfig, PsdLayerNode } from '../types.ts';
import { StreamingCpuCompositor } from '../../renderer/compositorCpu.ts';

let canvasInitialized = false;

export function ensureAgPsdCanvasInitialized(): void {
  if (canvasInitialized) return;
  canvasInitialized = true;
  initializeCanvas(
    (width, height) => {
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return canvas;
      }
      if (typeof OffscreenCanvas !== 'undefined') {
        return new OffscreenCanvas(width, height) as unknown as HTMLCanvasElement;
      }
      throw new Error('No Canvas implementation available');
    },
    (width, height) => {
      if (typeof ImageData !== 'undefined') {
        return new ImageData(width, height);
      }
      return {
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
        colorSpace: 'srgb',
      } as ImageData;
    },
  );
}

function normalizePixelDataToUint8(pixelData: PixelData): Uint8ClampedArray {
  const { data } = pixelData;
  if (data instanceof Uint8ClampedArray) {
    return data;
  }
  if (data instanceof Uint8Array) {
    return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
  }
  const out = new Uint8ClampedArray(data.length);
  if (data instanceof Uint16Array) {
    for (let i = 0; i < data.length; i++) {
      out[i] = data[i] >> 8;
    }
  } else {
    for (let i = 0; i < data.length; i++) {
      out[i] = clampByte(data[i] * 255);
    }
  }
  return out;
}

/**
 * Applies a layer's non-disabled raster mask onto its RGBA pixel buffer in-place (if present).
 */
function applyLayerMaskIfPresent(
  layer: Layer,
  rgba: Uint8ClampedArray,
  lw: number,
  lh: number,
): void {
  const mask = layer.mask;
  if (!mask || mask.disabled) return;
  let maskPixelData: PixelData | undefined;
  try {
    maskPixelData = getLayerMaskImageData(layer);
  } catch {
    return;
  }
  if (!maskPixelData || maskPixelData.width <= 0 || maskPixelData.height <= 0) return;

  const maskRgba = normalizePixelDataToUint8(maskPixelData);
  const mw = maskPixelData.width;
  const mh = maskPixelData.height;
  const mLeft = mask.left ?? 0;
  const mTop = mask.top ?? 0;
  const lLeft = layer.left ?? 0;
  const lTop = layer.top ?? 0;
  const defaultAlpha = mask.defaultColor ?? 255;

  for (let y = 0; y < lh; y++) {
    const docY = lTop + y;
    const my = docY - mTop;
    const yInMask = my >= 0 && my < mh;
    for (let x = 0; x < lw; x++) {
      const idx = (y * lw + x) * 4 + 3;
      const a = rgba[idx];
      if (a === 0) continue;
      const docX = lLeft + x;
      const mx = docX - mLeft;
      const maskVal =
        yInMask && mx >= 0 && mx < mw ? maskRgba[(my * mw + mx) * 4] : defaultAlpha;
      if (maskVal < 255) {
        rgba[idx] = (a * maskVal + 127) >> 8;
      }
    }
  }
}

interface TrimmedPreviewResult {
  readonly pixels: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly dominantHex?: string;
  readonly luminanceStats?: {
    readonly p5: number;
    readonly p50: number;
    readonly p95: number;
  };
}

/**
 * Memory-efficient streaming downsampler + tight transparent bounding-box trimmer!
 * Procreate exports every layer (even a tiny eye highlight) at full canvas size (e.g. 4000×6000).
 * Scanning the opaque bounds BEFORE allocating the preview buffer shrinks a 60-layer Procreate PSD's
 * preview RAM & WebGL GPU VRAM from ~900 MB down to ~25 MB on iPad Safari!
 */
export function downsampleAndTrimRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  previewScale: number,
): TrimmedPreviewResult | null {
  // Fast Pass 1: find exact tight non-transparent bounding box in source coordinates
  let minSx = srcW;
  let minSy = srcH;
  let maxSx = -1;
  let maxSy = -1;

  for (let y = 0; y < srcH; y++) {
    const rowBase = y * srcW * 4;
    let rowHasOpaque = false;
    for (let x = 0; x < srcW; x++) {
      if (src[rowBase + x * 4 + 3] > 2) {
        if (x < minSx) minSx = x;
        if (x > maxSx) maxSx = x;
        rowHasOpaque = true;
      }
    }
    if (rowHasOpaque) {
      if (y < minSy) minSy = y;
      if (y > maxSy) maxSy = y;
    }
  }

  // Layer is 100% transparent/blank -> allocate 0 bytes!
  if (maxSx < minSx || maxSy < minSy) {
    return null;
  }

  const trimSrcW = maxSx - minSx + 1;
  const trimSrcH = maxSy - minSy + 1;
  const offsetX = Math.floor(minSx * previewScale);
  const offsetY = Math.floor(minSy * previewScale);
  const dstW = Math.max(1, Math.ceil(trimSrcW * previewScale));
  const dstH = Math.max(1, Math.ceil(trimSrcH * previewScale));

  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = trimSrcW / dstW;
  const scaleY = trimSrcH / dstH;

  let domR = 0;
  let domG = 0;
  let domB = 0;
  let domCount = 0;
  const lumHist = new Uint32Array(256);

  // Pass 2: area-averaging downsample directly from the tight trimmed sub-rectangle
  // For large reduction ratios (>3x), stride inner sampling cleanly to keep 200MB+ PSDs blazingly fast on iPad
  const innerStepX = scaleX > 3.5 ? Math.max(1, Math.floor(scaleX / 3)) : 1;
  const innerStepY = scaleY > 3.5 ? Math.max(1, Math.floor(scaleY / 3)) : 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = minSy + Math.floor(dy * scaleY);
    const sy1 = Math.min(maxSy + 1, Math.max(sy0 + 1, minSy + Math.ceil((dy + 1) * scaleY)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = minSx + Math.floor(dx * scaleX);
      const sx1 = Math.min(maxSx + 1, Math.max(sx0 + 1, minSx + Math.ceil((dx + 1) * scaleX)));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let weightA = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy += innerStepY) {
        const rowOffset = sy * srcW;
        for (let sx = sx0; sx < sx1; sx += innerStepX) {
          const i = (rowOffset + sx) * 4;
          const a = src[i + 3];
          sumA += a;
          count += 1;
          if (a > 0) {
            sumR += src[i] * a;
            sumG += src[i + 1] * a;
            sumB += src[i + 2] * a;
            weightA += a;
          }
        }
      }

      const o = (dy * dstW + dx) * 4;
      if (weightA > 0 && count > 0) {
        const outR = clampByte(sumR / weightA);
        const outG = clampByte(sumG / weightA);
        const outB = clampByte(sumB / weightA);
        const outA = clampByte(sumA / count);
        dst[o] = outR;
        dst[o + 1] = outG;
        dst[o + 2] = outB;
        dst[o + 3] = outA;
        if (outA > 120) {
          domR += outR;
          domG += outG;
          domB += outB;
          domCount += 1;
          const lumByte = clampByte(0.2126 * outR + 0.7152 * outG + 0.0722 * outB);
          lumHist[lumByte] += 1;
        }
      }
    }
  }

  let luminanceStats: { readonly p5: number; readonly p50: number; readonly p95: number } | undefined;
  if (domCount >= 8) {
    const q5Target = domCount * 0.05;
    const q50Target = domCount * 0.5;
    const q95Target = domCount * 0.95;
    let acc = 0;
    let p5 = 0;
    let p50 = 0.5;
    let p95 = 1;
    let got5 = false;
    let got50 = false;
    for (let b = 0; b < 256; b++) {
      acc += lumHist[b];
      if (!got5 && acc >= q5Target) {
        p5 = b / 255;
        got5 = true;
      }
      if (!got50 && acc >= q50Target) {
        p50 = b / 255;
        got50 = true;
      }
      if (acc >= q95Target) {
        p95 = b / 255;
        break;
      }
    }
    luminanceStats = { p5, p50, p95 };
  }

  return {
    pixels: dst,
    width: dstW,
    height: dstH,
    offsetX,
    offsetY,
    dominantHex: domCount > 0 ? rgbToHex(domR / domCount, domG / domCount, domB / domCount) : undefined,
    luminanceStats,
  };
}

function countLeafLayers(children: readonly Layer[] | undefined): number {
  if (!children) return 0;
  let total = 0;
  for (const child of children) {
    if (Array.isArray(child.children)) {
      total += countLeafLayers(child.children);
    } else {
      total += 1;
    }
  }
  return total;
}

export interface ParsedPsdCoreResult {
  readonly width: number;
  readonly height: number;
  readonly previewScale: number;
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly layers: PsdLayerNode[];
  readonly renderOrderIds: string[];
  readonly transferables: Transferable[];
}

export type PsdProgressCallback = (completedLayers: number, totalLayers: number) => void;

/**
 * Streaming low-memory PSD parser engineered for 200MB+ iPad Safari files:
 * 1. Uses `useRawData: true` + `imageResourcesWhitelist: []` so `readPsd` decompresses ZERO pixels up-front.
 * 2. Decodes strictly ONE layer at a time via `getLayerImageData(layer)`, trims transparent borders & downsamples,
 *    then immediately drops `layer.rawData` & `layer.imageData` so RAM stays flat (~250 MB peak vs ~3 GB!).
 */
export function parsePsdBufferCore(
  buffer: ArrayBuffer,
  maxPreviewDimension: number,
  onProgress?: PsdProgressCallback,
): ParsedPsdCoreResult {
  ensureAgPsdCanvasInitialized();

  // Streaming parse: ZERO pixel decompression during header/tree scan!
  const psd: Psd = readPsd(buffer, {
    useRawData: true,
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    imageResourcesWhitelist: [],
    totalMemoryLimit: undefined,
  });

  const width = psd.width;
  const height = psd.height;
  const totalLeaves = countLeafLayers(psd.children);

  // Adaptive preview cap for very heavy multi-layer files so WebGL GPU VRAM stays safe on iPad
  const effectiveMaxDim =
    totalLeaves > 45 || buffer.byteLength > 100 * 1024 * 1024
      ? Math.min(maxPreviewDimension, 960)
      : maxPreviewDimension;

  const maxDim = Math.max(width, height, 1);
  const previewScale = maxDim > effectiveMaxDim ? effectiveMaxDim / maxDim : 1;
  const previewWidth = Math.max(1, Math.round(width * previewScale));
  const previewHeight = Math.max(1, Math.round(height * previewScale));

  const renderOrderIds: string[] = [];
  const nodeById = new Map<string, PsdLayerNode>();
  const transferables: Transferable[] = [];
  let processedLeaves = 0;

  const visitBottomToTop = (
    children: Layer[] | undefined,
    parentId: string | null,
    parentPath: string,
    parentVisible: boolean,
    depth: number,
    idPrefix: string,
  ): string[] => {
    if (!children || children.length === 0) return [];
    const childIds: string[] = [];

    for (let i = 0; i < children.length; i++) {
      const layer = children[i];
      const id = `${idPrefix}_${i}`;
      const name = (layer.name ?? '').trim() || `图层 ${i + 1}`;
      const path = parentPath ? `${parentPath} / ${name}` : name;
      const isGroup = Array.isArray(layer.children);
      const hidden = Boolean(layer.hidden);
      const effectiveVisible = parentVisible && !hidden;
      const opacity = typeof layer.opacity === 'number' ? layer.opacity : 1;
      const blendMode: BlendMode = layer.blendMode ?? 'normal';
      const clipping = Boolean(layer.clipping);

      let nestedChildIds: string[] = [];
      if (isGroup && layer.children) {
        nestedChildIds = visitBottomToTop(
          layer.children,
          id,
          path,
          effectiveVisible,
          depth + 1,
          id,
        );
      }

      const left = layer.left ?? 0;
      const top = layer.top ?? 0;
      const right = layer.right ?? left;
      const bottom = layer.bottom ?? top;

      let previewPixels: Uint8ClampedArray | undefined;
      let pW = 0;
      let pH = 0;
      let pLeft = 0;
      let pTop = 0;
      let hasPixels = false;
      let dominantHex: string | undefined;
      let luminanceStats: PsdLayerNode['luminanceStats'];

      if (!isGroup) {
        processedLeaves += 1;
        if (onProgress && (processedLeaves === 1 || processedLeaves % 4 === 0 || processedLeaves === totalLeaves)) {
          onProgress(processedLeaves, totalLeaves);
        }

        // Decode strictly THIS ONE layer on demand, then immediately release raw + decoded full-res buffers!
        let decoded: PixelData | undefined;
        try {
          decoded = layer.rawData ? getLayerImageData(layer) : layer.imageData;
        } catch {
          decoded = undefined;
        }

        if (decoded && decoded.width > 0 && decoded.height > 0) {
          const rgba = normalizePixelDataToUint8(decoded);
          applyLayerMaskIfPresent(layer, rgba, decoded.width, decoded.height);

          const trimmed = downsampleAndTrimRgba(rgba, decoded.width, decoded.height, previewScale);
          if (trimmed) {
            previewPixels = trimmed.pixels;
            pW = trimmed.width;
            pH = trimmed.height;
            pLeft = Math.round(left * previewScale) + trimmed.offsetX;
            pTop = Math.round(top * previewScale) + trimmed.offsetY;
            dominantHex = trimmed.dominantHex;
            luminanceStats = trimmed.luminanceStats;
            hasPixels = true;
            renderOrderIds.push(id);
            transferables.push(previewPixels.buffer);
          }
        }

        // Release references immediately so GC reclaims full-res pixels before decoding the next layer
        delete layer.rawData;
        delete layer.imageData;
      }

      const node: PsdLayerNode = {
        id,
        name,
        path,
        depth,
        isGroup,
        hidden,
        effectiveVisible,
        opacity,
        blendMode,
        clipping,
        parentId,
        childIds: nestedChildIds,
        left,
        top,
        right,
        bottom,
        hasPixels,
        previewPixels,
        previewWidth: pW,
        previewHeight: pH,
        previewLeft: pLeft,
        previewTop: pTop,
        dominantHex,
        luminanceStats,
      };
      nodeById.set(id, node);
      childIds.push(id);
    }

    return childIds;
  };

  const rootChildIds = visitBottomToTop(psd.children, null, '', true, 0, 'L');

  const layersTopToBottom: PsdLayerNode[] = [];
  const collectUiOrder = (idsBottomToTop: readonly string[]) => {
    for (let i = idsBottomToTop.length - 1; i >= 0; i--) {
      const node = nodeById.get(idsBottomToTop[i]);
      if (!node) continue;
      layersTopToBottom.push(node);
      if (node.childIds.length > 0) {
        collectUiOrder(node.childIds);
      }
    }
  };
  collectUiOrder(rootChildIds);

  return {
    width,
    height,
    previewScale,
    previewWidth,
    previewHeight,
    layers: layersTopToBottom,
    renderOrderIds,
    transferables,
  };
}

function streamCompositeChildren(
  compositor: StreamingCpuCompositor,
  children: readonly Layer[] | undefined,
  parentVisible: boolean,
  idPrefix: string,
  gradientMaps: Record<string, GradientMapConfig>,
  visibilityOverrides: Record<string, boolean>,
  releaseRawAfterComposite: boolean,
) {
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const layer = children[i];
    const id = `${idPrefix}_${i}`;
    const isGroup = Array.isArray(layer.children);
    const hasOverride = Object.prototype.hasOwnProperty.call(visibilityOverrides, id);
    const hidden = hasOverride ? !visibilityOverrides[id] : Boolean(layer.hidden);
    const effectiveVisible = parentVisible && !hidden;

    if (isGroup && layer.children) {
      streamCompositeChildren(
        compositor,
        layer.children,
        effectiveVisible,
        id,
        gradientMaps,
        visibilityOverrides,
        releaseRawAfterComposite,
      );
      continue;
    }

    const opacity = typeof layer.opacity === 'number' ? layer.opacity : 1;
    const clipping = Boolean(layer.clipping);

    if (!effectiveVisible || opacity <= 0) {
      compositor.beginLayerSlot(clipping, false, 0);
      if (releaseRawAfterComposite) {
        delete layer.rawData;
        delete layer.imageData;
      }
      continue;
    }

    let decoded: PixelData | undefined;
    try {
      decoded = layer.rawData ? getLayerImageData(layer) : layer.imageData;
    } catch {
      decoded = undefined;
    }

    if (decoded && decoded.width > 0 && decoded.height > 0) {
      const pixels = normalizePixelDataToUint8(decoded);
      applyLayerMaskIfPresent(layer, pixels, decoded.width, decoded.height);
      compositor.compositeLayer({
        id,
        visible: effectiveVisible,
        opacity,
        blendMode: layer.blendMode ?? 'normal',
        clipping,
        left: layer.left ?? 0,
        top: layer.top ?? 0,
        width: decoded.width,
        height: decoded.height,
        pixels,
        gradientMap: gradientMaps[id],
      });
    } else {
      compositor.beginLayerSlot(clipping, effectiveVisible, opacity);
    }

    if (releaseRawAfterComposite) {
      delete layer.rawData;
      delete layer.imageData;
    }
  }
}

/**
 * Zero-recode streaming PSD exporter:
 * - Parses with `useRawData: true` so untouched layers pass their original compressed channel bytes straight through!
 * - Decodes & bakes ONLY layers with active Gradient Maps one by one.
 * - For hidden original backups, preserves zero-copy `rawData` (0 extra uncompressed RAM!).
 * - Preserves PSB (Large Document Format) if the source file was PSB.
 */
export function exportBakedPsdBufferCore(params: {
  readonly rawBuffer: ArrayBuffer;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly keepOriginalBackup: boolean;
}): ArrayBuffer {
  ensureAgPsdCanvasInitialized();
  const isPsb =
    params.rawBuffer.byteLength >= 6 && new DataView(params.rawBuffer).getUint16(4, false) === 2;

  const psd = readPsd(params.rawBuffer, {
    useRawData: true,
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    totalMemoryLimit: undefined,
  });

  // Normalize non-8-bit or non-RGB source documents to 8-bit RGB when writing baked 8-bit layers
  const hasAnyActiveMap = Object.values(params.gradientMaps).some(
    (gm) => gm.enabled && gm.strength > 0,
  );
  if (hasAnyActiveMap && (psd.bitsPerChannel !== 8 || psd.colorMode !== 3)) {
    psd.bitsPerChannel = 8;
    psd.colorMode = 3;
  }

  // Only generate a full-res PSD merged composite image if canvas pixel count is safe for iPad RAM (<= 16M px)
  const totalCanvasPixels = psd.width * psd.height;
  if (totalCanvasPixels <= 16_000_000) {
    const compositor = new StreamingCpuCompositor(psd.width, psd.height, null);
    streamCompositeChildren(
      compositor,
      psd.children,
      true,
      'L',
      params.gradientMaps,
      params.visibilityOverrides,
      false, // keep rawData intact for pass-through PSD writing below
    );
    psd.imageData = {
      width: psd.width,
      height: psd.height,
      data: compositor.finish(),
    };
  }

  const bakeChildren = (children: Layer[] | undefined, idPrefix: string): Layer[] | undefined => {
    if (!children) return children;
    const next: Layer[] = [];

    for (let i = 0; i < children.length; i++) {
      const layer = children[i];
      const id = `${idPrefix}_${i}`;
      const isGroup = Array.isArray(layer.children);

      if (Object.prototype.hasOwnProperty.call(params.visibilityOverrides, id)) {
        layer.hidden = !params.visibilityOverrides[id];
      }

      if (isGroup && layer.children) {
        layer.children = bakeChildren(layer.children, id);
        next.push(layer);
        continue;
      }

      const gm = params.gradientMaps[id];
      if (gm && gm.enabled && gm.strength > 0) {
        const decoded = layer.rawData ? getLayerImageData(layer) : layer.imageData;
        if (decoded && decoded.width > 0 && decoded.height > 0) {
          const origRgba = normalizePixelDataToUint8(decoded);
          const bakedRgba = applyGradientMapToPixels(origRgba, gm);

          if (params.keepOriginalBackup) {
            const backupCopy: Layer = layer.rawData
              ? {
                  ...layer,
                  name: `${layer.name ?? '图层'} (原色备份)`,
                  hidden: true,
                  rawData: layer.rawData,
                }
              : {
                  ...layer,
                  name: `${layer.name ?? '图层'} (原色备份)`,
                  hidden: true,
                  imageData: {
                    width: decoded.width,
                    height: decoded.height,
                    data: new Uint8ClampedArray(origRgba),
                  },
                };
            next.push(backupCopy);
          }

          // Preserve layer mask pixels if layer had a mask before dropping rawData
          if (layer.mask && layer.rawData && !layer.mask.imageData) {
            try {
              const maskData = getLayerMaskImageData(layer);
              if (maskData) {
                layer.mask = { ...layer.mask, imageData: maskData };
              }
            } catch {
              // Ignore unreadable mask gracefully
            }
          }

          delete layer.rawData;
          layer.imageData = {
            width: decoded.width,
            height: decoded.height,
            data: bakedRgba,
          };
        }
      }

      next.push(layer);
    }

    return next;
  };

  psd.children = bakeChildren(psd.children, 'L');

  const written = writePsdUint8Array(psd, {
    trimImageData: false,
    noBackground: false,
    psb: isPsb,
  });
  const arrayBuffer = new ArrayBuffer(written.byteLength);
  new Uint8Array(arrayBuffer).set(written);
  return arrayBuffer;
}

/**
 * Streaming full-resolution PNG compositor:
 * Uses `useRawData: true` and decodes + composites strictly ONE layer at a time,
 * keeping peak RAM minimal even for 200MB+ 60-layer PSDs on iPad!
 */
export function exportFullResPngRgbaCore(params: {
  readonly rawBuffer: ArrayBuffer;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly backgroundColor: string | null;
}): {
  readonly width: number;
  readonly height: number;
  readonly rgbaBuffer: ArrayBuffer;
} {
  ensureAgPsdCanvasInitialized();
  const psd = readPsd(params.rawBuffer, {
    useRawData: true,
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
    imageResourcesWhitelist: [],
    totalMemoryLimit: undefined,
  });

  const compositor = new StreamingCpuCompositor(psd.width, psd.height, params.backgroundColor);
  streamCompositeChildren(
    compositor,
    psd.children,
    true,
    'L',
    params.gradientMaps,
    params.visibilityOverrides,
    true,
  );
  const compositeRgba = compositor.finish();
  const rgbaBuffer = new ArrayBuffer(compositeRgba.byteLength);
  new Uint8Array(rgbaBuffer).set(compositeRgba);

  return {
    width: psd.width,
    height: psd.height,
    rgbaBuffer,
  };
}
