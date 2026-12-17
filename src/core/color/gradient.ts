import type {
  GradientInterpolation,
  GradientMapConfig,
  GradientPresetStyle,
  GradientStop,
  GrayscaleMode,
  LayerLuminanceStats,
  SampledColor,
} from '../types.ts';
import {
  clamp01,
  clampByte,
  computeLuminance,
  hexToRgb,
  interpolateOkLab,
  interpolateSrgb,
  okLabToRgb,
  rgbToHex,
  rgbToOkLab,
  shiftColorPerceptually,
} from './oklab.ts';

let stopSeq = 1;
export function createStopId(): string {
  stopSeq += 1;
  return `stop_${Date.now().toString(36)}_${stopSeq}`;
}

export function sortStops(stops: readonly GradientStop[]): GradientStop[] {
  return [...stops]
    .map((s) => ({ ...s, position: clamp01(s.position) }))
    .sort((a, b) => a.position - b.position);
}

/**
 * Generates a 256-entry RGBA Uint8Array (length 1024) used as both the WebGL2 1D LUT texture
 * and the exact CPU baking lookup table so live preview and exported PSD/PNG match 100%.
 */
export function buildGradientLut(
  stops: readonly GradientStop[],
  interpolation: GradientInterpolation,
): Uint8Array {
  const lut = new Uint8Array(256 * 4);
  const sorted = sortStops(stops);

  if (sorted.length === 0) {
    for (let i = 0; i < 256; i++) {
      const o = i * 4;
      lut[o] = i;
      lut[o + 1] = i;
      lut[o + 2] = i;
      lut[o + 3] = 255;
    }
    return lut;
  }

  const parsed = sorted.map((s) => ({
    pos: s.position,
    rgb: hexToRgb(s.hex),
  }));

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let rgb = parsed[0].rgb;

    if (t <= parsed[0].pos) {
      rgb = parsed[0].rgb;
    } else if (t >= parsed[parsed.length - 1].pos) {
      rgb = parsed[parsed.length - 1].rgb;
    } else {
      for (let j = 0; j < parsed.length - 1; j++) {
        const a = parsed[j];
        const b = parsed[j + 1];
        if (t >= a.pos && t <= b.pos) {
          const span = b.pos - a.pos;
          const localT = span <= 1e-6 ? 0 : (t - a.pos) / span;
          rgb =
            interpolation === 'oklab'
              ? interpolateOkLab(a.rgb, b.rgb, localT)
              : interpolateSrgb(a.rgb, b.rgb, localT);
          break;
        }
      }
    }

    const o = i * 4;
    lut[o] = rgb.r;
    lut[o + 1] = rgb.g;
    lut[o + 2] = rgb.b;
    lut[o + 3] = 255;
  }

  return lut;
}

/**
 * Build a CSS linear-gradient string that visually matches our OKLab or sRGB LUT
 * by sampling 16 stops along the LUT.
 * Supports both Procreate ('light-left': 100%->0%) and Photoshop ('dark-left': 0%->100%) bar directions.
 */
export function gradientConfigToCss(
  stops: readonly GradientStop[],
  interpolation: GradientInterpolation,
  direction: 'light-left' | 'dark-left' = 'dark-left',
): string {
  const lut = buildGradientLut(stops, interpolation);
  const samples: string[] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const ratio = i / steps;
    const lutRatio = direction === 'light-left' ? 1 - ratio : ratio;
    const idx = Math.round(lutRatio * 255);
    const o = idx * 4;
    const hex = rgbToHex(lut[o], lut[o + 1], lut[o + 2]);
    const pct = (ratio * 100).toFixed(1);
    samples.push(`${hex} ${pct}%`);
  }
  return `linear-gradient(90deg, ${samples.join(', ')})`;
}

/**
 * Synthesizes an artist-grade Gradient Map from a part's extracted color ramp.
 * Anime illustrators rarely want a 2-stop flat gradient — adding gentle shadow/highlight anchors
 * keeps lineart & speculars lush when mapping onto shaded grayscale/tinted PSD templates.
 */
