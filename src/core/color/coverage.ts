import type {
  ColorPart,
  IgnoredRegion,
  MissingColorCluster,
  PartCategory,
  PsdLayerNode,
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
} from './oklab.ts';
import {
  detectEdgeWasteRegions,
  isBackgroundPixel,
  isPointInIgnoredRegions,
  type BackgroundProfile,
} from './sampler.ts';

interface SpatialColorBucket {
  count: number;
  sumR: number;
  sumG: number;
  sumB: number;
  sumNx: number;
  sumNy: number;
  minNx: number;
  maxNx: number;
  minNy: number;
  maxNy: number;
  lab: OkLabColor;
  hex: string;
}

/**
 * Scans the entire foreground of the color card to detect distinct color regions
 * (ignoring background & marked waste regions) so we can guarantee no important
 * color is omitted (anti-omission guard) AND power instant offline analysis.
 */
function scanForegroundBuckets(
  imageData: ImageData,
  bg: BackgroundProfile,
  ignoredRegions: readonly IgnoredRegion[],
): { readonly buckets: SpatialColorBucket[]; readonly totalFgPixels: number } {
  const { width, height, data } = imageData;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 28000)));
  const rawBins = new Map<string, SpatialColorBucket>();
  let totalFgPixels = 0;

  for (let y = 1; y < height - 1; y += step) {
    const ny = y / height;
    for (let x = 1; x < width - 1; x += step) {
      const nx = x / width;
      if (isPointInIgnoredRegions(nx, ny, ignoredRegions)) continue;

      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const a = data[idx + 3];
      if (isBackgroundPixel(r, g, b, a, bg, 0.08)) continue;

      // Skip 1px high-contrast edge/anti-aliasing pixels
      const rIdx = (y * width + x + 1) * 4;
      const dIdx = ((y + 1) * width + x) * 4;
      const edgeDiff =
        Math.abs(r - data[rIdx]) +
        Math.abs(g - data[rIdx + 1]) +
        Math.abs(b - data[rIdx + 2]) +
        Math.abs(r - data[dIdx]) +
        Math.abs(g - data[dIdx + 1]) +
        Math.abs(b - data[dIdx + 2]);
      if (edgeDiff > 85) continue;

      totalFgPixels += 1;
      // Quantize in 5-bit per channel for fast initial bucketing
      const key = `${r >> 3}_${g >> 3}_${b >> 3}`;
      const existing = rawBins.get(key);
      if (existing) {
        existing.count += 1;
        existing.sumR += r;
        existing.sumG += g;
        existing.sumB += b;
        existing.sumNx += nx;
        existing.sumNy += ny;
        if (nx < existing.minNx) existing.minNx = nx;
        if (nx > existing.maxNx) existing.maxNx = nx;
        if (ny < existing.minNy) existing.minNy = ny;
        if (ny > existing.maxNy) existing.maxNy = ny;
      } else {
        rawBins.set(key, {
          count: 1,
          sumR: r,
          sumG: g,
          sumB: b,
          sumNx: nx,
          sumNy: ny,
          minNx: nx,
          maxNx: nx,
          minNy: ny,
          maxNy: ny,
          lab: rgbToOkLab(r, g, b),
          hex: rgbToHex(r, g, b),
        });
      }
    }
  }

  // Finalize average color per bin and sort by pixel area descending
  const finalized: SpatialColorBucket[] = [];
  for (const bin of rawBins.values()) {
    const ar = Math.round(bin.sumR / bin.count);
    const ag = Math.round(bin.sumG / bin.count);
    const ab = Math.round(bin.sumB / bin.count);
    finalized.push({
      ...bin,
      lab: rgbToOkLab(ar, ag, ab),
      hex: rgbToHex(ar, ag, ab),
    });
  }
  finalized.sort((a, b) => b.count - a.count);

  // Merge perceptually similar bins (OKLab DeltaE < 0.085)
  const merged: SpatialColorBucket[] = [];
  for (const bin of finalized) {
    const target = merged.find((m) => okLabDistance(m.lab, bin.lab) < 0.085);
    if (target) {
      target.count += bin.count;
      target.sumR += bin.sumR;
      target.sumG += bin.sumG;
      target.sumB += bin.sumB;
      target.sumNx += bin.sumNx;
      target.sumNy += bin.sumNy;
      target.minNx = Math.min(target.minNx, bin.minNx);
      target.maxNx = Math.max(target.maxNx, bin.maxNx);
      target.minNy = Math.min(target.minNy, bin.minNy);
      target.maxNy = Math.max(target.maxNy, bin.maxNy);
    } else {
      merged.push({ ...bin });
    }
  }

  return { buckets: merged, totalFgPixels };
}

