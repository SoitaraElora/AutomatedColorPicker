import { getStroke } from 'perfect-freehand';
import { clampByte, hexToRgb } from '../color/oklab.ts';
import { applyFloodFillToRgba } from './floodFill.ts';
import type { FillPaintOp, PaintOperation, StrokePaintOp } from './paintTypes.ts';

type CanvasLike = HTMLCanvasElement | OffscreenCanvas;
type Ctx2DLike = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function createCanvas2D(width: number, height: number): {
  readonly canvas: CanvasLike;
  readonly ctx: Ctx2DLike;
} | null {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) return { canvas, ctx };
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) return { canvas, ctx };
  }
  return null;
}

function getSvgPathFromStroke(points: readonly number[][]): string {
  if (points.length === 0) return '';
  const d: string[] = [];
  const [firstX, firstY] = points[0];
  d.push(`M ${firstX.toFixed(2)} ${firstY.toFixed(2)}`);
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    const mx = ((x0 + x1) * 0.5).toFixed(2);
    const my = ((y0 + y1) * 0.5).toFixed(2);
    d.push(`Q ${x0.toFixed(2)} ${y0.toFixed(2)} ${mx} ${my}`);
  }
  d.push('Z');
  return d.join(' ');
}

/**
 * Draws one hard-round (perfect-freehand) or soft-airbrush stroke onto a 2D canvas context.
 * Uses an isolated offscreen stroke canvas when opacity < 1 or soft-airbrush so overlapping
 * dabs never blow past the user's chosen opacity ceiling (matching Procreate brush opacity).
 */
export function drawStrokeOpOnContext(
  ctx: Ctx2DLike,
  op: StrokePaintOp,
  canvasWidth: number,
  canvasHeight: number,
  scratch?: { readonly canvas: CanvasLike; readonly ctx: Ctx2DLike },
): void {
  if (op.points.length === 0) return;

  const maxDim = Math.max(canvasWidth, canvasHeight);
  const brushSize = Math.max(1.5, op.sizeRatio * maxDim);
  const opacity = Math.max(0.02, Math.min(1, op.opacity));
  const isEraser = op.tool === 'eraser';
  const fillStyle = isEraser ? '#000000' : op.color;

  const renderHardRound = (targetCtx: Ctx2DLike) => {
    const scaled = op.points.map((p) => [
      p.x * canvasWidth,
      p.y * canvasHeight,
      p.pressure,
    ]);
    if (scaled.length === 1) {
      const [px, py, pr] = scaled[0];
      const radius = Math.max(0.8, (brushSize * (0.45 + 0.55 * pr)) * 0.5);
      targetCtx.fillStyle = fillStyle;
      targetCtx.beginPath();
      targetCtx.arc(px, py, radius, 0, Math.PI * 2);
      targetCtx.fill();
      return;
    }
    const outline = getStroke(scaled, {
      size: brushSize,
      thinning: op.simulatePressure ? 0.35 : 0.62,
      smoothing: 0.58,
      streamline: 0.5,
      simulatePressure: op.simulatePressure,
      easing: (t) => t,
      start: { cap: true, taper: 0 },
      end: { cap: true, taper: 0 },
    });
    if (outline.length === 0) return;

    targetCtx.fillStyle = fillStyle;
    if (typeof Path2D !== 'undefined') {
      const path = new Path2D(getSvgPathFromStroke(outline));
      targetCtx.fill(path);
    } else {
      targetCtx.beginPath();
      targetCtx.moveTo(outline[0][0], outline[0][1]);
      for (let i = 1; i < outline.length; i++) {
        targetCtx.lineTo(outline[i][0], outline[i][1]);
      }
      targetCtx.closePath();
      targetCtx.fill();
    }
  };

  const renderSoftAirbrush = (targetCtx: Ctx2DLike) => {
    const rgb = isEraser ? { r: 0, g: 0, b: 0 } : hexToRgb(op.color);
    const stepSpacing = Math.max(1.2, brushSize * 0.16);

    const stampDab = (px: number, py: number, pressure: number) => {
      const radius = Math.max(1.2, brushSize * (0.55 + 0.45 * pressure) * 0.5);
      const dabAlpha = Math.min(0.45, 0.24 * (0.5 + 0.5 * pressure));
      const grad = targetCtx.createRadialGradient(px, py, 0, px, py, radius);
      grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${dabAlpha})`);
      grad.addColorStop(0.55, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${dabAlpha * 0.42})`);
      grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);
      targetCtx.fillStyle = grad;
      targetCtx.beginPath();
      targetCtx.arc(px, py, radius, 0, Math.PI * 2);
      targetCtx.fill();
    };

    const pts = op.points;
    if (pts.length === 1) {
      stampDab(pts[0].x * canvasWidth, pts[0].y * canvasHeight, pts[0].pressure);
      return;
    }

    let carry = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i].x * canvasWidth;
      const y0 = pts[i].y * canvasHeight;
      const p0 = pts[i].pressure;
      const x1 = pts[i + 1].x * canvasWidth;
      const y1 = pts[i + 1].y * canvasHeight;
      const p1 = pts[i + 1].pressure;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      if (i === 0) {
        stampDab(x0, y0, p0);
      }
      if (dist < 0.001) continue;
      let d = stepSpacing - carry;
      while (d <= dist) {
        const t = d / dist;
        stampDab(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, p0 + (p1 - p0) * t);
        d += stepSpacing;
      }
      carry = dist - (d - stepSpacing);
    }
    const last = pts[pts.length - 1];
    stampDab(last.x * canvasWidth, last.y * canvasHeight, last.pressure);
  };

  if (op.brushPreset === 'soft-airbrush') {
    const temp = scratch ?? createCanvas2D(canvasWidth, canvasHeight);
    if (temp) {
      temp.ctx.clearRect(0, 0, canvasWidth, canvasHeight);
      renderSoftAirbrush(temp.ctx);
      ctx.save();
      ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
      ctx.globalAlpha = opacity;
      ctx.drawImage(temp.canvas as CanvasImageSource, 0, 0);
      ctx.restore();
      return;
    }
  }

  ctx.save();
  ctx.globalCompositeOperation = isEraser ? 'destination-out' : 'source-over';
  ctx.globalAlpha = opacity;
  if (op.brushPreset === 'soft-airbrush') {
    renderSoftAirbrush(ctx);
  } else {
    renderHardRound(ctx);
  }
  ctx.restore();
}

