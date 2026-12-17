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
 * Composites PSD layers in bottom-to-top order with accurate Porter-Duff alpha compositing,
 * PSD blend modes, layer opacity, clipping masks, and per-layer Gradient Maps.
 * Used for 100% full-resolution PNG export, PSD composite preview writing, and WebGL fallback.
 */
export function compositeLayersCpu(
  canvasWidth: number,
  canvasHeight: number,
  layersBottomToTop: readonly CompositorLayerInput[],
  backgroundColor: string | null = null,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(canvasWidth * canvasHeight * 4);

  if (backgroundColor) {
    const bg = hexToRgb(backgroundColor);
    for (let i = 0; i < out.length; i += 4) {
      out[i] = bg.r;
      out[i + 1] = bg.g;
      out[i + 2] = bg.b;
      out[i + 3] = 255;
    }
  }

  // Track the alpha buffer of the latest non-clipping base layer so clipped layers mask accurately
  let clipBaseAlpha: Float32Array | null = null;
  let clipBaseVisible = false;

  for (const layer of layersBottomToTop) {
    if (!layer.clipping) {
      clipBaseVisible = layer.visible && layer.opacity > 0;
      if (clipBaseVisible) {
        clipBaseAlpha = new Float32Array(canvasWidth * canvasHeight);
      } else {
        clipBaseAlpha = null;
      }
    }

    if (!layer.visible || layer.opacity <= 0) {
      continue;
    }
    if (layer.clipping && (!clipBaseVisible || !clipBaseAlpha)) {
      continue;
    }

    const srcPixels =
      layer.gradientMap && layer.gradientMap.enabled && layer.gradientMap.strength > 0
        ? applyGradientMapToPixels(layer.pixels, layer.gradientMap)
        : layer.pixels;

    const layerOpacity = Math.max(0, Math.min(1, layer.opacity));
    const startX = Math.max(0, layer.left);
    const startY = Math.max(0, layer.top);
    const endX = Math.min(canvasWidth, layer.left + layer.width);
    const endY = Math.min(canvasHeight, layer.top + layer.height);

    for (let y = startY; y < endY; y++) {
      const sy = y - layer.top;
      for (let x = startX; x < endX; x++) {
        const sx = x - layer.left;
        const sIdx = (sy * layer.width + sx) * 4;
        const saRaw = (srcPixels[sIdx + 3] / 255) * layerOpacity;

        const pIdx = y * canvasWidth + x;
        if (!layer.clipping && clipBaseAlpha) {
          clipBaseAlpha[pIdx] = saRaw;
        }

        if (saRaw <= 0) continue;

        let sa = saRaw;
        if (layer.clipping && clipBaseAlpha) {
          const baseA = clipBaseAlpha[pIdx];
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

        // Standard W3C Compositing & Blending formula for non-premultiplied RGBA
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

  return out;
}
