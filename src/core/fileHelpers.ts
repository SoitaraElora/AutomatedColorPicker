import { Effect } from 'effect';
import { ImageDecodeError } from './errors.ts';
import type { ColorCardImage, PsdDocumentModel, PsdLayerNode } from './types.ts';

/**
 * Decodes an uploaded PNG/JPG/WebP File or Blob into a ColorCardImage with crisp ImageData
 * for accurate pixel sampling while keeping memory safe on iPad Safari.
 */
export function decodeColorCardEffect(
  file: Blob,
  fileName: string,
  maxSide = 2048,
): Effect.Effect<ColorCardImage, ImageDecodeError> {
  return Effect.tryPromise({
    try: async () => {
      const objectUrl = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法解码图片文件，请确认是标准 PNG / JPG / WebP 格式'));
        el.src = objectUrl;
      });

      const scale =
        Math.max(img.naturalWidth, img.naturalHeight) > maxSide
          ? maxSide / Math.max(img.naturalWidth, img.naturalHeight)
          : 1;
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        URL.revokeObjectURL(objectUrl);
        throw new Error('无法初始化 2D Canvas 读取色卡像素');
      }
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      canvas.width = 0;
      canvas.height = 0;

      return {
        fileName,
        width: w,
        height: h,
        objectUrl,
        imageData,
      };
    },
    catch: (cause) =>
      new ImageDecodeError({
        message: cause instanceof Error ? cause.message : '色卡图片解析失败',
        cause,
      }),
  });
}

/**
 * Triggers a clean browser download on both iPad Safari and desktop browsers.
 */
export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Hit-tests the top-most visible non-transparent PSD layer at normalized canvas point (nx, ny).
 * Lets iPad users tap directly on the character's hair / dress / ribbon to select that layer!
 */
export function hitTestPsdLayer(
  doc: PsdDocumentModel,
  visibilityOverrides: Record<string, boolean>,
  nx: number,
  ny: number,
): PsdLayerNode | null {
  const px = Math.floor(nx * doc.previewWidth);
  const py = Math.floor(ny * doc.previewHeight);
  const byId = new Map<string, PsdLayerNode>();
  for (const l of doc.layers) byId.set(l.id, l);

  const isEffectiveVisible = (node: PsdLayerNode): boolean => {
    let cur: PsdLayerNode | undefined = node;
    while (cur) {
      const hasOv = Object.prototype.hasOwnProperty.call(visibilityOverrides, cur.id);
      const vis = hasOv ? visibilityOverrides[cur.id] : !cur.hidden;
      if (!vis) return false;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return true;
  };

  // Search top-to-bottom (reverse of renderOrderIds)
  for (let i = doc.renderOrderIds.length - 1; i >= 0; i--) {
    const layer = byId.get(doc.renderOrderIds[i]);
    if (!layer || !layer.previewPixels || !isEffectiveVisible(layer)) continue;
    // Skip pure lineart if user taps filled area right beneath unless lineart has high opacity directly under cursor
    const lx = px - layer.previewLeft;
    const ly = py - layer.previewTop;
    if (lx < 0 || ly < 0 || lx >= layer.previewWidth || ly >= layer.previewHeight) continue;
    const alpha = layer.previewPixels[(ly * layer.previewWidth + lx) * 4 + 3];
    if (alpha > 40) {
      return layer;
    }
  }
  return null;
}

export function stripFileExt(name: string): string {
  return name.replace(/\.[^.]+$/, '');
}
