import { describe, expect, it } from 'vitest';
import { synthesizeGradientMapFromColors } from '../color/gradient.ts';
import {
  extractInitialLayerSemantics,
  isGenericLayerName,
  matchPartsToSemanticLayers,
  parseLayerSemanticsFromName,
  tokenizeLayerName,
} from '../psd/layerSemantics.ts';
import type { ColorPart, PsdLayerNode, SampledColor } from '../types.ts';
import { computePsdFingerprint } from '../../state/templateCache.ts';

function makeLayer(
  id: string,
  name: string,
  overrides?: Partial<PsdLayerNode>,
): PsdLayerNode {
  return {
    id,
    name,
    path: overrides?.path ?? name,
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
    ...overrides,
  };
}

function makePart(
  id: string,
  category: ColorPart['category'],
  subPart: string,
  label: string,
): ColorPart {
  return {
    id,
    category,
    subPart,
    label,
    notes: '',
    region: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    anchor: { x: 0.2, y: 0.2 },
    colors: [
      { hex: '#3C232A', r: 60, g: 35, b: 42, lightness: 0.25, weight: 0.3, role: 'shadow' },
      { hex: '#8F3C4E', r: 143, g: 60, b: 78, lightness: 0.48, weight: 0.5, role: 'base' },
      { hex: '#E69CAE', r: 230, g: 156, b: 174, lightness: 0.74, weight: 0.2, role: 'highlight' },
    ],
    mappedLayerIds: [],
    confidence: 0.9,
    source: 'vlm',
  };
}

describe('layerSemantics: fuzzy hyphen/dash parsing & protection', () => {
  it('normalizes ASCII hyphen, en-dash, em-dash, double em-dash, fullwidth hyphen, underscore, and fullwidth digits', () => {
    expect(tokenizeLayerName('头发-前')).toEqual(['头发', '前']);
    expect(tokenizeLayerName('头发—前')).toEqual(['头发', '前']);
    expect(tokenizeLayerName('头发——后')).toEqual(['头发', '后']);
    expect(tokenizeLayerName('头发－挑染')).toEqual(['头发', '挑染']);
    expect(tokenizeLayerName('配饰——２')).toEqual(['配饰', '2']);
    expect(tokenizeLayerName('服饰_０３')).toEqual(['服饰', '03']);
  });

  it('parses fuzzy-hyphen hair sub-parts accurately with 0 tokens', () => {
    const frontVariants = ['头发-前', '头发—前', '头发——前', '头发－前', '头发_前', '前-头发', '刘海'];
    for (const name of frontVariants) {
      const tag = parseLayerSemanticsFromName(makeLayer('L1', name));
      expect(tag, `Expected ${name} to match 前发`).not.toBeNull();
      expect(tag?.category).toBe('hair');
      expect(tag?.subPart).toBe('前发');
      expect(tag?.role).toBe('paint');
    }

    const backVariants = ['头发-后', '头发——后', '头发－后', '后发', '双马尾'];
    for (const name of backVariants) {
      const tag = parseLayerSemanticsFromName(makeLayer('L2', name));
      expect(tag?.category).toBe('hair');
      expect(tag?.subPart).toBe('后发');
      expect(tag?.role).toBe('paint');
    }

    const streakVariants = ['头发-挑染', '头发——挑染', '挂耳染', '发尾渐变'];
    for (const name of streakVariants) {
      const tag = parseLayerSemanticsFromName(makeLayer('L3', name));
      expect(tag?.category).toBe('hair');
      expect(tag?.subPart).toBe('挑染');
      expect(tag?.role).toBe('paint');
    }
  });

  it('extracts numbered slots from fuzzy-hyphen accessory/clothing names', () => {
    const acc1 = parseLayerSemanticsFromName(makeLayer('A1', '配饰-1'));
    expect(acc1?.category).toBe('accessory');
    expect(acc1?.slotIndex).toBe(1);
    expect(acc1?.label).toBe('配饰/装饰-1');

    const acc2 = parseLayerSemanticsFromName(makeLayer('A2', '配饰——２'));
    expect(acc2?.category).toBe('accessory');
    expect(acc2?.slotIndex).toBe(2);
    expect(acc2?.label).toBe('配饰/装饰-2');

    const cloth3 = parseLayerSemanticsFromName(makeLayer('C3', '服饰－3'));
    expect(cloth3?.category).toBe('clothing');
    expect(cloth3?.slotIndex).toBe(3);
  });

  it('flags generic Procreate/PS default layer names as untagged (null) and protects lineart/effect/background', () => {
    for (const generic of ['照片 3 副本 5', '照片 3 副本 2', '图层 12', 'Layer 7 copy 2', '未命名']) {
      expect(isGenericLayerName(generic)).toBe(true);
      expect(parseLayerSemanticsFromName(makeLayer('G1', generic))).toBeNull();
    }

    const lineart = parseLayerSemanticsFromName(makeLayer('L_line', '线稿'));
    expect(lineart?.role).toBe('lineart');

    const bg = parseLayerSemanticsFromName(makeLayer('L_bg', '纯色背景'));
    expect(bg?.role).toBe('background');

    const screenFx = parseLayerSemanticsFromName(
      makeLayer('L_fx', '照片 3 副本 9', { blendMode: 'screen' }),
    );
    expect(screenFx?.role).toBe('effect');
  });
});

