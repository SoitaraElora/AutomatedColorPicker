import type {
  GradientMapConfig,
  NormalizedPoint,
  PsdLayerNode,
  SampledColor,
} from '../types.ts';
import type { StudioSnapshot } from '../../state/useStudioHistory.ts';
import { synthesizeGradientMapFromColors } from './gradient.ts';

export interface PinColorAdjustmentInput {
  readonly partId: string;
  readonly colorIndex: number;
  readonly oldHex: string;
  readonly nextPoint: NormalizedPoint;
  readonly nextHex: string;
  readonly nextRgb: { readonly r: number; readonly g: number; readonly b: number };
  readonly nextLightness: number;
}

/**
 * Counts how many active PSD layers currently reference either this ColorPart (`sourcePartId`)
 * or directly use `oldHex` in any gradient stop.
 */
export function countLayersUsingPartColor(
  gradientMaps: Record<string, GradientMapConfig>,
  partId: string,
  oldHex: string,
): number {
  const targetHex = oldHex.toUpperCase();
  let count = 0;
  for (const gm of Object.values(gradientMaps)) {
    if (gm.sourcePartId === partId) {
      count += 1;
    } else if (gm.stops.some((s) => s.hex.toUpperCase() === targetHex)) {
      count += 1;
    }
  }
  return count;
}

function reassignColorRoles(colors: readonly SampledColor[]): SampledColor[] {
  const hasCustomLabels = colors.some((c) => Boolean(c.label?.trim()));
  const ordered = hasCustomLabels
    ? [...colors]
    : [...colors].sort((a, b) => a.lightness - b.lightness);
  const byLightness = ordered
    .map((c, idx) => ({ idx, L: c.lightness }))
    .sort((a, b) => a.L - b.L);
  const roleMap = new Map<number, SampledColor['role']>();
  byLightness.forEach((entry, rank) => {
    roleMap.set(
      entry.idx,
      byLightness.length === 1
        ? 'base'
        : rank === 0
          ? 'shadow'
          : rank === byLightness.length - 1
            ? 'highlight'
            : 'base',
    );
  });
  return ordered.map((c, idx) => ({
    ...c,
    role: roleMap.get(idx) ?? 'base',
  }));
}

/**
 * Atomically updates a single sampled color circle on a ColorPart AND synchronizes every
 * PSD layer GradientMapConfig that already uses this part (`sourcePartId === partId`) or
 * directly references `oldHex` in its gradient stops.
 * Designed to run inside a single `useStudioHistory.applyEdit` step so Undo/Redo restores
 * both the color card pin AND every synchronized PSD layer together.
 */
export function applyPartColorAdjustmentToSnapshot(
  prev: StudioSnapshot,
  adjustment: PinColorAdjustmentInput,
  psdLayers: readonly PsdLayerNode[],
  autoRange: boolean,
): { readonly nextSnapshot: StudioSnapshot; readonly syncedLayerCount: number } {
  const targetPart = prev.parts.find((p) => p.id === adjustment.partId);
  if (!targetPart) {
    return { nextSnapshot: prev, syncedLayerCount: 0 };
  }

  const safeIdx = Math.max(0, Math.min(targetPart.colors.length - 1, adjustment.colorIndex));
  const oldHexUpper = (targetPart.colors[safeIdx]?.hex ?? adjustment.oldHex).toUpperCase();
  const nextHexUpper = adjustment.nextHex.toUpperCase();
  const prevMidIdx = Math.floor(targetPart.colors.length / 2);

  // 1. Update the exact color circle (preserving custom label & semantic order if labeled)
  const updatedRawColors: SampledColor[] = targetPart.colors.map((c, idx) =>
    idx === safeIdx
      ? {
          ...c,
          hex: nextHexUpper,
          r: adjustment.nextRgb.r,
          g: adjustment.nextRgb.g,
          b: adjustment.nextRgb.b,
          lightness: adjustment.nextLightness,
          point: adjustment.nextPoint,
        }
      : c,
  );
  const sortedColors = reassignColorRoles(updatedRawColors);

  // Keep part.anchor synced if the adjusted circle was the single/primary anchor color
  const shouldMoveAnchor =
    targetPart.colors.length <= 1 ||
    safeIdx === prevMidIdx ||
    !targetPart.colors[safeIdx]?.point;
  const nextAnchor = shouldMoveAnchor ? adjustment.nextPoint : targetPart.anchor;

  const nextParts = prev.parts.map((p) =>
    p.id === targetPart.id
      ? {
          ...p,
          anchor: nextAnchor,
          colors: sortedColors,
        }
      : p,
  );

  // 2. Synchronize every PSD layer that already used this ColorPart or exact color
  const layerMap = new Map(psdLayers.map((l) => [l.id, l]));
  const nextGradientMaps: Record<string, GradientMapConfig> = { ...prev.gradientMaps };
  let syncedLayerCount = 0;

  for (const [layerId, gm] of Object.entries(prev.gradientMaps)) {
    if (gm.sourcePartId === targetPart.id) {
      const targetLayer = layerMap.get(layerId);
      const resynthesized = synthesizeGradientMapFromColors(sortedColors, {
        style: gm.presetStyle ?? 'natural',
        sourcePartId: targetPart.id,
        existingStrength: gm.strength,
        targetLuminance: autoRange ? targetLayer?.luminanceStats : undefined,
      });
      nextGradientMaps[layerId] = {
        ...resynthesized,
        enabled: gm.enabled,
        interpolation: gm.interpolation,
        grayscaleMode: gm.grayscaleMode,
        preserveLuminance: gm.preserveLuminance,
      };
      syncedLayerCount += 1;
    } else if (gm.stops.some((s) => s.hex.toUpperCase() === oldHexUpper)) {
      nextGradientMaps[layerId] = {
        ...gm,
        stops: gm.stops.map((s) =>
          s.hex.toUpperCase() === oldHexUpper ? { ...s, hex: nextHexUpper } : s,
        ),
      };
      syncedLayerCount += 1;
    }
  }

  return {
    syncedLayerCount,
    nextSnapshot: {
      ...prev,
      parts: nextParts,
      gradientMaps: nextGradientMaps,
    },
  };
}

