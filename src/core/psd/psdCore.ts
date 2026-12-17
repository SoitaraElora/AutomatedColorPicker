import {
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
import { compositeLayersCpu, type CompositorLayerInput } from '../../renderer/compositorCpu.ts';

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

function downsampleRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8ClampedArray(src);
  }
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor(dy * scaleY);
    const sy1 = Math.min(srcH, Math.max(sy0 + 1, Math.ceil((dy + 1) * scaleY)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor(dx * scaleX);
      const sx1 = Math.min(srcW, Math.max(sx0 + 1, Math.ceil((dx + 1) * scaleX)));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let weightA = 0;
      let count = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const i = (sy * srcW + sx) * 4;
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
        dst[o] = clampByte(sumR / weightA);
        dst[o + 1] = clampByte(sumG / weightA);
        dst[o + 2] = clampByte(sumB / weightA);
        dst[o + 3] = clampByte(sumA / count);
      }
    }
  }

  return dst;
}

function computeDominantHex(pixels: Uint8ClampedArray): string | undefined {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  const stride = Math.max(1, Math.floor(pixels.length / 4 / 1500)) * 4;
  for (let i = 0; i < pixels.length; i += stride) {
    if (pixels[i + 3] > 140) {
      sumR += pixels[i];
      sumG += pixels[i + 1];
      sumB += pixels[i + 2];
      count += 1;
    }
  }
  if (count === 0) return undefined;
  return rgbToHex(sumR / count, sumG / count, sumB / count);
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

export function parsePsdBufferCore(
  buffer: ArrayBuffer,
  maxPreviewDimension: number,
): ParsedPsdCoreResult {
  ensureAgPsdCanvasInitialized();
  const psd: Psd = readPsd(buffer, {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
  });

  const width = psd.width;
  const height = psd.height;
  const maxDim = Math.max(width, height, 1);
  const previewScale =
    maxDim > maxPreviewDimension ? maxPreviewDimension / maxDim : 1;
  const previewWidth = Math.max(1, Math.round(width * previewScale));
  const previewHeight = Math.max(1, Math.round(height * previewScale));

  const renderOrderIds: string[] = [];
  const nodeById = new Map<string, PsdLayerNode>();
  const transferables: Transferable[] = [];

  const visitBottomToTop = (
    children: readonly Layer[] | undefined,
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
      const right = layer.right ?? left + (layer.imageData?.width ?? 0);
      const bottom = layer.bottom ?? top + (layer.imageData?.height ?? 0);

      let previewPixels: Uint8ClampedArray | undefined;
      let pW = 0;
      let pH = 0;
      let pLeft = 0;
      let pTop = 0;
      let hasPixels = false;
      let dominantHex: string | undefined;

      if (!isGroup && layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
        const rgba = normalizePixelDataToUint8(layer.imageData);
        const lw = layer.imageData.width;
        const lh = layer.imageData.height;
        pLeft = Math.round(left * previewScale);
        pTop = Math.round(top * previewScale);
        pW = Math.max(1, Math.round(lw * previewScale));
        pH = Math.max(1, Math.round(lh * previewScale));
        previewPixels = downsampleRgba(rgba, lw, lh, pW, pH);
        dominantHex = computeDominantHex(previewPixels);
        hasPixels = true;
        renderOrderIds.push(id);
        transferables.push(previewPixels.buffer);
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

function collectCompositorLayers(
  children: readonly Layer[] | undefined,
  parentVisible: boolean,
  idPrefix: string,
  gradientMaps: Record<string, GradientMapConfig>,
  visibilityOverrides: Record<string, boolean>,
  out: CompositorLayerInput[],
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
      collectCompositorLayers(
        layer.children,
        effectiveVisible,
        id,
        gradientMaps,
        visibilityOverrides,
        out,
      );
      continue;
    }

    if (layer.imageData && layer.imageData.width > 0 && layer.imageData.height > 0) {
      const pixels = normalizePixelDataToUint8(layer.imageData);
      out.push({
        id,
        visible: effectiveVisible,
        opacity: typeof layer.opacity === 'number' ? layer.opacity : 1,
        blendMode: layer.blendMode ?? 'normal',
        clipping: Boolean(layer.clipping),
        left: layer.left ?? 0,
        top: layer.top ?? 0,
        width: layer.imageData.width,
        height: layer.imageData.height,
        pixels,
        gradientMap: gradientMaps[id],
      });
    }
  }
}

export function exportBakedPsdBufferCore(params: {
  readonly rawBuffer: ArrayBuffer;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly keepOriginalBackup: boolean;
}): ArrayBuffer {
  ensureAgPsdCanvasInitialized();
  const psd = readPsd(params.rawBuffer, {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
  });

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
      if (
        gm &&
        gm.enabled &&
        gm.strength > 0 &&
        layer.imageData &&
        layer.imageData.width > 0 &&
        layer.imageData.height > 0
      ) {
        const origRgba = normalizePixelDataToUint8(layer.imageData);
        const bakedRgba = applyGradientMapToPixels(origRgba, gm);

        if (params.keepOriginalBackup) {
          const backupCopy: Layer = {
            ...layer,
            name: `${layer.name ?? '图层'} (原色备份)`,
            hidden: true,
            imageData: {
              width: layer.imageData.width,
              height: layer.imageData.height,
              data: new Uint8ClampedArray(origRgba),
            },
          };
          next.push(backupCopy);
        }

        layer.imageData = {
          width: layer.imageData.width,
          height: layer.imageData.height,
          data: bakedRgba,
        };
      }

      next.push(layer);
    }

    return next;
  };

  const compositorInputs: CompositorLayerInput[] = [];
  collectCompositorLayers(
    psd.children,
    true,
    'L',
    params.gradientMaps,
    params.visibilityOverrides,
    compositorInputs,
  );
  const compositeRgba = compositeLayersCpu(psd.width, psd.height, compositorInputs, null);

  psd.children = bakeChildren(psd.children, 'L');
  psd.imageData = {
    width: psd.width,
    height: psd.height,
    data: compositeRgba,
  };

  const written = writePsdUint8Array(psd, {
    trimImageData: false,
    noBackground: false,
  });
  const arrayBuffer = new ArrayBuffer(written.byteLength);
  new Uint8Array(arrayBuffer).set(written);
  return arrayBuffer;
}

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
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
    skipLinkedFilesData: true,
  });

  const compositorInputs: CompositorLayerInput[] = [];
  collectCompositorLayers(
    psd.children,
    true,
    'L',
    params.gradientMaps,
    params.visibilityOverrides,
    compositorInputs,
  );
  const compositeRgba = compositeLayersCpu(
    psd.width,
    psd.height,
    compositorInputs,
    params.backgroundColor,
  );
  const rgbaBuffer = new ArrayBuffer(compositeRgba.byteLength);
  new Uint8Array(rgbaBuffer).set(compositeRgba);

  return {
    width: psd.width,
    height: psd.height,
    rgbaBuffer,
  };
}
