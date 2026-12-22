import type {
  IgnoredRegion,
  NormalizedPoint,
  NormalizedRect,
  SampledColor,
} from '../types.ts';
import {
  clamp01,
  hexToRgb,
  okLabDistance,
  okLabToOkLch,
  rgbToHex,
  rgbToOkLab,
  type OkLabColor,
  type RgbColor,
} from './oklab.ts';

export interface BackgroundProfile {
  readonly colors: readonly OkLabColor[];
  readonly hexes: readonly string[];
}

interface LabSample {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly lab: OkLabColor;
  readonly nx: number;
  readonly ny: number;
}

/**
 * Estimates dominant background color(s) by sampling the four outer edges of the color card.
 */
export function detectBackgroundProfile(imageData: ImageData): BackgroundProfile {
  const { width, height, data } = imageData;
  const bins = new Map<string, { count: number; r: number; g: number; b: number }>();

  const pushPixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    const a = data[idx + 3];
    if (a < 200) return;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 3}_${g >> 3}_${b >> 3}`;
    const existing = bins.get(key);
    if (existing) {
      existing.count += 1;
      existing.r += r;
      existing.g += g;
      existing.b += b;
    } else {
      bins.set(key, { count: 1, r, g, b });
    }
  };

  const stepX = Math.max(1, Math.floor(width / 80));
  const stepY = Math.max(1, Math.floor(height / 80));
  const marginX = Math.max(2, Math.floor(width * 0.03));
  const marginY = Math.max(2, Math.floor(height * 0.03));

  // Sample bottom edge and lower 75% of left/right edges so decorative top banners aren't mistaken for paper
  for (let x = 0; x < width; x += stepX) {
    for (let dy = 0; dy < marginY; dy += Math.max(1, Math.floor(marginY / 3))) {
      pushPixel(x, height - 1 - dy);
    }
  }
  const sideStartY = Math.floor(height * 0.22);
  for (let y = sideStartY; y < height; y += stepY) {
    for (let dx = 0; dx < marginX; dx += Math.max(1, Math.floor(marginX / 3))) {
      pushPixel(dx, y);
      pushPixel(width - 1 - dx, y);
    }
  }

  const ranked = [...bins.values()].sort((a, b) => b.count - a.count);
  const top = ranked.slice(0, 1);

  if (top.length === 0) {
    return {
      colors: [rgbToOkLab(255, 255, 255)],
      hexes: ['#FFFFFF'],
    };
  }

  const colors: OkLabColor[] = [];
  const hexes: string[] = [];
  for (const b of top) {
    const ar = Math.round(b.r / b.count);
    const ag = Math.round(b.g / b.count);
    const ab = Math.round(b.b / b.count);
    colors.push(rgbToOkLab(ar, ag, ab));
    hexes.push(rgbToHex(ar, ag, ab));
  }

  return { colors, hexes };
}

export function isBackgroundPixel(
  r: number,
  g: number,
  b: number,
  a: number,
  bg: BackgroundProfile,
  threshold = 0.075,
): boolean {
  if (a < 180) return true;
  const lab = rgbToOkLab(r, g, b);
  for (const bgLab of bg.colors) {
    if (okLabDistance(lab, bgLab) < threshold) {
      return true;
    }
  }
  return false;
}

export function isPointInRect(nx: number, ny: number, rect: NormalizedRect): boolean {
  return (
    nx >= rect.x &&
    nx <= rect.x + rect.width &&
    ny >= rect.y &&
    ny <= rect.y + rect.height
  );
}

export function isPointInIgnoredRegions(
  nx: number,
  ny: number,
  ignored: readonly IgnoredRegion[],
): boolean {
  for (const reg of ignored) {
    if (isPointInRect(nx, ny, reg.region)) {
      return true;
    }
  }
  return false;
}

/**
 * Samples an exact color at a normalized coordinate (x, y) using a robust 5x5 patch median
 * so tapping near a 1px dark outline still lands cleanly on the intended flat fill color.
 */
export function samplePixelPatch(
  imageData: ImageData,
  point: NormalizedPoint,
  radius = 2,
): { readonly hex: string; readonly rgb: RgbColor; readonly lightness: number } {
  const { width, height, data } = imageData;
  const cx = Math.min(width - 1, Math.max(0, Math.round(clamp01(point.x) * (width - 1))));
  const cy = Math.min(height - 1, Math.max(0, Math.round(clamp01(point.y) * (height - 1))));

  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  for (let dy = -radius; dy <= radius; dy++) {
    const py = cy + dy;
    if (py < 0 || py >= height) continue;
    for (let dx = -radius; dx <= radius; dx++) {
      const px = cx + dx;
      if (px < 0 || px >= width) continue;
      const idx = (py * width + px) * 4;
      if (data[idx + 3] < 120) continue;
      rs.push(data[idx]);
      gs.push(data[idx + 1]);
      bs.push(data[idx + 2]);
    }
  }

  if (rs.length === 0) {
    const idx = (cy * width + cx) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    return {
      hex: rgbToHex(r, g, b),
      rgb: { r, g, b },
      lightness: rgbToOkLab(r, g, b).L,
    };
  }

  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  const r = rs[mid];
  const g = gs[mid];
  const b = bs[mid];
  return {
    hex: rgbToHex(r, g, b),
    rgb: { r, g, b },
    lightness: rgbToOkLab(r, g, b).L,
  };
}

/**
 * Deterministic OKLab K-Means++ clustering returning representative real pixels (medoids)
 * rather than washed-out averaged colors.
 */
export function clusterLabSamples(
  samples: readonly LabSample[],
  maxK: number,
  mergeDeltaE = 0.065,
): SampledColor[] {
  if (samples.length === 0) return [];
  const k = Math.min(Math.max(1, maxK), samples.length);

  // Deterministic farthest-point seeding (avoids random jitter between runs)
  const centers: OkLabColor[] = [];
  // Start with the median-lightness sample
  const byL = [...samples].sort((a, b) => a.lab.L - b.lab.L);
  centers.push(byL[Math.floor(byL.length / 2)].lab);

  while (centers.length < k) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < samples.length; i++) {
      let minD = Number.POSITIVE_INFINITY;
      for (const c of centers) {
        const d = okLabDistance(samples[i].lab, c);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    if (bestDist < mergeDeltaE * 0.75) break;
    centers.push(samples[bestIdx].lab);
  }

  const assignments = new Int32Array(samples.length);
  for (let iter = 0; iter < 10; iter++) {
    let changed = false;
    for (let i = 0; i < samples.length; i++) {
      let bestC = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centers.length; c++) {
        const d = okLabDistance(samples[i].lab, centers[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assignments[i] !== bestC) {
        assignments[i] = bestC;
        changed = true;
      }
    }
    if (!changed) break;

    const sumL = new Float64Array(centers.length);
    const sumA = new Float64Array(centers.length);
    const sumB = new Float64Array(centers.length);
    const counts = new Int32Array(centers.length);
    for (let i = 0; i < samples.length; i++) {
      const c = assignments[i];
      sumL[c] += samples[i].lab.L;
      sumA[c] += samples[i].lab.a;
      sumB[c] += samples[i].lab.b;
      counts[c] += 1;
    }
    for (let c = 0; c < centers.length; c++) {
      if (counts[c] > 0) {
        centers[c] = {
          L: sumL[c] / counts[c],
          a: sumA[c] / counts[c],
          b: sumB[c] / counts[c],
        };
      }
    }
  }

  // Pick actual closest sample (medoid) for each cluster so we return genuine pixel colors
  interface RawCluster {
    count: number;
    medoid: LabSample;
    center: OkLabColor;
  }

  const rawClusters: RawCluster[] = [];
  for (let c = 0; c < centers.length; c++) {
    let count = 0;
    let bestSample: LabSample | null = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (let i = 0; i < samples.length; i++) {
      if (assignments[i] !== c) continue;
      count += 1;
      const d = okLabDistance(samples[i].lab, centers[c]);
      if (d < bestD) {
        bestD = d;
        bestSample = samples[i];
      }
    }
    if (count > 0 && bestSample) {
      rawClusters.push({ count, medoid: bestSample, center: centers[c] });
    }
  }

  // Merge clusters that are perceptually too close
  rawClusters.sort((a, b) => b.count - a.count);
  const merged: RawCluster[] = [];
  for (const rc of rawClusters) {
    const existing = merged.find((m) => okLabDistance(m.medoid.lab, rc.medoid.lab) < mergeDeltaE);
    if (existing) {
      existing.count += rc.count;
    } else {
      merged.push({ ...rc });
    }
  }

  const totalCount = merged.reduce((acc, m) => acc + m.count, 0) || 1;
  // Filter tiny noise clusters (< 4% of region) unless there's only 1
  const significant =
    merged.length > 1
      ? merged.filter((m) => m.count / totalCount >= 0.045)
      : merged;

  const finalList = (significant.length > 0 ? significant : merged.slice(0, 1)).sort(
    (a, b) => a.medoid.lab.L - b.medoid.lab.L,
  );

  return finalList.map((item, idx) => {
    const role: SampledColor['role'] =
      finalList.length === 1
        ? 'base'
        : idx === 0
          ? 'shadow'
          : idx === finalList.length - 1
            ? 'highlight'
            : 'base';
    return {
      hex: rgbToHex(item.medoid.r, item.medoid.g, item.medoid.b),
      r: item.medoid.r,
      g: item.medoid.g,
      b: item.medoid.b,
      lightness: item.medoid.lab.L,
      point: { x: item.medoid.nx, y: item.medoid.ny },
      weight: item.count / totalCount,
      role,
    };
  });
}

export interface LabeledSamplePoint extends NormalizedPoint {
  readonly label?: string;
}

export interface SampleRegionOptions {
  readonly cardLayout?: 'chibi' | 'swatch-chart' | 'mixed';
  /** Uniform decorative border / text ink colors reported by VLM (e.g. coral circle outlines) */
  readonly wasteColorHexes?: readonly string[];
}

function parseHexToLabList(hexes: readonly string[] | undefined): OkLabColor[] {
  if (!hexes || hexes.length === 0) return [];
  const out: OkLabColor[] = [];
  for (const raw of hexes) {
    const trimmed = raw.trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(trimmed)) continue;
    const rgb = hexToRgb(trimmed);
    out.push(rgbToOkLab(rgb.r, rgb.g, rgb.b));
  }
  return out;
}

function assignTonalRolesByLightness(
  items: ReadonlyArray<LabSample & { readonly label?: string }>,
): SampledColor[] {
  if (items.length === 0) return [];
  const rankedIndices = items
    .map((item, origIdx) => ({ origIdx, L: item.lab.L }))
    .sort((a, b) => a.L - b.L);
  const roleByOrigIdx = new Map<number, SampledColor['role']>();
  rankedIndices.forEach((entry, rank) => {
    const role: SampledColor['role'] =
      rankedIndices.length === 1
        ? 'base'
        : rank === 0
          ? 'shadow'
          : rank === rankedIndices.length - 1
            ? 'highlight'
            : 'base';
    roleByOrigIdx.set(entry.origIdx, role);
  });

  return items.map((item, origIdx) => ({
    hex: rgbToHex(item.r, item.g, item.b),
    r: item.r,
    g: item.g,
    b: item.b,
    lightness: item.lab.L,
    point: { x: item.nx, y: item.ny },
    weight: 1 / items.length,
    role: roleByOrigIdx.get(origIdx) ?? 'base',
    ...(item.label ? { label: item.label } : {}),
  }));
}

/**
 * Extracts exact pixel colors from a VLM-provided region and sample points on the color card,
 * automatically ignoring background, ignored waste/text regions, decorative swatch borders,
 * and anti-aliased edge noise — while preserving intentional pure-white bordered swatches
 * and exact per-point labels (e.g. 底色 / 阴影1 / 上 / 中 / 下 / 眼尾 / 眼角)!
 */
export function sampleColorsFromRegion(
  imageData: ImageData,
  region: NormalizedRect,
  samplePoints: readonly LabeledSamplePoint[],
  bg: BackgroundProfile,
  ignoredRegions: readonly IgnoredRegion[],
  aiFallbackHexes: readonly string[],
  maxColors = 4,
  options?: SampleRegionOptions,
): SampledColor[] {
  const { width, height, data } = imageData;
  const x0 = Math.max(0, Math.floor(clamp01(region.x) * width));
  const y0 = Math.max(0, Math.floor(clamp01(region.y) * height));
  const x1 = Math.min(width - 1, Math.ceil(clamp01(region.x + region.width) * width));
  const y1 = Math.min(height - 1, Math.ceil(clamp01(region.y + region.height) * height));

  const aiLabs = parseHexToLabList(aiFallbackHexes);
  const wasteLabs = parseHexToLabList(options?.wasteColorHexes);
  const isSwatchChart = options?.cardLayout === 'swatch-chart';

  const matchesAiExpectation = (lab: OkLabColor, threshold = 0.14): boolean =>
    aiLabs.some((al) => okLabDistance(lab, al) < threshold);

  const isDecorativeWaste = (lab: OkLabColor): boolean => {
    let minWasteDist = Number.POSITIVE_INFINITY;
    for (const wl of wasteLabs) {
      const d = okLabDistance(lab, wl);
      if (d < minWasteDist) minWasteDist = d;
    }
    if (minWasteDist >= 0.085) return false;
    let minAiDist = Number.POSITIVE_INFINITY;
    for (const al of aiLabs) {
      const d = okLabDistance(lab, al);
      if (d < minAiDist) minAiDist = d;
    }
    // Reject decorative border pixel unless an AI-expected color is literally closer than the border itself
    return minWasteDist < minAiDist;
  };

  const samples: LabSample[] = [];
  const explicitPointSamples: Array<LabSample & { readonly label?: string }> = [];

  // 1. Always prioritize explicit sample points first (weighted 4x)
  for (const pt of samplePoints) {
    if (isPointInIgnoredRegions(pt.x, pt.y, ignoredRegions)) continue;
    const patch = samplePixelPatch(imageData, pt, 2);
    const lab = rgbToOkLab(patch.rgb.r, patch.rgb.g, patch.rgb.b);
    const isBg = isBackgroundPixel(patch.rgb.r, patch.rgb.g, patch.rgb.b, 255, bg, 0.06);

    // Keep intentional pure-white / near-background swatches (e.g. white shirt circle on white paper!)
    // when on a swatch-chart or when VLM aiColors confirms a matching light/white swatch.
    if (isBg && !isSwatchChart && !matchesAiExpectation(lab, 0.14)) continue;
    // Skip accidental sample point landing right on a decorative swatch circle border
    if (isDecorativeWaste(lab)) continue;

    const cleanLabel = pt.label?.trim() || undefined;
    const sampleItem: LabSample & { readonly label?: string } = {
      r: patch.rgb.r,
      g: patch.rgb.g,
      b: patch.rgb.b,
      lab,
      nx: clamp01(pt.x),
      ny: clamp01(pt.y),
      ...(cleanLabel ? { label: cleanLabel } : {}),
    };
    explicitPointSamples.push(sampleItem);
    for (let rep = 0; rep < 4; rep++) {
      samples.push(sampleItem);
    }
  }

  const hasExplicitLabels = explicitPointSamples.some((p) => Boolean(p.label));

  // Fast, border-free exact path for labeled swatch charts OR explicitly labeled samplePoints:
  // Trust exact PNG pixels at each explicit point and preserve card order & per-swatch labels
  // (e.g. 上 -> 中 -> 下, 底色 -> 阴影1 -> 阴影2, 眼尾 -> 眼角) without collapsing distinct pale cells!
  if ((isSwatchChart || hasExplicitLabels) && explicitPointSamples.length > 0) {
    const deduped: Array<LabSample & { readonly label?: string }> = [];
    for (const ptSample of explicitPointSamples) {
      const duplicate = deduped.some((existing) => {
        const spatialDist = Math.hypot(existing.nx - ptSample.nx, existing.ny - ptSample.ny);
        const colorDist = okLabDistance(existing.lab, ptSample.lab);
        // On a swatch chart, two spatially distinct squares are NEVER duplicates even if both are pale!
        if (spatialDist >= 0.035) return false;
        return colorDist < 0.03;
      });
      if (!duplicate) {
        deduped.push(ptSample);
      }
    }
    const effectiveLimit = Math.max(maxColors, explicitPointSamples.length);
    const expectedCount = Math.min(effectiveLimit, Math.max(1, aiFallbackHexes.length));
    if (deduped.length >= expectedCount || hasExplicitLabels) {
      const chosen = deduped.slice(0, effectiveLimit);
      // Preserve exact card order when labeled or on a swatch chart; otherwise sort dark -> light
      if (isSwatchChart || hasExplicitLabels) {
        return assignTonalRolesByLightness(chosen);
      }
      const sorted = [...chosen].sort((a, b) => a.lab.L - b.lab.L);
      return assignTonalRolesByLightness(sorted);
    }
  }

  // 2. Grid-sample inside the region while filtering edge gradients (anti-aliasing / thin text strokes)
  //    and decorative swatch-border waste colors.
  const regionW = Math.max(1, x1 - x0);
  const regionH = Math.max(1, y1 - y0);
  const step = Math.max(1, Math.floor(Math.sqrt((regionW * regionH) / 700)));

  for (let y = y0 + 1; y < y1 - 1; y += step) {
    const ny = y / height;
    for (let x = x0 + 1; x < x1 - 1; x += step) {
      const nx = x / width;
      if (isPointInIgnoredRegions(nx, ny, ignoredRegions)) continue;

      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (isBackgroundPixel(r, g, b, a, bg, 0.07)) continue;

      // Local gradient flatness check: skip sharp 1px lineart/text edges
      const rightIdx = (y * width + Math.min(width - 1, x + 1)) * 4;
      const downIdx = (Math.min(height - 1, y + 1) * width + x) * 4;
      const diff =
        Math.abs(r - data[rightIdx]) +
        Math.abs(g - data[rightIdx + 1]) +
        Math.abs(b - data[rightIdx + 2]) +
        Math.abs(r - data[downIdx]) +
        Math.abs(g - data[downIdx + 1]) +
        Math.abs(b - data[downIdx + 2]);
      if (diff > 95) continue;

      const lab = rgbToOkLab(r, g, b);
      if (isDecorativeWaste(lab)) continue;

      samples.push({
        r,
        g,
        b,
        lab,
        nx,
        ny,
      });
    }
  }

  // If flat-pixel sampling was too strict (e.g. very fine hair streaks), relax gradient filter
  if (samples.length < 6) {
    for (let y = y0; y <= y1; y += Math.max(1, step)) {
      const ny = y / height;
      for (let x = x0; x <= x1; x += Math.max(1, step)) {
        const nx = x / width;
        if (isPointInIgnoredRegions(nx, ny, ignoredRegions)) continue;
        const idx = (y * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (isBackgroundPixel(r, g, b, a, bg, 0.06)) continue;
        const lab = rgbToOkLab(r, g, b);
        if (isDecorativeWaste(lab)) continue;
        samples.push({ r, g, b, lab, nx, ny });
      }
    }
  }

  // If AI gave hint colors, lightly prefer samples close to the AI's hue family when region contains adjacent parts
  let filteredSamples = samples;
  if (aiLabs.length > 0 && samples.length > 24) {
    const nearAi = samples.filter((s) =>
      aiLabs.some((al) => okLabDistance(s.lab, al) < 0.24),
    );
    if (nearAi.length >= Math.max(8, samples.length * 0.22)) {
      filteredSamples = nearAi;
    }
  }

  if (filteredSamples.length > 0) {
    const clustered = clusterLabSamples(filteredSamples, maxColors, 0.06);
    if (clustered.length > 0) {
      // Ensure any confirmed near-background explicit swatch point (e.g. pure white circle) isn't pruned
      const mergedResult = [...clustered];
      for (const exp of explicitPointSamples) {
        if (mergedResult.length >= maxColors) break;
        const expIsBg = isBackgroundPixel(exp.r, exp.g, exp.b, 255, bg, 0.06);
        if (!expIsBg) continue;
        const alreadyPresent = mergedResult.some(
          (c) => okLabDistance(rgbToOkLab(c.r, c.g, c.b), exp.lab) < 0.06,
        );
        if (!alreadyPresent) {
          mergedResult.push({
            hex: rgbToHex(exp.r, exp.g, exp.b),
            r: exp.r,
            g: exp.g,
            b: exp.b,
            lightness: exp.lab.L,
            point: { x: exp.nx, y: exp.ny },
            weight: 0.3,
            role: 'highlight',
            ...(exp.label ? { label: exp.label } : {}),
          });
        }
      }
      return mergedResult.sort((a, b) => a.lightness - b.lightness);
    }
  }

  // Ultimate fallback: use AI-provided hexes so we never drop a part
  const fallback: SampledColor[] = [];
  for (let i = 0; i < Math.min(maxColors, aiFallbackHexes.length); i++) {
    const hex = aiFallbackHexes[i];
    const rgb = hexToRgb(hex);
    const lab = rgbToOkLab(rgb.r, rgb.g, rgb.b);
    const matchingPt = samplePoints[i] ?? samplePoints[0];
    const cleanLabel = matchingPt?.label?.trim() || undefined;
    fallback.push({
      hex: rgbToHex(rgb.r, rgb.g, rgb.b),
      r: rgb.r,
      g: rgb.g,
      b: rgb.b,
      lightness: lab.L,
      point: matchingPt
        ? { x: clamp01(matchingPt.x), y: clamp01(matchingPt.y) }
        : {
            x: clamp01(region.x + region.width / 2),
            y: clamp01(region.y + region.height / 2),
          },
      weight: 1 / Math.max(1, aiFallbackHexes.length),
      role: 'base',
      ...(cleanLabel ? { label: cleanLabel } : {}),
    });
  }
  return fallback.some((c) => Boolean(c.label))
    ? fallback
    : fallback.sort((a, b) => a.lightness - b.lightness);
}

/**
 * Heuristic detector for obvious non-character decorative banners at the extreme top/bottom
 * edges (e.g., scalloped title bars or watermark footers common in Chinese color cards).
 */
export function detectEdgeWasteRegions(
  imageData: ImageData,
  bg: BackgroundProfile,
): IgnoredRegion[] {
  const { width, height, data } = imageData;
  const ignored: IgnoredRegion[] = [];

  // Check if the top strip (0..14% height) is separated from the main character by a near-empty horizontal gap
  const rowDensity = new Float32Array(height);
  const stepX = Math.max(1, Math.floor(width / 120));
  for (let y = 0; y < height; y++) {
    let fg = 0;
    let total = 0;
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      total += 1;
      if (!isBackgroundPixel(data[idx], data[idx + 1], data[idx + 2], data[idx + 3], bg, 0.07)) {
        fg += 1;
      }
    }
    rowDensity[y] = total > 0 ? fg / total : 0;
  }

  // Look for a top header band separated by a clean gap around y in [6%..24%]
  const topActive = rowDensity.slice(0, Math.floor(height * 0.14)).some((d) => d > 0.18);
  if (topActive) {
    let gapStart = -1;
    let gapEnd = -1;
    for (let y = Math.floor(height * 0.05); y < Math.floor(height * 0.25); y++) {
      if (rowDensity[y] < 0.025) {
        if (gapStart === -1) gapStart = y;
        gapEnd = y;
      } else if (gapStart !== -1 && gapEnd - gapStart >= Math.max(4, height * 0.015)) {
        break;
      } else {
        gapStart = -1;
        gapEnd = -1;
      }
    }
    if (gapStart !== -1 && gapEnd - gapStart >= Math.max(4, height * 0.015)) {
      const bottomNorm = gapStart / height;
      const sample = samplePixelPatch(imageData, { x: 0.5, y: bottomNorm * 0.45 }, 3);
      ignored.push({
        id: 'waste_top_banner',
        kind: 'border',
        reason: '顶部装饰栏/标题框（非角色设定色）',
        region: { x: 0, y: 0, width: 1, height: clamp01(bottomNorm) },
        sampleHex: sample.hex,
      });
    }
  }

  // Detect semi-transparent / desaturated watermark text bands across the image using high horizontal stroke oscillation
  const bandHeight = Math.max(12, Math.floor(height * 0.045));
  for (let by = Math.floor(height * 0.15); by < Math.floor(height * 0.92); by += bandHeight) {
    let highFreqNeutral = 0;
    let sampleTotal = 0;
    let minX = width;
    let maxX = 0;
    for (let y = by; y < Math.min(height - 1, by + bandHeight); y += 2) {
      let transitions = 0;
      let prevBright = false;
      for (let x = Math.floor(width * 0.1); x < Math.floor(width * 0.9); x += 2) {
        const idx = (y * width + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const lch = okLabToOkLch(rgbToOkLab(r, g, b));
        const isNeutralMid = lch.C < 0.032 && lch.L > 0.2 && lch.L < 0.82;
        if (isNeutralMid !== prevBright) {
          transitions += 1;
          prevBright = isNeutralMid;
        }
        if (isNeutralMid) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      sampleTotal += 1;
      if (transitions > 28) {
        highFreqNeutral += 1;
      }
    }
    if (sampleTotal > 0 && highFreqNeutral / sampleTotal > 0.55 && maxX > minX + width * 0.2) {
      const existingText = ignored.find(
        (r) =>
          r.kind === 'text' &&
          Math.abs(r.region.y + r.region.height - by / height) < 0.06,
      );
      if (existingText) {
        const mergedEnd = clamp01((by + bandHeight) / height);
        const idxExisting = ignored.indexOf(existingText);
        ignored[idxExisting] = {
          ...existingText,
          region: {
            x: Math.min(existingText.region.x, minX / width),
            y: existingText.region.y,
            width: Math.max(
              existingText.region.x + existingText.region.width,
              maxX / width,
            ) - Math.min(existingText.region.x, minX / width),
            height: mergedEnd - existingText.region.y,
          },
        };
      } else {
        ignored.push({
          id: `waste_text_${by}`,
          kind: 'text',
          reason: '疑似说明文字/水印叠层（低饱和高频笔划）',
          region: {
            x: clamp01(minX / width),
            y: clamp01(by / height),
            width: clamp01((maxX - minX) / width),
            height: clamp01(bandHeight / height),
          },
          sampleHex: '#7A7876',
        });
      }
    }
  }

  return ignored;
}
