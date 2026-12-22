import type { ColorPart, SampledColor } from '../types.ts';

export function getColorDotKey(partId: string, colorIndex: number): string {
  return `${partId}::${colorIndex}`;
}

/**
 * Resolves a human-friendly per-dot label without hardcoding everything into "主色/亮部/暗部":
 * 1. Explicit custom/AI label on the SampledColor (`c.label`) always wins (e.g. 上/中/下, 底色/阴影1/阴影2, 眼尾/眼角).
 * 2. Smart contextual hint from part label/subPart/notes when `c.label` is absent (e.g. `从上到下` -> 上/中/下,
 *    `底色+阴影` -> 底色/阴影1/阴影2, `眼尾 and 眼角` -> 眼尾/眼角).
 * 3. Neutral `色1 / 色2 / 色3` fallback so positional charts are never mislabeled as 亮部/暗部!
 */
export function resolveDotDisplayLabel(
  part: Pick<ColorPart, 'label' | 'subPart' | 'notes' | 'colors'>,
  color: SampledColor,
  slotIndex: number,
  totalSlots: number,
): string | null {
  const explicit = color.label?.trim();
  if (explicit) return explicit;
  if (totalSlots <= 1) return null;

  const contextText = `${part.label} ${part.subPart} ${part.notes}`;
  if (/从上到下|自上而下|上到下|上中下/.test(contextText)) {
    if (totalSlots === 2) return slotIndex === 0 ? '上' : '下';
    if (totalSlots === 3) return ['上', '中', '下'][slotIndex] ?? `色${slotIndex + 1}`;
    if (totalSlots === 4) return ['上', '中上', '中下', '下'][slotIndex] ?? `色${slotIndex + 1}`;
  }
  if (/从左到右|左到右/.test(contextText)) {
    if (totalSlots === 2) return slotIndex === 0 ? '左' : '右';
    if (totalSlots === 3) return ['左', '中', '右'][slotIndex] ?? `色${slotIndex + 1}`;
  }
  if (/底色/.test(contextText) && /阴影/.test(contextText)) {
    if (slotIndex === 0) return '底色';
    return totalSlots === 2 ? '阴影' : `阴影${slotIndex}`;
  }
  if (totalSlots === 2) {
    const splitMatch = part.label.match(/^(.+?)\s*(?:and|&|与|和|\/)\s*(.+)$/i);
    if (splitMatch) {
      return (slotIndex === 0 ? splitMatch[1] : splitMatch[2]).trim();
    }
  }
  return `色${slotIndex + 1}`;
}
