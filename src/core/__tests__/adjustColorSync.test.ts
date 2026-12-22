import { describe, expect, it } from 'vitest';
import {
  applyPartColorAdjustmentToSnapshot,
  applyPartColorDeletionToSnapshot,
  countLayersUsingPartColor,
} from '../color/adjustColorSync.ts';
import { synthesizeGradientMapFromColors } from '../color/gradient.ts';
import type { ColorPart, PsdLayerNode } from '../types.ts';
import {
  applyRedo,
  applyUndo,
  createInitialHistoryState,
  EMPTY_STUDIO_SNAPSHOT,
  pushHistorySnapshot,
  type StudioSnapshot,
} from '../../state/useStudioHistory.ts';

function makeLayer(id: string, name: string): PsdLayerNode {
  return {
    id,
    name,
    path: name,
    depth: 0,
    isGroup: false,
    hidden: false,
    effectiveVisible: true,
    opacity: 1,
    blendMode: 'normal',
    clipping: false,
    parentId: null,
    childIds: [],
    left: 0,
    top: 0,
    right: 400,
    bottom: 400,
    hasPixels: true,
    previewWidth: 100,
    previewHeight: 100,
    previewLeft: 0,
    previewTop: 0,
    luminanceStats: { p5: 0.5, p50: 0.72, p95: 0.94 },
  };
}