describe('matchPartsToSemanticLayers: slot-aware pairing & safety guard', () => {
  it('matches numbered accessories accurately and skips lineart, effect, background, and untagged generic layers', () => {
    const layers: PsdLayerNode[] = [
      makeLayer('L_bg', '背景底色'),
      makeLayer('L_back', '头发——后'),
      makeLayer('L_front', '头发-前'),
      makeLayer('L_acc1', '配饰-1'),
      makeLayer('L_acc2', '配饰——2'),
      makeLayer('L_generic', '照片 3 副本 5'),
      makeLayer('L_glow', '照片 3 副本 8', { blendMode: 'screen' }),
      makeLayer('L_line', '线稿', { blendMode: 'multiply' }),
    ];

    const tags = extractInitialLayerSemantics(layers);
    expect(tags['L_generic']).toBeUndefined();
    expect(tags['L_line']?.role).toBe('lineart');
    expect(tags['L_glow']?.role).toBe('effect');
    expect(tags['L_bg']?.role).toBe('background');

    const parts: ColorPart[] = [
      makePart('p_front', 'hair', '前发', '前发主色'),
      makePart('p_back', 'hair', '后发', '后发主色'),
      makePart('p_acc1', 'accessory', '配饰/装饰', '配饰 1 蝴蝶结'),
      makePart('p_acc2', 'accessory', '配饰/装饰', '配饰 2 发卡'),
      makePart('p_line', 'other', '线稿', '线稿颜色要求'),
      makePart('p_skin', 'body', '皮肤', '皮肤底色'),
    ];

    const pairs = matchPartsToSemanticLayers(parts, layers, tags);

    expect(pairs.get('p_front')).toEqual(['L_front']);
    expect(pairs.get('p_back')).toEqual(['L_back']);
    expect(pairs.get('p_acc1')).toEqual(['L_acc1']);
    expect(pairs.get('p_acc2')).toEqual(['L_acc2']);

    // Protected & untagged layers must NEVER be auto-assigned!
    const allAssigned = [...pairs.values()].flat();
    expect(allAssigned).not.toContain('L_line');
    expect(allAssigned).not.toContain('L_glow');
    expect(allAssigned).not.toContain('L_bg');
    expect(allAssigned).not.toContain('L_generic');
    // Unmatched skin part stays empty rather than guessing L_generic
    expect(pairs.get('p_skin')).toBeUndefined();
  });
});

describe('Auto-Range Luminance Anchoring in synthesizeGradientMapFromColors', () => {
  const sampleColors: SampledColor[] = [
    { hex: '#2D1622', r: 45, g: 22, b: 34, lightness: 0.22, weight: 0.3, role: 'shadow' },
    { hex: '#883454', r: 136, g: 52, b: 84, lightness: 0.46, weight: 0.5, role: 'base' },
    { hex: '#E48FB0', r: 228, g: 143, b: 176, lightness: 0.72, weight: 0.2, role: 'highlight' },
  ];

  it('remaps stops into the real [p5..p95] window for bright white-hair templates', () => {
    const gm = synthesizeGradientMapFromColors(sampleColors, {
      style: 'natural',
      targetLuminance: { p5: 0.72, p50: 0.86, p95: 0.98 },
    });
    const positions = gm.stops.map((s) => s.position);
    expect(positions[0]).toBeCloseTo(0.68, 2);
    expect(positions[positions.length - 1]).toBe(1);
    expect(positions[1]).toBeGreaterThan(0.7);
  });

  it('remaps stops into the real [p5..p95] window for dark-ink templates', () => {
    const gm = synthesizeGradientMapFromColors(sampleColors, {
      style: 'natural',
      targetLuminance: { p5: 0.05, p50: 0.22, p95: 0.40 },
    });
    const positions = gm.stops.map((s) => s.position);
    expect(positions[0]).toBeCloseTo(0.01, 2);
    expect(positions[positions.length - 1]).toBeCloseTo(0.44, 2);
  });

  it('keeps standard 0..1 stop spread when layer already spans full dynamic range', () => {
    const gm = synthesizeGradientMapFromColors(sampleColors, {
      style: 'natural',
      targetLuminance: { p5: 0.04, p50: 0.51, p95: 0.96 },
    });
    expect(gm.stops[0].position).toBe(0);
    expect(gm.stops[gm.stops.length - 1].position).toBe(1);
  });
});

describe('computePsdFingerprint: filename-independent template caching', () => {
  it('generates identical fingerprints for the same template renamed for different clients', () => {
    const layers = [
      makeLayer('L1', '照片 3 副本 2', { left: 100, top: 80, right: 900, bottom: 1200 }),
      makeLayer('L2', '照片 3 副本 3', { left: 240, top: 150, right: 760, bottom: 640 }),
    ];
    const fpA = computePsdFingerprint({ width: 2000, height: 2600, layers });
    const fpB = computePsdFingerprint({ width: 2000, height: 2600, layers: [...layers] });
    expect(fpA).toBe(fpB);

    const fpChanged = computePsdFingerprint({
      width: 2000,
      height: 2600,
      layers: [layers[0], makeLayer('L2', '照片 3 副本 3', { left: 240, top: 150, right: 761, bottom: 640 })],
    });
    expect(fpChanged).not.toBe(fpA);
  });
});
