import {
  CATEGORY_METADATA,
  type ColorPart,
  type LayerSemanticTag,
  type PartCategory,
  type SampledColor,
} from '../types.ts';
import { tokenizeLayerName } from './layerSemantics.ts';

export interface DynamicColorCardPurpose {
  readonly id: string;
  readonly partId: string;
  readonly colorIndex?: number;
  readonly colorLabel?: string;
  readonly category: PartCategory;
  readonly subPart: string;
  readonly slotIndex?: number;
  readonly label: string;
  readonly displayText: string;
  readonly hex: string;
  readonly colorsCount: number;
  readonly isSingleDot: boolean;
}

const CHINESE_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function extractNumberSlot(text: string): number | undefined {
  const normalized = text
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  const numMatch = normalized.match(/(\d{1,2})\s*$/);
  if (numMatch) {
    const n = Number.parseInt(numMatch[1], 10);
    if (n >= 1 && n <= 20) return n;
  }
  const cnMatch = normalized.match(/([一二三四五六七八九十])\s*$/);
  if (cnMatch && cnMatch[1] in CHINESE_NUM_MAP) {
    return CHINESE_NUM_MAP[cnMatch[1]];
  }
  return undefined;
}

/**
 * Builds live, selectable Layer Purpose options directly from the current Color Card's
 * recognized/renamed parts AND individually named color dots (e.g. 眼睛1·从上到下, 眼睛1·上/中/下,
 * 眼尾 and 眼角·眼尾/眼角, 衣服1~4, 挑染, etc.) so the right-side layer panel always mirrors
 * the color card's latest names for effortless matching & 1-click fill.
 */
export function buildDynamicPurposesFromParts(
  parts: readonly ColorPart[],
): DynamicColorCardPurpose[] {
  const out: DynamicColorCardPurpose[] = [];

  for (const part of parts) {
    const cleanPartLabel = part.label.trim() || part.subPart.trim() || '未命名部位';
    const cleanSubPart = part.subPart.trim() || cleanPartLabel;
    const slotIndex = extractNumberSlot(cleanPartLabel) ?? extractNumberSlot(cleanSubPart);
    const mainHex = part.colors[Math.floor(part.colors.length / 2)]?.hex ?? '#888888';

    const showSubSuffix =
      cleanSubPart &&
      cleanSubPart !== cleanPartLabel &&
      !cleanPartLabel.includes(cleanSubPart);

    out.push({
      id: `part:${part.id}`,
      partId: part.id,
      category: part.category,
      subPart: cleanSubPart,
      slotIndex,
      label: cleanPartLabel,
      displayText: showSubSuffix ? `${cleanPartLabel} · ${cleanSubPart}` : cleanPartLabel,
      hex: mainHex,
      colorsCount: part.colors.length,
      isSingleDot: false,
    });

    // Also expose each individually named color dot (e.g. 上/中/下, 底色/阴影1/阴影2, 眼尾/眼角)
    // so artists with separate PSD layers for sub-dots can tag & 1-click fill each dot directly!
    if (part.colors.length > 1) {
      const seenDotLabels = new Set<string>();
      part.colors.forEach((c, colorIndex) => {
        const dotLabel = c.label?.trim();
        if (!dotLabel || dotLabel === cleanPartLabel || seenDotLabels.has(dotLabel)) return;
        seenDotLabels.add(dotLabel);
        const combinedLabel = `${cleanPartLabel}·${dotLabel}`;
        out.push({
          id: `dot:${part.id}:${colorIndex}`,
          partId: part.id,
          colorIndex,
          colorLabel: dotLabel,
          category: part.category,
          subPart: dotLabel,
          slotIndex,
          label: combinedLabel,
          displayText: `${cleanPartLabel} · ${dotLabel}`,
          hex: c.hex,
          colorsCount: 1,
          isSingleDot: true,
        });
      });
    }
  }

  return out;
}

/**
 * Merges live color-card sub-parts, part labels, and named dot labels ahead of static category
 * defaults so every combobox `<datalist>` reflects the latest AI/manual color-card naming.
 */
export function collectDynamicSubPartSuggestions(
  parts: readonly ColorPart[],
  category: PartCategory,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const push = (val: string | undefined) => {
    const clean = val?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    result.push(clean);
  };

  // 1. Same-category live color-card names first (highest relevance)
  for (const p of parts) {
    if (p.category !== category) continue;
    push(p.label);
    push(p.subPart);
    for (const c of p.colors) {
      push(c.label);
      if (c.label?.trim() && p.label.trim() && c.label.trim() !== p.label.trim()) {
        push(`${p.label.trim()}·${c.label.trim()}`);
      }
    }
  }

  // 2. Other live color-card names (in case artist categorizes slightly differently)
  for (const p of parts) {
    if (p.category === category) continue;
    push(p.label);
    push(p.subPart);
    for (const c of p.colors) {
      push(c.label);
    }
  }

  // 3. Built-in defaults as convenient baseline suggestions
  for (const sp of CATEGORY_METADATA[category].subParts) {
    push(sp);
  }

  return result;
}

