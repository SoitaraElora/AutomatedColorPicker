import type { BlendMode } from 'ag-psd';
import type { GradientMapConfig } from '../core/types.ts';
import { applyGradientMapToPixels } from '../core/color/gradient.ts';
import { clampByte, hexToRgb } from '../core/color/oklab.ts';

export interface CompositorLayerInput {
  readonly id: string;
  readonly visible: boolean;
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly clipping: boolean;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray | Uint8Array;
  readonly gradientMap?: GradientMapConfig;
}

function blendChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'multiply':
      return cb * cs;
    case 'screen':
      return 1 - (1 - cb) * (1 - cs);
    case 'overlay':
      return cb < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'darken':
    case 'darker color':
      return Math.min(cb, cs);
    case 'lighten':
    case 'lighter color':
      return Math.max(cb, cs);
    case 'color dodge':
      return cs >= 1 ? 1 : Math.min(1, cb / Math.max(1e-5, 1 - cs));
    case 'linear dodge':
      return Math.min(1, cb + cs);
    case 'color burn':
      return cs <= 0 ? 0 : 1 - Math.min(1, (1 - cb) / Math.max(1e-5, cs));
    case 'linear burn':
      return Math.max(0, cb + cs - 1);
    case 'hard light':
      return cs < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'soft light': {
      if (cs <= 0.5) {
        return cb - (1 - 2 * cs) * cb * (1 - cb);
      }
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cb + (2 * cs - 1) * (d - cb);
    }
    case 'difference':
      return Math.abs(cb - cs);
    case 'exclusion':
      return cb + cs - 2 * cb * cs;
    case 'subtract':
    case 'subtraction':
      return Math.max(0, cb - cs);
    default:
      return cs;
  }
}

/**
 * Streaming layer-by-layer CPU compositor.
 * Allocates only ONE output RGBA canvas + ONE clip-base alpha buffer so even 200MB+ PSDs
 * with 80+ high-res layers never hold more than 1 decoded layer in RAM during full-res export.
 */
export class StreamingCpuCompositor {
  private readonly canvasWidth: number;
  private readonly canvasHeight: number;
  private readonly out: Uint8ClampedArray;
  private clipBaseAlpha: Uint8Array | null = null;
  private clipBaseVisible = false;

  constructor(canvasWidth: number, canvasHeight: number, backgroundColor: string | null = null) {
    this.canvasWidth = canvasWidth;
    this.canvasHeight = canvasHeight;
    this.out = new Uint8ClampedArray(canvasWidth * canvasHeight * 4);

    if (backgroundColor) {
      const bg = hexToRgb(backgroundColor);
      for (let i = 0; i < this.out.length; i += 4) {
        this.out[i] = bg.r;
        this.out[i + 1] = bg.g;
        this.out[i + 2] = bg.b;
        this.out[i + 3] = 255;
      }
    }
  }

  /**
   * Inform the compositor about a non-clipping layer even when hidden or empty
   * so subsequent clipped layers know whether their clip base is visible.
   */
  public beginLayerSlot(clipping: boolean, visible: boolean, opacity: number): boolean {
    if (!clipping) {
      this.clipBaseVisible = visible && opacity > 0;
      if (this.clipBaseVisible) {
        if (!this.clipBaseAlpha) {
          this.clipBaseAlpha = new Uint8Array(this.canvasWidth * this.canvasHeight);
        } else {
          this.clipBaseAlpha.fill(0);
        }
      }
    }
    if (!visible || opacity <= 0) return false;
    if (clipping && !this.clipBaseVisible) return false;
    return true;
  }

  /**
   * Composites one single decoded layer into the output buffer.
   */
  public compositeLayer(layer: CompositorLayerInput): void {
    if (!this.beginLayerSlot(layer.clipping, layer.visible, layer.opacity)) {
      return;
    }

    const srcPixels =
      layer.gradientMap && layer.gradientMap.enabled && layer.gradientMap.strength > 0
        ? applyGradientMapToPixels(layer.pixels, layer.gradientMap)
        : layer.pixels;

    const layerOpacity = Math.max(0, Math.min(1, layer.opacity));
    const startX = Math.max(0, layer.left);
    const startY = Math.max(0, layer.top);
    const endX = Math.min(this.canvasWidth, layer.left + layer.width);
    const endY = Math.min(this.canvasHeight, layer.top + layer.height);
    const out = this.out;
    const clipBase = this.clipBaseAlpha;
    const cw = this.canvasWidth;

    for (let y = startY; y < endY; y++) {
      const sy = y - layer.top;
      for (let x = startX; x < endX; x++) {
        const sx = x - layer.left;
        const sIdx = (sy * layer.width + sx) * 4;
        const saRaw = (srcPixels[sIdx + 3] / 255) * layerOpacity;

        const pIdx = y * cw + x;
        if (!layer.clipping && clipBase) {
          clipBase[pIdx] = clampByte(saRaw * 255);
        }

        if (saRaw <= 0) continue;

        let sa = saRaw;
        if (layer.clipping && clipBase) {
          const baseA = clipBase[pIdx] / 255;
          if (baseA <= 0) continue;
          sa = saRaw * baseA;
        }

        const dIdx = pIdx * 4;
        const da = out[dIdx + 3] / 255;

        const sr = srcPixels[sIdx] / 255;
        const sg = srcPixels[sIdx + 1] / 255;
        const sb = srcPixels[sIdx + 2] / 255;

        if (da <= 1e-5) {
          out[dIdx] = clampByte(sr * 255);
          out[dIdx + 1] = clampByte(sg * 255);
          out[dIdx + 2] = clampByte(sb * 255);
          out[dIdx + 3] = clampByte(sa * 255);
          continue;
        }

        const dr = out[dIdx] / 255;
        const dg = out[dIdx + 1] / 255;
        const db = out[dIdx + 2] / 255;

        const br = blendChannel(layer.blendMode, dr, sr);
        const bg = blendChannel(layer.blendMode, dg, sg);
        const bb = blendChannel(layer.blendMode, db, sb);

        const outA = sa + da * (1 - sa);
        if (outA <= 1e-5) {
          out[dIdx + 3] = 0;
          continue;
        }

        const cr = (1 - da) * sr + da * br;
        const cg = (1 - da) * sg + da * bg;
        const cb = (1 - da) * sb + da * bb;

        const outR = (sa * cr + da * (1 - sa) * dr) / outA;
        const outG = (sa * cg + da * (1 - sa) * dg) / outA;
        const outB = (sa * cb + da * (1 - sa) * db) / outA;

        out[dIdx] = clampByte(outR * 255);
        out[dIdx + 1] = clampByte(outG * 255);
        out[dIdx + 2] = clampByte(outB * 255);
        out[dIdx + 3] = clampByte(outA * 255);
      }
    }
  }

  public finish(): Uint8ClampedArray {
    this.clipBaseAlpha = null;
    return this.out;
  }
}

/**
 * Convenience batch wrapper used by CPU preview fallback & unit tests.
 */
export function compositeLayersCpu(
  canvasWidth: number,
  canvasHeight: number,
  layersBottomToTop: readonly CompositorLayerInput[],
  backgroundColor: string | null = null,
): Uint8ClampedArray {
  const compositor = new StreamingCpuCompositor(canvasWidth, canvasHeight, backgroundColor);
  for (const layer of layersBottomToTop) {
    compositor.compositeLayer(layer);
  }
  return compositor.finish();
}