describe('applyPartColorAdjustmentToSnapshot: live layer sync + Undo/Redo atomicity', () => {
  it('updates part color & pin coordinate, syncs both sourcePartId and direct-hex layers, and cleanly supports Undo/Redo', () => {
    const hairPart: ColorPart = {
      id: 'part_hair',
      category: 'hair',
      subPart: '前发',
      label: '主发色（前发）',
      notes: '',
      region: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
      anchor: { x: 0.25, y: 0.25 },
      colors: [
        {
          hex: '#552A2D',
          r: 85,
          g: 42,
          b: 45,
          lightness: 0.33,
          point: { x: 0.2, y: 0.2 },
          weight: 0.35,
          role: 'shadow',
        },
        {
          hex: '#B84A5E',
          r: 184,
          g: 74,
          b: 94,
          lightness: 0.54,
          point: { x: 0.25, y: 0.25 },
          weight: 0.65,
          role: 'highlight',
        },
      ],
      mappedLayerIds: ['L_front'],
      confidence: 0.95,
      source: 'vlm',
    };

    const frontLayer = makeLayer('L_front', '前发');
    const ribbonLayer = makeLayer('L_ribbon', '蝴蝶结');
    const dressLayer = makeLayer('L_dress', '服饰主体');

    const frontMap = {
      ...synthesizeGradientMapFromColors(hairPart.colors, {
        style: 'cel',
        sourcePartId: 'part_hair',
        existingStrength: 0.85,
        targetLuminance: frontLayer.luminanceStats,
      }),
      interpolation: 'srgb' as const,
      preserveLuminance: true,
    };

    // Another layer that manually borrowed #B84A5E into one of its stops (without sourcePartId === 'part_hair')
    const ribbonMap = {
      enabled: true,
      stops: [
        { id: 's1', position: 0, hex: '#221820' },
        { id: 's2', position: 0.5, hex: '#B84A5E' },
        { id: 's3', position: 1, hex: '#FFEBF0' },
      ],
      interpolation: 'oklab' as const,
      grayscaleMode: 'luma709' as const,
      strength: 1,
      preserveLuminance: false,
    };

    // Unrelated layer that must stay untouched
    const dressMap = {
      enabled: true,
      stops: [
        { id: 'd1', position: 0, hex: '#10141A' },
        { id: 'd2', position: 1, hex: '#C8D8EE' },
      ],
      interpolation: 'oklab' as const,
      grayscaleMode: 'luma709' as const,
      strength: 1,
      preserveLuminance: false,
    };

    const initialSnapshot: StudioSnapshot = {
      ...EMPTY_STUDIO_SNAPSHOT,
      parts: [hairPart],
      gradientMaps: {
        L_front: frontMap,
        L_ribbon: ribbonMap,
        L_dress: dressMap,
      },
    };

    expect(countLayersUsingPartColor(initialSnapshot.gradientMaps, 'part_hair', '#B84A5E')).toBe(2);

    const history0 = createInitialHistoryState(initialSnapshot);

    const { nextSnapshot, syncedLayerCount } = applyPartColorAdjustmentToSnapshot(
      history0.present,
      {
        partId: 'part_hair',
        colorIndex: 1, // #B84A5E -> #38C8E0 (bright cyan)
        oldHex: '#B84A5E',
        nextPoint: { x: 0.62, y: 0.44 },
        nextHex: '#38C8E0',
        nextRgb: { r: 56, g: 200, b: 224 },
        nextLightness: 0.78,
      },
      [frontLayer, ribbonLayer, dressLayer],
      true,
    );

    expect(syncedLayerCount).toBe(2);

    // 1. Part color & point updated cleanly
    const updatedPart = nextSnapshot.parts[0];
    expect(updatedPart.colors.map((c) => c.hex)).toContain('#38C8E0');
    expect(updatedPart.colors.map((c) => c.hex)).not.toContain('#B84A5E');
    expect(updatedPart.anchor).toEqual({ x: 0.62, y: 0.44 });

    // 2. sourcePartId layer re-synthesized with #38C8E0 while preserving user's style, strength, interpolation, preserveLuminance, and Auto-Range
    const nextFrontMap = nextSnapshot.gradientMaps['L_front'];
    expect(nextFrontMap.stops.some((s) => s.hex === '#38C8E0')).toBe(true);
    expect(nextFrontMap.stops.some((s) => s.hex === '#B84A5E')).toBe(false);
    expect(nextFrontMap.strength).toBe(0.85);
    expect(nextFrontMap.interpolation).toBe('srgb');
    expect(nextFrontMap.preserveLuminance).toBe(true);
    expect(nextFrontMap.presetStyle).toBe('cel');
    expect(nextFrontMap.stops[0].position).toBeGreaterThanOrEqual(0.45); // Auto-Range anchored!

    // 3. Direct-hex layer synced #B84A5E -> #38C8E0
    expect(nextSnapshot.gradientMaps['L_ribbon'].stops[1].hex).toBe('#38C8E0');

    // 4. Unrelated layer untouched
    expect(nextSnapshot.gradientMaps['L_dress']).toBe(dressMap);

    // 5. Undo / Redo atomicity via studio history
    const history1 = pushHistorySnapshot(history0, '微调前发取色', nextSnapshot);
    const { next: afterUndo, undoneLabel } = applyUndo(history1);
    expect(undoneLabel).toBe('微调前发取色');
    expect(afterUndo.present.parts[0].colors.map((c) => c.hex)).toContain('#B84A5E');
    expect(afterUndo.present.parts[0].anchor).toEqual({ x: 0.25, y: 0.25 });
    expect(afterUndo.present.gradientMaps['L_front'].stops.some((s) => s.hex === '#B84A5E')).toBe(true);
    expect(afterUndo.present.gradientMaps['L_ribbon'].stops[1].hex).toBe('#B84A5E');

    const { next: afterRedo } = applyRedo(afterUndo);
    expect(afterRedo.present.parts[0].colors.map((c) => c.hex)).toContain('#38C8E0');
    expect(afterRedo.present.gradientMaps['L_front'].stops.some((s) => s.hex === '#38C8E0')).toBe(true);
    expect(afterRedo.present.gradientMaps['L_ribbon'].stops[1].hex).toBe('#38C8E0');
  });

  it('deletes a single color from a multi-color part (re-syncing layers) and deletes the whole part when only 1 color remains, with Undo support', () => {
    const hairPart: ColorPart = {
      id: 'part_hair',
      category: 'hair',
      subPart: '前发',
      label: '前发',
      notes: '',
      region: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
      anchor: { x: 0.25, y: 0.25 },
      colors: [
        { hex: '#552A2D', r: 85, g: 42, b: 45, lightness: 0.33, point: { x: 0.2, y: 0.2 }, weight: 0.5, role: 'shadow' },
        { hex: '#E88B9C', r: 232, g: 139, b: 156, lightness: 0.72, point: { x: 0.3, y: 0.2 }, weight: 0.5, role: 'highlight' },
      ],
      mappedLayerIds: ['L_front'],
      confidence: 0.9,
      source: 'vlm',
    };

    const frontLayer = makeLayer('L_front', '前发');
    const frontMap = synthesizeGradientMapFromColors(hairPart.colors, {
      style: 'natural',
      sourcePartId: 'part_hair',
      targetLuminance: frontLayer.luminanceStats,
    });

    const snap0: StudioSnapshot = {
      ...EMPTY_STUDIO_SNAPSHOT,
      parts: [hairPart],
      gradientMaps: { L_front: frontMap },
    };

    // Delete 1st color (#552A2D) -> 1 color (#E88B9C) remains and L_front re-syncs
    const del1 = applyPartColorDeletionToSnapshot(
      snap0,
      { partId: 'part_hair', colorIndex: 0 },
      [frontLayer],
      true,
    );
    expect(del1.deletedWholePart).toBe(false);
    expect(del1.deletedHex).toBe('#552A2D');
    expect(del1.syncedLayerCount).toBe(1);
    expect(del1.nextSnapshot.parts[0].colors.map((c) => c.hex)).toEqual(['#E88B9C']);
    expect(del1.nextSnapshot.gradientMaps['L_front'].stops.some((s) => s.hex === '#552A2D')).toBe(false);

    // Delete last remaining color (#E88B9C) -> removes whole part cleanly
    const del2 = applyPartColorDeletionToSnapshot(
      del1.nextSnapshot,
      { partId: 'part_hair', colorIndex: 0 },
      [frontLayer],
      true,
    );
    expect(del2.deletedWholePart).toBe(true);
    expect(del2.nextSnapshot.parts).toHaveLength(0);

    // Undo restores the deleted part cleanly
    const hist = pushHistorySnapshot(createInitialHistoryState(del1.nextSnapshot), '删除识别部位', del2.nextSnapshot);
    const { next: undone } = applyUndo(hist);
    expect(undone.present.parts).toHaveLength(1);
    expect(undone.present.parts[0].colors[0].hex).toBe('#E88B9C');
  });
});