/**
 * Finds the best matching ColorPart on the current color card for a manually/AI-assigned
 * PSD layer tag so saving a layer purpose automatically wires up pairing for 1-click fill!
 */
export function findMatchingPartForLayerTag(
  tag: LayerSemanticTag,
  parts: readonly ColorPart[],
): ColorPart | null {
  if (tag.role !== 'paint' || parts.length === 0) return null;

  const tagLabelNorm = tag.label.trim().toLowerCase();
  const tagSubNorm = tag.subPart.trim().toLowerCase();
  const tagTokens = tokenizeLayerName(`${tag.label} ${tag.subPart}`);

  let bestPart: ColorPart | null = null;
  let bestScore = 0;

  for (const part of parts) {
    let score = 0;
    const pLabelNorm = part.label.trim().toLowerCase();
    const pSubNorm = part.subPart.trim().toLowerCase();
    const pSlot = extractNumberSlot(part.label) ?? extractNumberSlot(part.subPart);

    if (part.category === tag.category) {
      score += 10;
    }

    // Exact part label match (e.g. tag.label === "眼睛1" or "眼睛1·上")
    if (tagLabelNorm && pLabelNorm && tagLabelNorm === pLabelNorm) {
      score += 40;
    } else if (
      tagLabelNorm &&
      pLabelNorm &&
      (tagLabelNorm.startsWith(`${pLabelNorm}·`) || tagLabelNorm.startsWith(`${pLabelNorm}-`))
    ) {
      score += 36;
    }

    // Exact subPart match (e.g. "眼尾与眼角", "从上到下", "睫毛")
    if (tagSubNorm && pSubNorm && tagSubNorm === pSubNorm) {
      score += 26;
    } else if (tagSubNorm && pLabelNorm && tagSubNorm === pLabelNorm) {
      score += 28;
    }

    // Exact match against any named individual color dot (e.g. 眼尾 / 眼角 / 上 / 中 / 下)
    const dotMatch = part.colors.some((c) => {
      const dl = c.label?.trim().toLowerCase();
      if (!dl) return false;
      return (
        dl === tagSubNorm ||
        dl === tagLabelNorm ||
        tagLabelNorm === `${pLabelNorm}·${dl}`
      );
    });
    if (dotMatch) {
      score += 24;
    }

    // Token overlap fallback
    const partTokenText = tokenizeLayerName(
      `${part.label} ${part.subPart} ${part.colors.map((c) => c.label ?? '').join(' ')}`,
    ).join(' ');
    for (const tok of tagTokens) {
      if (tok.length >= 1 && !/^\d+$/.test(tok) && partTokenText.includes(tok)) {
        score += 6;
      }
    }

    // Slot number alignment (e.g. 衣服-3 <-> 衣服3, 眼睛-1 <-> 眼睛1)
    if (tag.slotIndex !== undefined && pSlot !== undefined) {
      if (tag.slotIndex === pSlot) {
        score += 18;
      } else {
        score -= 20;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestPart = part;
    }
  }

  return bestScore >= 24 ? bestPart : null;
}

/**
 * Resolves which color(s) from a bound ColorPart should be used when 1-click applying
 * gradient maps to a specific PSD layer:
 * - If the layer's semantic tag explicitly targets ONE named dot inside a multi-color part
 *   (e.g. layer tagged `眼尾` or `眼尾 and 眼角·眼尾` or `眼睛1·上`), returns `[thatDot]`
 *   so the layer gets that exact single swatch cleanly instead of blending unrelated split colors!
 * - Otherwise returns all `part.colors` (whole ramp).
 */
export function resolvePartColorsForLayer(
  part: ColorPart,
  layerTag: LayerSemanticTag | undefined,
): readonly SampledColor[] {
  if (!layerTag || part.colors.length <= 1) {
    return part.colors;
  }

  const pLabelNorm = part.label.trim().toLowerCase();
  const tagLabelNorm = layerTag.label.trim().toLowerCase();
  const tagSubNorm = layerTag.subPart.trim().toLowerCase();

  // If tag matches the whole part label directly, apply the full ramp
  if (tagLabelNorm === pLabelNorm) {
    return part.colors;
  }

  const matched = part.colors.find((c) => {
    const dl = c.label?.trim().toLowerCase();
    if (!dl || dl === pLabelNorm) return false;
    return (
      tagLabelNorm === `${pLabelNorm}·${dl}` ||
      tagLabelNorm === dl ||
      (tagSubNorm === dl && tagSubNorm !== part.subPart.trim().toLowerCase())
    );
  });

  return matched ? [matched] : part.colors;
}
