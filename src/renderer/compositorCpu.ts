import type { BlendMode } from 'ag-psd';
import type { GradientMapConfig } from '../core/types.ts';
import { applyGradientMapToPixels } from '../core/color/gradient.ts';
import { clampByte, hexToRgb } from '../core/color/oklab.ts';
import { normalizeBlendMode } from '../core/psd/blendModes.ts';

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

function colorBurnChannel(cb: number, cs: number): number {
  if (cb >= 1) return 1;
  if (cs <= 1e-5) return 0;
  return 1 - Math.min(1, (1 - cb) / cs);
}

function colorDodgeChannel(cb: number, cs: number): number {
  if (cb <= 0) return 0;
  if (cs >= 1 - 1e-5) return 1;
  return Math.min(1, cb / (1 - cs));
}

function blendSeparableChannel(mode: BlendMode, cb: number, cs: number): number {
  switch (mode) {
    case 'multiply':
      return cb * cs;
    case 'darken':
      return Math.min(cb, cs);
    case 'color burn':
      return colorBurnChannel(cb, cs);
    case 'linear burn':
      return Math.max(0, cb + cs - 1);
    case 'lighten':
      return Math.max(cb, cs);
    case 'screen':
      return 1 - (1 - cb) * (1 - cs);
    case 'color dodge':
      return colorDodgeChannel(cb, cs);
    case 'linear dodge':
      return Math.min(1, cb + cs);
    case 'overlay':
      return cb < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'soft light': {
      if (cs <= 0.5) {
        return cb - (1 - 2 * cs) * cb * (1 - cb);
      }
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return cb + (2 * cs - 1) * (d - cb);
    }
    case 'hard light':
      return cs < 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
    case 'vivid light':
      return cs <= 0.5
        ? colorBurnChannel(cb, 2 * cs)
        : colorDodgeChannel(cb, 2 * cs - 1);
    case 'linear light':
      return Math.max(0, Math.min(1, cb + 2 * cs - 1));
    case 'pin light':
      return cs <= 0.5 ? Math.min(cb, 2 * cs) : Math.max(cb, 2 * cs - 1);
    case 'hard mix':
      return cb + cs >= 1 ? 1 : 0;
    case 'difference':
      return Math.abs(cb - cs);
    case 'exclusion':
      return cb + cs - 2 * cb * cs;
    case 'subtract':
      return Math.max(0, cb - cs);
    case 'divide':
      if (cb <= 0) return 0;
      if (cs <= 1e-5) return 1;
      return Math.min(1, cb / cs);
    default:
      return cs;
  }
}

function pdfLum(r: number, g: number, b: number): number {
  return 0.3 * r + 0.59 * g + 0.11 * b;
}

function pdfSat(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

function clipPdfColor(r: number, g: number, b: number): [number, number, number] {
  const l = pdfLum(r, g, b);
  const n = Math.min(r, g, b);
  const x = Math.max(r, g, b);
  let cr = r;
  let cg = g;
  let cb = b;
  if (n < 0) {
    const denom = Math.max(1e-5, l - n);
    cr = l + ((cr - l) * l) / denom;
    cg = l + ((cg - l) * l) / denom;
    cb = l + ((cb - l) * l) / denom;
  }
  if (x > 1) {
    const denom = Math.max(1e-5, x - l);
    cr = l + ((cr - l) * (1 - l)) / denom;
    cg = l + ((cg - l) * (1 - l)) / denom;
    cb = l + ((cb - l) * (1 - l)) / denom;
  }
  return [
    Math.max(0, Math.min(1, cr)),
    Math.max(0, Math.min(1, cg)),
    Math.max(0, Math.min(1, cb)),
  ];
}

function setPdfLum(r: number, g: number, b: number, targetLum: number): [number, number, number] {
  const d = targetLum - pdfLum(r, g, b);
  return clipPdfColor(r + d, g + d, b + d);
}

function setPdfSat(r: number, g: number, b: number, targetSat: number): [number, number, number] {
  const vals = [r, g, b];
  const idx = [0, 1, 2];
  if (vals[idx[0]] > vals[idx[1]]) [idx[0], idx[1]] = [idx[1], idx[0]];
  if (vals[idx[1]] > vals[idx[2]]) [idx[1], idx[2]] = [idx[2], idx[1]];
  if (vals[idx[0]] > vals[idx[1]]) [idx[0], idx[1]] = [idx[1], idx[0]];
  const minI = idx[0];
  const midI = idx[1];
  const maxI = idx[2];
  const out: [number, number, number] = [0, 0, 0];
  if (vals[maxI] > vals[minI]) {
    out[midI] = ((vals[midI] - vals[minI]) * targetSat) / (vals[maxI] - vals[minI]);
    out[maxI] = targetSat;
  }
  out[minI] = 0;
  return out;
}

export function blendRgbCpu(
  rawMode: BlendMode,
  dr: number,
  dg: number,
  db: number,
  sr: number,
  sg: number,
  sb: number,
): [number, number, number] {
  const mode = normalizeBlendMode(rawMode);
  if (mode === 'normal') return [sr, sg, sb];
  if (mode === 'darker color') {
    return pdfLum(sr, sg, sb) < pdfLum(dr, dg, db) ? [sr, sg, sb] : [dr, dg, db];
  }
  if (mode === 'lighter color') {
    return pdfLum(sr, sg, sb) > pdfLum(dr, dg, db) ? [sr, sg, sb] : [dr, dg, db];
  }
  if (mode === 'hue') {
    const [r, g, b] = setPdfSat(sr, sg, sb, pdfSat(dr, dg, db));
    return setPdfLum(r, g, b, pdfLum(dr, dg, db));
  }
  if (mode === 'saturation') {
    const [r, g, b] = setPdfSat(dr, dg, db, pdfSat(sr, sg, sb));
    return setPdfLum(r, g, b, pdfLum(dr, dg, db));
  }
  if (mode === 'color') {
    return setPdfLum(sr, sg, sb, pdfLum(dr, dg, db));
  }
  if (mode === 'luminosity') {
    return setPdfLum(dr, dg, db, pdfLum(sr, sg, sb));
  }
  return [
    blendSeparableChannel(mode, dr, sr),
    blendSeparableChannel(mode, dg, sg),
    blendSeparableChannel(mode, db, sb),
  ];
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

        const [br, bg, bb] = blendRgbCpu(layer.blendMode, dr, dg, db, sr, sg, sb);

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