function guessCategoryFromColorAndPosition(
  lab: OkLabColor,
  minNy: number,
  avgNy: number,
  areaRatio: number,
): { category: PartCategory; subPart: string; label: string } {
  const lch = okLabToOkLch(lab);
  const hueDeg = ((lch.h * 180) / Math.PI + 360) % 360;

  // Skin-tone zone in OKLCH: light warm peach/beige (L 0.70..0.96, C 0.015..0.11, hue 20..80 deg)
  if (lch.L > 0.7 && lch.L < 0.96 && lch.C > 0.015 && lch.C < 0.11 && hueDeg >= 20 && hueDeg <= 80) {
    return { category: 'body', subPart: '皮肤', label: '皮肤底色' };
  }

  // Vivid small accent color -> eyes (around face band) or headpiece / ruby gem
  if (lch.C > 0.11 && areaRatio < 0.08) {
    if (avgNy >= 0.42 && avgNy <= 0.58 && (hueDeg >= 180 && hueDeg <= 290)) {
      return { category: 'body', subPart: '眼睛', label: '眼睛/瞳色' };
    }
    if (minNy < 0.34) {
      return { category: 'hair', subPart: '挑染', label: '发部挑染/亮色' };
    }
    return { category: 'accessory', subPart: '宝石/金属', label: '饰品/宝石点缀' };
  }

  // Long hair & bangs start high near the head crown (minNy < 0.37) even if long hair reaches low
  if (minNy < 0.37) {
    if (areaRatio < 0.05 && lch.C > 0.09) {
      return { category: 'accessory', subPart: '头饰/发饰', label: '头饰/发饰色' };
    }
    if (lch.L < 0.35) {
      return { category: 'hair', subPart: '后发', label: '深发色（后发）' };
    }
    return { category: 'hair', subPart: '前发', label: '主发色（前发）' };
  }

  // Mid/lower regions (starting below shoulder line) -> Clothing or Accessories
  if (areaRatio >= 0.04) {
    if (lch.L < 0.32) {
      return { category: 'clothing', subPart: '上衣/主体', label: '服饰深色主体' };
    }
    return { category: 'clothing', subPart: '内衬/辅色', label: '服饰辅色/花边' };
  }

  return { category: 'accessory', subPart: '蝴蝶结/丝带', label: '细节装饰色' };
}

/**
 * Anti-omission scanner: checks the entire foreground for significant colors
 * that are NOT within DeltaE threshold of any currently recognized ColorPart.
 */