/**
 * Pure-JS pixel fallback for headless environments (e.g., Node/Vitest without Canvas2D).
 */
function rasterizeStrokeSoftwareFallback(
  rgba: Uint8ClampedArray,
  op: StrokePaintOp,
  width: number,
  height: number,
): void {
  if (op.points.length === 0) return;
  const maxDim = Math.max(width, height);
  const baseRadius = Math.max(1, (op.sizeRatio * maxDim) * 0.5);
  const opacity = Math.max(0.02, Math.min(1, op.opacity));
  const isEraser = op.tool === 'eraser';
  const rgb = isEraser ? { r: 0, g: 0, b: 0 } : hexToRgb(op.color);
  const soft = op.brushPreset === 'soft-airbrush';

  const stamp = (cx: number, cy: number, radius: number) => {
    const minX = Math.max(0, Math.floor(cx - radius));
    const maxX = Math.min(width - 1, Math.ceil(cx + radius));
    const minY = Math.max(0, Math.floor(cy - radius));
    const maxY = Math.min(height - 1, Math.ceil(cy + radius));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const dist = Math.hypot(x - cx, y - cy);
        if (dist > radius) continue;
        const falloff = soft ? Math.max(0, 1 - dist / radius) : 1;
        const a = opacity * falloff;
        const off = (y * width + x) * 4;
        if (isEraser) {
          rgba[off + 3] = clampByte(rgba[off + 3] * (1 - a));
        } else {
          const da = rgba[off + 3] / 255;
          const outA = a + da * (1 - a);
          if (outA <= 1e-5) continue;
          rgba[off] = clampByte((rgb.r * a + rgba[off] * da * (1 - a)) / outA);
          rgba[off + 1] = clampByte((rgb.g * a + rgba[off + 1] * da * (1 - a)) / outA);
          rgba[off + 2] = clampByte((rgb.b * a + rgba[off + 2] * da * (1 - a)) / outA);
          rgba[off + 3] = clampByte(outA * 255);
        }
      }
    }
  };

  for (let i = 0; i < op.points.length; i++) {
    const p0 = op.points[i];
    const x0 = p0.x * width;
    const y0 = p0.y * height;
    const r0 = Math.max(1, baseRadius * (0.5 + 0.5 * p0.pressure));
    stamp(x0, y0, r0);
    if (i + 1 < op.points.length) {
      const p1 = op.points[i + 1];
      const x1 = p1.x * width;
      const y1 = p1.y * height;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.ceil(dist / Math.max(1, r0 * 0.4)));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        stamp(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r0);
      }
    }
  }
}

