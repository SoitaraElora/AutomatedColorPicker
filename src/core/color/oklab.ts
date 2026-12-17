/**
 * Perceptually uniform OKLab / OKLCH and sRGB color math utilities.
 * Based on Björn Ottosson's OKLab specification (2020).
 */

export interface RgbColor {
  readonly r: number; // 0..255
  readonly g: number; // 0..255
  readonly b: number; // 0..255
}

export interface OkLabColor {
  readonly L: number; // 0..1
  readonly a: number; // ~-0.4..0.4
  readonly b: number; // ~-0.4..0.4
}

export interface OkLchColor {
  readonly L: number; // 0..1
  readonly C: number; // 0..~0.4
  readonly h: number; // radians [-PI..PI]
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clampByte(v: number): number {
  const rounded = Math.round(v);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}

export function srgbChannelToLinear(c8: number): number {
  const c = c8 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(lin: number): number {
  const c = clamp01(lin);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clampByte(s * 255);
}

export function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, '0');
  const gg = clampByte(g).toString(16).padStart(2, '0');
  const bb = clampByte(b).toString(16).padStart(2, '0');
  return `#${rr}${gg}${bb}`.toUpperCase();
}

export function hexToRgb(hex: string): RgbColor {
  const cleaned = hex.trim().replace(/^#/, '');
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    return {
      r: Number.isNaN(r) ? 0 : r,
      g: Number.isNaN(g) ? 0 : g,
      b: Number.isNaN(b) ? 0 : b,
    };
  }
  const padded = cleaned.length >= 6 ? cleaned.slice(0, 6) : cleaned.padEnd(6, '0');
  const r = Number.parseInt(padded.slice(0, 2), 16);
  const g = Number.parseInt(padded.slice(2, 4), 16);
  const b = Number.parseInt(padded.slice(4, 6), 16);
  return {
    r: Number.isNaN(r) ? 0 : r,
    g: Number.isNaN(g) ? 0 : g,
    b: Number.isNaN(b) ? 0 : b,
  };
}

export function rgbToOkLab(r: number, g: number, b: number): OkLabColor {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function okLabToRgb(L: number, a: number, b: number): RgbColor {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return {
    r: linearToSrgbChannel(lr),
    g: linearToSrgbChannel(lg),
    b: linearToSrgbChannel(lb),
  };
}

export function okLabToOkLch(lab: OkLabColor): OkLchColor {
  return {
    L: lab.L,
    C: Math.hypot(lab.a, lab.b),
    h: Math.atan2(lab.b, lab.a),
  };
}

export function okLchToOkLab(lch: OkLchColor): OkLabColor {
  return {
    L: lch.L,
    a: lch.C * Math.cos(lch.h),
    b: lch.C * Math.sin(lch.h),
  };
}

export function okLabDistance(c1: OkLabColor, c2: OkLabColor): number {
  const dL = c1.L - c2.L;
  const da = c1.a - c2.a;
  const db = c1.b - c2.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

export function hexDistanceOkLab(hex1: string, hex2: string): number {
  const rgb1 = hexToRgb(hex1);
  const rgb2 = hexToRgb(hex2);
  return okLabDistance(rgbToOkLab(rgb1.r, rgb1.g, rgb1.b), rgbToOkLab(rgb2.r, rgb2.g, rgb2.b));
}

export function interpolateOkLab(rgb1: RgbColor, rgb2: RgbColor, t: number): RgbColor {
  const u = clamp01(t);
  const lab1 = rgbToOkLab(rgb1.r, rgb1.g, rgb1.b);
  const lab2 = rgbToOkLab(rgb2.r, rgb2.g, rgb2.b);
  return okLabToRgb(
    lab1.L + (lab2.L - lab1.L) * u,
    lab1.a + (lab2.a - lab1.a) * u,
    lab1.b + (lab2.b - lab1.b) * u,
  );
}

export function interpolateSrgb(rgb1: RgbColor, rgb2: RgbColor, t: number): RgbColor {
  const u = clamp01(t);
  return {
    r: clampByte(rgb1.r + (rgb2.r - rgb1.r) * u),
    g: clampByte(rgb1.g + (rgb2.g - rgb1.g) * u),
    b: clampByte(rgb1.b + (rgb2.b - rgb1.b) * u),
  };
}

export function rgbToHsb(r: number, g: number, b: number): { h: number; s: number; b: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) {
      h = ((gn - bn) / delta) % 6;
    } else if (max === gn) {
      h = (bn - rn) / delta + 2;
    } else {
      h = (rn - gn) / delta + 4;
    }
    h /= 6;
    if (h < 0) h += 1;
  }
  const s = max <= 1e-6 ? 0 : delta / max;
  return { h, s, b: max };
}

/**
 * Derive an artist-friendly darker/richer shadow or brighter highlight from a base color
 * by shifting lightness and gently rotating hue toward cooler shadow / warmer light in OKLCH.
 */
export function shiftColorPerceptually(
  hex: string,
  deltaL: number,
  chromaScale = 1,
  hueShiftRad = 0,
): string {
  const rgb = hexToRgb(hex);
  const lch = okLabToOkLch(rgbToOkLab(rgb.r, rgb.g, rgb.b));
  const nextL = clamp01(lch.L + deltaL);
  const nextC = Math.max(0, Math.min(0.32, lch.C * chromaScale));
  const nextH = lch.h + hueShiftRad;
  const out = okLabToRgb(...Object.values(okLchToOkLab({ L: nextL, C: nextC, h: nextH })) as [number, number, number]);
  return rgbToHex(out.r, out.g, out.b);
}

export function computeLuminance(
  r: number,
  g: number,
  b: number,
  mode: 'luma709' | 'oklabL' | 'desaturate',
): number {
  if (mode === 'luma709') {
    return clamp01((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255);
  }
  if (mode === 'desaturate') {
    return clamp01((Math.max(r, g, b) + Math.min(r, g, b)) / 510);
  }
  return clamp01(rgbToOkLab(r, g, b).L);
}

export function getContrastInk(hex: string): '#121214' | '#F5F5F7' {
  const { r, g, b } = hexToRgb(hex);
  const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luma > 0.56 ? '#121214' : '#F5F5F7';
}