export interface PinColorDeletionInput {
  readonly partId: string;
  readonly colorIndex: number;
}

/**
 * Atomically deletes a single recognized color from a ColorPart (or removes the whole part
 * when it only has 1 color) and synchronizes any PSD layer bound via `sourcePartId`.
 * Runs inside a single Undo/Redo history edit so deleting via drag-to-trash is 100% reversible.
 */
export function applyPartColorDeletionToSnapshot(
  prev: StudioSnapshot,
  deletion: PinColorDeletionInput,
  psdLayers: readonly PsdLayerNode[],
  autoRange: boolean,
): {
  readonly nextSnapshot: StudioSnapshot;
  readonly deletedWholePart: boolean;
  readonly deletedHex: string;
  readonly partLabel: string;
  readonly syncedLayerCount: number;
} {
  const targetPart = prev.parts.find((p) => p.id === deletion.partId);
  if (!targetPart || targetPart.colors.length === 0) {
    return {
      nextSnapshot: prev,
      deletedWholePart: false,
      deletedHex: '',
      partLabel: targetPart?.label ?? '',
      syncedLayerCount: 0,
    };
  }

  const safeIdx = Math.max(0, Math.min(targetPart.colors.length - 1, deletion.colorIndex));
  const deletedHex = targetPart.colors[safeIdx]?.hex ?? '';

  // Case 1: Only 1 color in this part -> remove the whole recognized part cleanly
  if (targetPart.colors.length <= 1) {
    const nextParts = prev.parts.filter((p) => p.id !== targetPart.id);
    const nextGradientMaps: Record<string, GradientMapConfig> = { ...prev.gradientMaps };
    for (const [layerId, gm] of Object.entries(prev.gradientMaps)) {
      if (gm.sourcePartId === targetPart.id) {
        nextGradientMaps[layerId] = { ...gm, sourcePartId: undefined };
      }
    }
    return {
      deletedWholePart: true,
      deletedHex,
      partLabel: targetPart.label,
      syncedLayerCount: 0,
      nextSnapshot: {
        ...prev,
        parts: nextParts,
        gradientMaps: nextGradientMaps,
      },
    };
  }

  // Case 2: Multi-color part -> remove only that sampled color & re-sync layers bound to this part
  const remainingRaw = targetPart.colors.filter((_, idx) => idx !== safeIdx);
  const sortedRemaining = reassignColorRoles(remainingRaw);
  const newMid = sortedRemaining[Math.floor(sortedRemaining.length / 2)];
  const nextAnchor = newMid?.point ?? targetPart.anchor;

  const nextParts = prev.parts.map((p) =>
    p.id === targetPart.id
      ? {
          ...p,
          anchor: nextAnchor,
          colors: sortedRemaining,
        }
      : p,
  );

  const layerMap = new Map(psdLayers.map((l) => [l.id, l]));
  const nextGradientMaps: Record<string, GradientMapConfig> = { ...prev.gradientMaps };
  let syncedLayerCount = 0;

  for (const [layerId, gm] of Object.entries(prev.gradientMaps)) {
    if (gm.sourcePartId === targetPart.id) {
      const targetLayer = layerMap.get(layerId);
      const resynthesized = synthesizeGradientMapFromColors(sortedRemaining, {
        style: gm.presetStyle ?? 'natural',
        sourcePartId: targetPart.id,
        existingStrength: gm.strength,
        targetLuminance: autoRange ? targetLayer?.luminanceStats : undefined,
      });
      nextGradientMaps[layerId] = {
        ...resynthesized,
        enabled: gm.enabled,
        interpolation: gm.interpolation,
        grayscaleMode: gm.grayscaleMode,
        preserveLuminance: gm.preserveLuminance,
      };
      syncedLayerCount += 1;
    }
  }

  return {
    deletedWholePart: false,
    deletedHex,
    partLabel: targetPart.label,
    syncedLayerCount,
    nextSnapshot: {
      ...prev,
      parts: nextParts,
      gradientMaps: nextGradientMaps,
    },
  };
}