export function synthesizeGradientMapFromColors(
  colors: readonly SampledColor[],
  options?: {
    readonly style?: GradientPresetStyle;
    readonly sourcePartId?: string;
    readonly existingStrength?: number;
    /** Optional target PSD layer luminance quantiles for Auto-Range luminance anchoring */
    readonly targetLuminance?: LayerLuminanceStats;
  },
): GradientMapConfig {
  const style: GradientPresetStyle = options?.style ?? 'natural';
  const sorted = [...colors].sort((a, b) => a.lightness - b.lightness);

  if (sorted.length === 0) {
    return {
      enabled: true,
      stops: [
        { id: createStopId(), position: 0, hex: '#1F1B24' },
        { id: createStopId(), position: 0.5, hex: '#886E8E' },
        { id: createStopId(), position: 1, hex: '#F7EEF5' },
      ],
      interpolation: 'oklab',
      grayscaleMode: 'luma709',
      strength: options?.existingStrength ?? 1,
      preserveLuminance: false,
      sourcePartId: options?.sourcePartId,
      presetStyle: style,
    };
  }

  const darkest = sorted[0];
  const mid = sorted[Math.floor(sorted.length / 2)];
  const lightest = sorted[sorted.length - 1];

  let stops: GradientStop[];

  if (style === 'exact') {
    if (sorted.length === 1) {
      const base = sorted[0].hex;
      stops = [
        { id: createStopId(), position: 0, hex: shiftColorPerceptually(base, -0.22, 1.05, -0.06) },
        { id: createStopId(), position: 0.52, hex: base },
        { id: createStopId(), position: 1, hex: shiftColorPerceptually(base, 0.24, 0.8, 0.05) },
      ];
    } else {
      stops = sorted.map((c, idx) => ({
        id: createStopId(),
        position: sorted.length === 1 ? 0.5 : idx / (sorted.length - 1),
        hex: c.hex,
      }));
    }
  } else if (style === 'cel') {
    const deepShadow = shiftColorPerceptually(darkest.hex, -0.14, 1.08, -0.08);
    const brightSpec = shiftColorPerceptually(lightest.hex, 0.16, 0.65, 0.06);
    stops = [
      { id: createStopId(), position: 0.0, hex: deepShadow },
      { id: createStopId(), position: 0.28, hex: darkest.hex },
      { id: createStopId(), position: 0.62, hex: mid.hex },
      { id: createStopId(), position: 0.88, hex: lightest.hex },
      { id: createStopId(), position: 1.0, hex: brightSpec },
    ];
  } else if (style === 'deep') {
    const richDark = shiftColorPerceptually(darkest.hex, -0.24, 1.12, -0.1);
    const mutedHi = shiftColorPerceptually(lightest.hex, 0.09, 0.88, 0.04);
    stops = [
      { id: createStopId(), position: 0.0, hex: richDark },
      { id: createStopId(), position: 0.22, hex: darkest.hex },
      { id: createStopId(), position: 0.58, hex: mid.hex },
      { id: createStopId(), position: 1.0, hex: mutedHi },
    ];
  } else {
    // 'natural': balanced anime shading curve (deep ambient occlusion -> shadow -> base -> highlight -> soft bloom)
    const darkAnchor = shiftColorPerceptually(darkest.hex, -0.18, 1.05, -0.07);
    const lightAnchor = shiftColorPerceptually(lightest.hex, 0.18, 0.72, 0.05);
    if (sorted.length === 1) {
      stops = [
        { id: createStopId(), position: 0.0, hex: darkAnchor },
        { id: createStopId(), position: 0.5, hex: mid.hex },
        { id: createStopId(), position: 1.0, hex: lightAnchor },
      ];
    } else if (sorted.length === 2) {
      stops = [
        { id: createStopId(), position: 0.0, hex: darkAnchor },
        { id: createStopId(), position: 0.34, hex: darkest.hex },
        { id: createStopId(), position: 0.72, hex: lightest.hex },
        { id: createStopId(), position: 1.0, hex: lightAnchor },
      ];
    } else {
      stops = [
        { id: createStopId(), position: 0.0, hex: darkAnchor },
        { id: createStopId(), position: 0.26, hex: darkest.hex },
        { id: createStopId(), position: 0.56, hex: mid.hex },
        { id: createStopId(), position: 0.82, hex: lightest.hex },
        { id: createStopId(), position: 1.0, hex: lightAnchor },
      ];
    }
  }

  // Auto-Range Luminance Anchoring:
  // If the target PSD layer is bright-skewed (e.g. white hair p5=0.72..p95=0.99) or dark-skewed
  // (e.g. dark ink hair p5=0.05..p95=0.42), remap the stops onto the layer's real pixel range!
  const lum = options?.targetLuminance;
  if (lum) {
    const rawSpan = lum.p95 - lum.p5;
    if (rawSpan >= 0.08 && rawSpan < 0.78) {
      const low = clamp01(lum.p5 - 0.04);
      const high = clamp01(lum.p95 + 0.04);
      const span = Math.max(0.1, high - low);
      stops = stops.map((s) => ({
        ...s,
        position: Number(clamp01(low + s.position * span).toFixed(3)),
      }));
    }
  }

  return {
    enabled: true,
    stops: sortStops(stops),
    interpolation: 'oklab',
    grayscaleMode: 'luma709',
    strength: options?.existingStrength ?? 1,
    preserveLuminance: false,
    sourcePartId: options?.sourcePartId,
    presetStyle: style,
  };
}

/**
 * Applies a GradientMapConfig onto an RGBA pixel buffer (returns a new Uint8ClampedArray).
 * Used for 100% original-resolution PSD layer baking and full-resolution PNG export.
 */
export function applyGradientMapToPixels(
  src: Uint8ClampedArray | Uint8Array,
  config: GradientMapConfig,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  if (!config.enabled || config.strength <= 0 || config.stops.length === 0) {
    out.set(src);
    return out;
  }

  const lut = buildGradientLut(config.stops, config.interpolation);
  const strength = clamp01(config.strength);
  const invStrength = 1 - strength;
  const mode: GrayscaleMode = config.grayscaleMode;
  const preserveL = config.preserveLuminance;

  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }

    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];

    const lum = computeLuminance(r, g, b, mode);
    const lutPos = lum * 255;
    const idx0 = Math.floor(lutPos);
    const idx1 = idx0 < 255 ? idx0 + 1 : 255;
    const frac = lutPos - idx0;

    const o0 = idx0 * 4;
    const o1 = idx1 * 4;
    let mr = lut[o0] + (lut[o1] - lut[o0]) * frac;
    let mg = lut[o0 + 1] + (lut[o1 + 1] - lut[o0 + 1]) * frac;
    let mb = lut[o0 + 2] + (lut[o1 + 2] - lut[o0 + 2]) * frac;

    if (preserveL) {
      const srcLab = rgbToOkLab(r, g, b);
      const mapLab = rgbToOkLab(mr, mg, mb);
      const blended = okLabToRgb(srcLab.L, mapLab.a, mapLab.b);
      mr = blended.r;
      mg = blended.g;
      mb = blended.b;
    }

    out[i] = clampByte(r * invStrength + mr * strength);
    out[i + 1] = clampByte(g * invStrength + mg * strength);
    out[i + 2] = clampByte(b * invStrength + mb * strength);
    out[i + 3] = a;
  }

  return out;
}