export function scanMissingColors(
  imageData: ImageData,
  parts: readonly ColorPart[],
  bg: BackgroundProfile,
  ignoredRegions: readonly IgnoredRegion[],
  deltaEThreshold = 0.095,
  wasteColorHexes: readonly string[] = [],
): MissingColorCluster[] {
  const { buckets, totalFgPixels } = scanForegroundBuckets(imageData, bg, ignoredRegions);
  if (totalFgPixels === 0) return [];

  const hasTextWaste = ignoredRegions.some((ig) => ig.kind === 'text' || ig.kind === 'watermark');

  const assignedLabs: OkLabColor[] = [];
  for (const part of parts) {
    for (const c of part.colors) {
      assignedLabs.push(rgbToOkLab(c.r, c.g, c.b));
    }
  }

  const wasteLabs: OkLabColor[] = [];
  for (const raw of wasteColorHexes) {
    const trimmed = raw.trim();
    if (!/^#?[0-9a-fA-F]{6}$/.test(trimmed)) continue;
    const rgb = hexToRgb(trimmed);
    wasteLabs.push(rgbToOkLab(rgb.r, rgb.g, rgb.b));
  }

  const missing: MissingColorCluster[] = [];
  for (const bucket of buckets) {
    const areaRatio = bucket.count / totalFgPixels;
    // Catch even small highlights / eye colors / gems down to 0.65% of foreground!
    if (areaRatio < 0.0065) continue;

    // Ignore near-pure neutral outline black/paper white and low-chroma semi-transparent text halos
    const lch = okLabToOkLch(bucket.lab);
    if (lch.L > 0.965 && lch.C < 0.015) continue;
    if (lch.L < 0.12 && lch.C < 0.015 && areaRatio < 0.025) continue;
    if (hasTextWaste && lch.C < 0.022 && lch.L > 0.25 && lch.L < 0.8 && areaRatio < 0.02) continue;

    const alreadyCovered = assignedLabs.some(
      (al) => okLabDistance(al, bucket.lab) < deltaEThreshold,
    );
    if (alreadyCovered) continue;

    // Skip uniform decorative swatch-border / text ink colors explicitly flagged by VLM
    if (wasteLabs.some((wl) => okLabDistance(wl, bucket.lab) < 0.095)) {
      continue;
    }

    const avgNx = clamp01(bucket.sumNx / bucket.count);
    const avgNy = clamp01(bucket.sumNy / bucket.count);
    const guess = guessCategoryFromColorAndPosition(bucket.lab, bucket.minNy, avgNy, areaRatio);
    const rgb = hexToRgb(bucket.hex);

    missing.push({
      id: `missing_${bucket.hex.slice(1)}_${missing.length + 1}`,
      hex: bucket.hex,
      r: rgb.r,
      g: rgb.g,
      b: rgb.b,
      lightness: bucket.lab.L,
      areaRatio,
      anchor: { x: avgNx, y: avgNy },
      region: {
        x: clamp01(bucket.minNx),
        y: clamp01(bucket.minNy),
        width: clamp01(Math.max(0.05, bucket.maxNx - bucket.minNx)),
        height: clamp01(Math.max(0.05, bucket.maxNy - bucket.minNy)),
      },
      suggestedCategory: guess.category,
      suggestedLabel: guess.label,
    });

    if (missing.length >= 10) break;
  }

  return missing;
}

/**
 * Bilingual keyword scoring table for automatically pairing recognized color parts
 * with PSD layer names (Chinese / Japanese / English naming conventions).
 */
const LAYER_KEYWORD_MAP: Record<string, readonly string[]> = {
  前发: ['前发', '刘海', '瀏海', 'front hair', 'bang', 'bangs', '前髪', '头发前'],
  后发: ['后发', '後髮', '长发', '披发', 'back hair', 'rear hair', '後ろ髪', '马尾', '双马尾'],
  挑染: ['挑染', '内染', '渐变', '发尾', 'streak', 'highlight', 'mesh', 'メッシュ', '高光'],
  头发: ['头发', '头髮', '发', 'hair', '髪'],
  皮肤: ['皮肤', '肤色', '脸', '身体', '手', 'skin', 'face', 'body', '肌'],
  眼睛: ['眼', '瞳', '虹膜', 'eye', 'iris', 'pupil', '目'],
  '腮红/唇色': ['腮红', '唇', '嘴', 'blush', 'cheek', 'lip', 'mouth'],
  '上衣/主体': ['衣服', '上衣', '外套', '礼服', '连衣裙', '服饰', 'cloth', 'dress', 'shirt', 'top', 'outfit', '服'],
  '裙摆/下装': ['裙', '下装', '裤', 'skirt', 'bottom', 'dress'],
  '内衬/辅色': ['内衬', '衬衫', '领', '袖', 'lining', 'collar', 'sleeve', '蕾丝', '花边', 'lace'],
  '头饰/发饰': ['头饰', '发饰', '蝴蝶', '发卡', '发夹', '帽', 'headpiece', 'hairpin', 'butterfly', 'hat', '耳'],
  '蝴蝶结/丝带': ['蝴蝶结', '丝带', '缎带', '领结', 'bow', 'ribbon', 'tie'],
  '宝石/金属': ['宝石', '金属', '首饰', '项链', '挂饰', '星星', 'gem', 'jewel', 'gold', 'star', 'crystal', '饰'],
  线稿: ['线稿', '勾线', '描线', 'line', 'lineart', 'ink', 'outline', '線画'],
};

function normalizeLayerName(name: string): string {
  return name.toLowerCase().replace(/[\s_\-/\\]+/g, '');
}

export function suggestPsdLayersForPart(
  part: Pick<ColorPart, 'category' | 'subPart' | 'label'>,
  layers: readonly PsdLayerNode[],
): string[] {
  const leafLayers = layers.filter((l) => !l.isGroup && l.hasPixels);
  if (leafLayers.length === 0) return [];

  const searchTerms = new Set<string>();
  const addTerms = (key: string) => {
    const kws = LAYER_KEYWORD_MAP[key];
    if (kws) {
      for (const kw of kws) searchTerms.add(kw.toLowerCase());
    }
  };

  addTerms(part.subPart);
  if (part.category === 'hair') addTerms('头发');
  if (part.category === 'clothing') addTerms('上衣/主体');
  if (part.category === 'accessory') {
    addTerms('头饰/发饰');
    addTerms('蝴蝶结/丝带');
    addTerms('宝石/金属');
  }

  // Also include tokens from part.label & subPart directly
  for (const raw of [part.subPart, part.label]) {
    for (const token of raw.split(/[/\s,，、·-]+/)) {
      if (token.trim().length >= 1) searchTerms.add(token.trim().toLowerCase());
    }
  }

  const scored: { id: string; score: number }[] = [];
  for (const layer of leafLayers) {
    const normName = normalizeLayerName(layer.name);
    const normPath = normalizeLayerName(layer.path);
    let score = 0;

    // Exact sub-part match gets top priority
    const subKws = LAYER_KEYWORD_MAP[part.subPart] ?? [];
    for (const kw of subKws) {
      const cleanKw = normalizeLayerName(kw);
      if (cleanKw && normName.includes(cleanKw)) score += 10;
      else if (cleanKw && normPath.includes(cleanKw)) score += 5;
    }

    // General terms
    for (const kw of searchTerms) {
      const cleanKw = normalizeLayerName(kw);
      if (!cleanKw || cleanKw.length < 1) continue;
      if (normName === cleanKw) score += 12;
      else if (normName.includes(cleanKw)) score += 4;
      else if (normPath.includes(cleanKw)) score += 2;
    }

    // Avoid pairing lineart to non-lineart parts
    const isLineLayer =
      normName.includes('线稿') || normName.includes('lineart') || normName.includes('線画');
    const isLinePart =
      part.subPart.includes('线稿') || part.label.includes('线稿');
    if (isLineLayer && !isLinePart) {
      score = 0;
    }

    if (score >= 4) {
      scored.push({ id: layer.id, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) return [];
  const topScore = scored[0].score;
  return scored
    .filter((s) => s.score >= Math.max(4, topScore * 0.65))
    .slice(0, 2)
    .map((s) => s.id);
}

/**
 * Full offline local analyzer (no API key needed):
 * 1. Detects background & obvious top/text waste regions.
 * 2. Scans foreground color clusters in OKLab + spatial position.
 * 3. Groups tonal siblings (same hue family + nearby position) into multi-stop ramps.
 * 4. Categorizes into 头发 / 身体 / 服饰 / 装饰, auto-matches PSD layers, and runs coverage guard!
 */
export function analyzeColorCardLocally(
  imageData: ImageData,
  bg: BackgroundProfile,
  psdLayers: readonly PsdLayerNode[],
): {
  readonly parts: ColorPart[];
  readonly ignoredRegions: IgnoredRegion[];
  readonly missingColors: MissingColorCluster[];
  readonly globalNotes: string;
} {
  const ignoredRegions = detectEdgeWasteRegions(imageData, bg);
  const { buckets, totalFgPixels } = scanForegroundBuckets(imageData, bg, ignoredRegions);

  // Filter significant foreground clusters (top 18 distinct colors)
  const significant = buckets.filter((b) => {
    const ratio = totalFgPixels > 0 ? b.count / totalFgPixels : 0;
    if (ratio < 0.01) return false;
    const lch = okLabToOkLch(b.lab);
    // Drop pure white background bleed
    if (lch.L > 0.96 && lch.C < 0.015) return false;
    return true;
  }).slice(0, 18);

  // Group into cohesive parts by spatial proximity + hue similarity
  interface PartGroup {
    category: PartCategory;
    subPart: string;
    label: string;
    buckets: SpatialColorBucket[];
  }

  const groups: PartGroup[] = [];
  for (const bucket of significant) {
    const avgNy = clamp01(bucket.sumNy / bucket.count);
    const ratio = totalFgPixels > 0 ? bucket.count / totalFgPixels : 0;
    const guess = guessCategoryFromColorAndPosition(bucket.lab, bucket.minNy, avgNy, ratio);
    const lch = okLabToOkLch(bucket.lab);

    // Check if it belongs to an existing group with similar hue & compatible category
    const match = groups.find((g) => {
      if (g.category !== guess.category) return false;
      const rep = g.buckets[0];
      const repLch = okLabToOkLch(rep.lab);
      const hueDiff = Math.abs(Math.atan2(Math.sin(lch.h - repLch.h), Math.cos(lch.h - repLch.h)));
      const bothLowChroma = lch.C < 0.04 && repLch.C < 0.04;
      const similarHue = hueDiff < 0.55 || bothLowChroma;
      const repNy = rep.sumNy / rep.count;
      return similarHue && Math.abs(repNy - avgNy) < 0.25 && g.buckets.length < 4;
    });

    if (match) {
      match.buckets.push(bucket);
    } else if (groups.length < 9) {
      groups.push({
        category: guess.category,
        subPart: guess.subPart,
        label: guess.label,
        buckets: [bucket],
      });
    }
  }

  // Refine subPart labels if multiple hair / clothing groups exist
  let hairIdx = 0;
  let clothIdx = 0;
  const parts: ColorPart[] = groups.map((g, index) => {
    let subPart = g.subPart;
    let label = g.label;
    if (g.category === 'hair') {
      const hairSub = ['前发', '后发', '挑染', '发丝阴影'];
      subPart = hairSub[hairIdx % hairSub.length];
      label = hairIdx === 0 ? '主发色（前发）' : hairIdx === 1 ? '深发色（后发）' : `发部色块 ${hairIdx + 1}`;
      hairIdx += 1;
    } else if (g.category === 'clothing') {
      const clothSub = ['上衣/主体', '裙摆/下装', '内衬/辅色'];
      subPart = clothSub[clothIdx % clothSub.length];
      label = clothIdx === 0 ? '服饰主色' : clothIdx === 1 ? '服饰辅色/配饰' : `服饰色块 ${clothIdx + 1}`;
      clothIdx += 1;
    }

    const totalGroupPx = g.buckets.reduce((acc, b) => acc + b.count, 0) || 1;
    const sortedColors: SampledColor[] = g.buckets
      .map((b) => {
        const rgb = hexToRgb(b.hex);
        return {
          hex: b.hex,
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          lightness: b.lab.L,
          point: {
            x: clamp01(b.sumNx / b.count),
            y: clamp01(b.sumNy / b.count),
          },
          weight: b.count / totalGroupPx,
          role: 'base' as SampledColor['role'],
        };
      })
      .sort((a, b) => a.lightness - b.lightness)
      .map((c, idx, arr) => ({
        ...c,
        role:
          arr.length === 1
            ? 'base'
            : idx === 0
              ? 'shadow'
              : idx === arr.length - 1
                ? 'highlight'
                : 'base',
      }));

    const minNx = Math.min(...g.buckets.map((b) => b.minNx));
    const maxNx = Math.max(...g.buckets.map((b) => b.maxNx));
    const minNy = Math.min(...g.buckets.map((b) => b.minNy));
    const maxNy = Math.max(...g.buckets.map((b) => b.maxNy));
    const mainBucket = g.buckets[0];

    const draft = { category: g.category, subPart, label };
    const mappedLayerIds = suggestPsdLayersForPart(draft, psdLayers);

    return {
      id: `local_part_${index + 1}`,
      category: g.category,
      subPart,
      label,
      notes: '本地色域聚类识别（可点击色卡精准补采或配置 AI 接口获取语义备注）',
      region: {
        x: clamp01(minNx),
        y: clamp01(minNy),
        width: clamp01(Math.max(0.06, maxNx - minNx)),
        height: clamp01(Math.max(0.06, maxNy - minNy)),
      },
      anchor: {
        x: clamp01(mainBucket.sumNx / mainBucket.count),
        y: clamp01(mainBucket.sumNy / mainBucket.count),
      },
      colors: sortedColors,
      mappedLayerIds,
      confidence: 0.72,
      source: 'local',
    };
  });

  const missingColors = scanMissingColors(imageData, parts, bg, ignoredRegions, 0.095);

  return {
    parts,
    ignoredRegions,
    missingColors,
    globalNotes:
      '当前为本地离线 OKLab 识色模式（零 API 费用）。配置通用视觉 AI 接口后，可自动读懂色卡上的手写/印刷文字备注、精确区分前发/后发/挑染与复杂饰品，并更精准屏蔽废色字样。',
  };
}
