import { describe, expect, it } from 'vitest';
import { scanMissingColors } from '../color/coverage.ts';
import { synthesizeGradientMapFromColors } from '../color/gradient.ts';
import { detectBackgroundProfile, sampleColorsFromRegion } from '../color/sampler.ts';
import {
  extractInitialLayerSemantics,
  formatLayerNameWithPurpose,
  formatLayerPurposeLabel,
  isGenericLayerName,
  matchPartsToSemanticLayers,
  parseLayerSemanticsFromName,
  tokenizeLayerName,
} from '../psd/layerSemantics.ts';
import type { ColorPart, LayerSemanticTag, PsdLayerNode, SampledColor } from '../types.ts';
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

describe('special anime PSD layers: tears and full-body/hair cast shadows', () => {
  it('classifies eye tears and background cast shadows as protected effect layers and never pairs them to eyes/hair/skin', () => {
    const tearNames = ['眼泪', '泪光', '眼角泪滴', '瞳孔高光', 'tears'];
    for (const name of tearNames) {
      const tag = parseLayerSemanticsFromName(makeLayer('T', name));
      expect(tag?.role, `Expected ${name} to be effect`).toBe('effect');
      expect(tag?.subPart).toBe('眼泪/泪光');
    }

    const castShadowNames = ['背后阴影', '头发投影', '身体阴影', '整体阴影', '角色投影', 'drop shadow'];
    for (const name of castShadowNames) {
      const tag = parseLayerSemanticsFromName(makeLayer('S', name));
      expect(tag?.role, `Expected ${name} to be effect`).toBe('effect');
      expect(tag?.subPart).toBe('背后投影/阴影');
    }

    const standaloneShadow = parseLayerSemanticsFromName(makeLayer('S0', '阴影'));
    expect(standaloneShadow?.role).toBe('effect');
    expect(standaloneShadow?.subPart).toBe('阴影叠色');

    // Verify matchPartsToSemanticLayers skips tears & cast shadows while pairing real eyes & hair
    const layers = [
      makeLayer('L_cast', '背后阴影', { blendMode: 'multiply', opacity: 0.45 }),
      makeLayer('L_back', '头发——后'),
      makeLayer('L_eyes', '眼睛'),
      makeLayer('L_tears', '眼泪', { opacity: 0.7 }),
    ];
    const tags = extractInitialLayerSemantics(layers);
    const parts = [
      makePart('p_eyes', 'body', '眼睛', '眼睛'),
      makePart('p_back', 'hair', '后发', '后发'),
    ];
    const pairs = matchPartsToSemanticLayers(parts, layers, tags);
    expect(pairs.get('p_eyes')).toEqual(['L_eyes']);
    expect(pairs.get('p_back')).toEqual(['L_back']);
    const assigned = [...pairs.values()].flat();
    expect(assigned).not.toContain('L_tears');
    expect(assigned).not.toContain('L_cast');
  });
});

function createSwatchChartTestImage(): ImageData {
  const width = 200;
  const height = 200;
  const data = new Uint8ClampedArray(width * height * 4);
  // Fill pure white paper background #FFFFFF
  data.fill(255);

  const drawBorderedCircle = (
    cx: number,
    cy: number,
    radius: number,
    fillFn: (x: number, y: number) => [number, number, number],
    borderRgb: [number, number, number] = [223, 107, 87], // #DF6B57 coral outline
  ) => {
    for (let y = Math.max(0, cy - radius - 4); y <= Math.min(height - 1, cy + radius + 4); y++) {
      for (let x = Math.max(0, cx - radius - 4); x <= Math.min(width - 1, cx + radius + 4); x++) {
        const dist = Math.hypot(x - cx, y - cy);
        const idx = (y * width + x) * 4;
        if (dist <= radius - 3) {
          const [r, g, b] = fillFn(x, y);
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        } else if (dist <= radius) {
          data[idx] = borderRgb[0];
          data[idx + 1] = borderRgb[1];
          data[idx + 2] = borderRgb[2];
          data[idx + 3] = 255;
        }
      }
    }
  };

  // Top-left pair ("衣服2"): pure white #FFFFFF left circle + pale grey #E2DBE0 right circle, coral outline
  drawBorderedCircle(45, 50, 24, () => [255, 255, 255]);
  drawBorderedCircle(105, 50, 24, () => [226, 219, 224]);

  // Bottom-left single striped swatch ("挑染"): mint green #9AF48E + hot pink #F46F93 inside coral outline
  drawBorderedCircle(45, 135, 24, (_x, y) =>
    y >= 127 && y <= 143 ? [244, 111, 147] : [154, 244, 142],
  );

  // Bottom-right unassigned sky-blue circle (#88C8F4) to ensure anti-omission still detects real omitted swatches
  drawBorderedCircle(145, 135, 24, () => [136, 200, 244]);

  return { width, height, data, colorSpace: 'srgb' } as ImageData;
}