export interface ReplayLayerInput {
  readonly basePixels?: Uint8ClampedArray;
  readonly baseWidth?: number;
  readonly baseHeight?: number;
  readonly baseLeft?: number;
  readonly baseTop?: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly ops: readonly PaintOperation[];
  /** Scale multiplier for bucket expandPx relative to preview resolution (1 on preview, docW/previewW on full-res) */
  readonly expandScale?: number;
  /** Provides a canvas-sized RGBA composite for 'all-visible' reference flood fill ops */
  readonly getReferenceCompositeRgba?: () => Uint8ClampedArray | null;
}

/**
 * Replays a layer's non-destructive paint/erase/bucket operation log onto a full-canvas RGBA buffer.
 * Used identically for preview texture generation (fast) and lossless full-resolution PSD/PNG export!
 */
export function replayLayerPaintOps(input: ReplayLayerInput): Uint8ClampedArray {
  const { canvasWidth, canvasHeight, ops } = input;
  const expandScale = input.expandScale ?? 1;
  const out = new Uint8ClampedArray(canvasWidth * canvasHeight * 4);

  // Copy existing base layer pixels into full-canvas coordinate space
  if (input.basePixels && input.baseWidth && input.baseHeight) {
    const bw = input.baseWidth;
    const bh = input.baseHeight;
    const bl = input.baseLeft ?? 0;
    const bt = input.baseTop ?? 0;
    const startX = Math.max(0, bl);
    const startY = Math.max(0, bt);
    const endX = Math.min(canvasWidth, bl + bw);
    const endY = Math.min(canvasHeight, bt + bh);
    for (let y = startY; y < endY; y++) {
      const sy = y - bt;
      const srcRowOff = (sy * bw + (startX - bl)) * 4;
      const dstRowOff = (y * canvasWidth + startX) * 4;
      const copyLen = (endX - startX) * 4;
      out.set(input.basePixels.subarray(srcRowOff, srcRowOff + copyLen), dstRowOff);
    }
  }

  if (ops.length === 0) return out;

  const surface = createCanvas2D(canvasWidth, canvasHeight);
  const scratch = surface ? createCanvas2D(canvasWidth, canvasHeight) ?? undefined : undefined;

  if (!surface) {
    // Pure software fallback (Node / Vitest)
    for (const op of ops) {
      if (op.kind === 'stroke') {
        rasterizeStrokeSoftwareFallback(out, op, canvasWidth, canvasHeight);
      } else {
        applyFillOpToBuffer(op, out, canvasWidth, canvasHeight, expandScale, input.getReferenceCompositeRgba);
      }
    }
    return out;
  }

  let canvasInSync = false;
  const uploadOutToCanvas = () => {
    const img = new ImageData(new Uint8ClampedArray(out), canvasWidth, canvasHeight);
    surface.ctx.putImageData(img, 0, 0);
    canvasInSync = true;
  };
  const downloadCanvasToOut = () => {
    if (!canvasInSync) return;
    const data = surface.ctx.getImageData(0, 0, canvasWidth, canvasHeight).data;
    out.set(data);
    canvasInSync = false;
  };

  for (const op of ops) {
    if (op.kind === 'stroke') {
      if (!canvasInSync) uploadOutToCanvas();
      drawStrokeOpOnContext(surface.ctx, op, canvasWidth, canvasHeight, scratch);
    } else {
      downloadCanvasToOut();
      applyFillOpToBuffer(op, out, canvasWidth, canvasHeight, expandScale, input.getReferenceCompositeRgba);
    }
  }

  downloadCanvasToOut();
  return out;
}

function applyFillOpToBuffer(
  op: FillPaintOp,
  targetRgba: Uint8ClampedArray,
  width: number,
  height: number,
  expandScale: number,
  getReferenceCompositeRgba?: () => Uint8ClampedArray | null,
): void {
  const refRgba =
    op.referenceMode === 'all-visible'
      ? (getReferenceCompositeRgba?.() ?? targetRgba)
      : targetRgba;
  const scaledExpand = op.expandPx > 0 ? Math.max(1, Math.min(4, Math.round(op.expandPx * expandScale))) : 0;
  applyFloodFillToRgba({
    referenceRgba: refRgba,
    targetRgba,
    width,
    height,
    seedX: op.x * (width - 1),
    seedY: op.y * (height - 1),
    colorHex: op.color,
    opacity: op.opacity,
    tolerance: op.tolerance,
    expandPx: scaledExpand,
  });
}