describe('bordered swatch-chart sampling & anti-omission filtering', () => {
  it('preserves pure white swatch inside coral border and never contaminates with border color', () => {
    const img = createSwatchChartTestImage();
    const bg = detectBackgroundProfile(img);

    const cloth2Colors = sampleColorsFromRegion(
      img,
      { x: 0.08, y: 0.1, width: 0.58, height: 0.3 },
      [
        { x: 45 / 200, y: 50 / 200 }, // Center of pure white circle
        { x: 105 / 200, y: 50 / 200 }, // Center of pale grey circle
      ],
      bg,
      [],
      ['#FFFFFF', '#E2DBE0'],
      4,
      { cardLayout: 'swatch-chart', wasteColorHexes: ['#DF6B57'] },
    );

    const hexes = cloth2Colors.map((c) => c.hex);
    expect(hexes).toContain('#FFFFFF');
    expect(hexes).toContain('#E2DBE0');
    expect(hexes).not.toContain('#DF6B57');
    expect(hexes.length).toBe(2);
  });

  it('extracts both stripes from a striped swatch while excluding coral border wasteColors even on grid fallback', () => {
    const img = createSwatchChartTestImage();
    const bg = detectBackgroundProfile(img);

    // Simulate VLM placing only 1 sample point while reporting 2 aiColors -> triggers grid fallback
    const streakColors = sampleColorsFromRegion(
      img,
      { x: 0.08, y: 0.52, width: 0.32, height: 0.32 },
      [{ x: 45 / 200, y: 135 / 200 }],
      bg,
      [],
      ['#9AF48E', '#F46F93'],
      4,
      { cardLayout: 'swatch-chart', wasteColorHexes: ['#DF6B57'] },
    );

    const hexes = streakColors.map((c) => c.hex);
    expect(hexes).toContain('#9AF48E');
    expect(hexes).toContain('#F46F93');
    expect(hexes).not.toContain('#DF6B57');
  });

  it('suppresses false missing-color alerts for decorative swatch borders while catching real unassigned swatches', () => {
    const img = createSwatchChartTestImage();
    const bg = detectBackgroundProfile(img);

    const recognizedParts: ColorPart[] = [
      {
        ...makePart('p_cloth2', 'clothing', '上衣/主体', '衣服2'),
        colors: [
          { hex: '#E2DBE0', r: 226, g: 219, b: 224, lightness: 0.89, weight: 0.5, role: 'shadow' },
          { hex: '#FFFFFF', r: 255, g: 255, b: 255, lightness: 1.0, weight: 0.5, role: 'highlight' },
        ],
      },
      {
        ...makePart('p_streak', 'hair', '挑染', '挑染'),
        colors: [
          { hex: '#F46F93', r: 244, g: 111, b: 147, lightness: 0.68, weight: 0.5, role: 'shadow' },
          { hex: '#9AF48E', r: 154, g: 244, b: 142, lightness: 0.88, weight: 0.5, role: 'highlight' },
        ],
      },
    ];

    const missing = scanMissingColors(img, recognizedParts, bg, [], 0.095, ['#DF6B57']);
    const missingHexes = missing.map((m) => m.hex);
    // Coral decorative circle borders must NOT appear as missing colors!
    expect(missingHexes).not.toContain('#DF6B57');
    // Unassigned sky-blue swatch MUST still be caught!
    expect(missing.some((m) => m.r < 160 && m.b > 220)).toBe(true);
  });
});

describe('formatLayerPurposeLabel & formatLayerNameWithPurpose: unified name + purpose display', () => {
  it('displays both raw layer name (or path) and concise semantic purpose for paint, protected, and untagged layers', () => {
    const hairFrontTag: LayerSemanticTag = {
      category: 'hair',
      subPart: '前发',
      label: '前发',
      role: 'paint',
      source: 'vlm',
      confidence: 0.96,
    };
    const clothTag: LayerSemanticTag = {
      category: 'clothing',
      subPart: '上衣/主体',
      label: '服饰主体',
      role: 'paint',
      source: 'naming',
      confidence: 0.95,
    };
    const accTag: LayerSemanticTag = {
      category: 'accessory',
      subPart: '配饰/装饰',
      slotIndex: 2,
      label: '配饰/装饰-2',
      role: 'paint',
      source: 'manual',
      confidence: 1,
    };
    const lineartTag: LayerSemanticTag = {
      category: 'other',
      subPart: '线稿',
      label: '线稿',
      role: 'lineart',
      source: 'naming',
      confidence: 0.98,
    };
    const tearTag: LayerSemanticTag = {
      category: 'other',
      subPart: '眼泪/泪光',
      label: '眼泪/泪光',
      role: 'effect',
      source: 'vlm',
      confidence: 0.94,
    };
    const castShadowTag: LayerSemanticTag = {
      category: 'other',
      subPart: '背后投影/阴影',
      label: '背后投影/阴影',
      role: 'effect',
      source: 'vlm',
      confidence: 0.92,
    };

    expect(formatLayerPurposeLabel(hairFrontTag)).toBe('头发·前发');
    expect(formatLayerPurposeLabel(clothTag)).toBe('服饰主体');
    expect(formatLayerPurposeLabel(accTag)).toBe('配饰/装饰-2');
    expect(formatLayerPurposeLabel(lineartTag)).toBe('线稿·保护');
    expect(formatLayerPurposeLabel(tearTag)).toBe('眼泪·保护');
    expect(formatLayerPurposeLabel(castShadowTag)).toBe('背后投影·保护');
    expect(formatLayerPurposeLabel(undefined)).toBe('未识别用途');

    const genericLayer = makeLayer('L_gen', '照片 3 副本 5', { path: '头发组 / 照片 3 副本 5' });
    expect(formatLayerNameWithPurpose(genericLayer, hairFrontTag)).toBe('照片 3 副本 5 [头发·前发]');
    expect(formatLayerNameWithPurpose(genericLayer, hairFrontTag, { usePath: true })).toBe(
      '头发组 / 照片 3 副本 5 [头发·前发]',
    );
    expect(formatLayerNameWithPurpose(genericLayer, undefined)).toBe('照片 3 副本 5 [未识别用途]');

    const namedLayer = makeLayer('L_front', '前发');
    expect(formatLayerNameWithPurpose(namedLayer, hairFrontTag)).toBe('前发 [头发·前发]');
    expect(formatLayerNameWithPurpose(makeLayer('L_tear', '眼泪'), tearTag)).toBe(
      '眼泪 [眼泪·保护]',
    );
  });
});


