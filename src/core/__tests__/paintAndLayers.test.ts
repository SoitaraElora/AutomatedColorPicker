import { writePsdBuffer } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { blendRgbCpu } from '../../renderer/compositorCpu.ts';
import { EMPTY_STUDIO_SNAPSHOT } from '../../state/useStudioHistory.ts';
import { applyPartColorAdjustmentToSnapshot } from '../color/adjustColorSync.ts';
import { resolveDotDisplayLabel } from '../color/dotLabels.ts';
import { detectBackgroundProfile, sampleColorsFromRegion } from '../color/sampler.ts';
import { applyFloodFillToRgba } from '../paint/floodFill.ts';
import { replayLayerPaintOps } from '../paint/paintEngine.ts';
import type { CustomLayerSpec, FillPaintOp, StrokePaintOp } from '../paint/paintTypes.ts';
import {
  blendModeToShaderInt,
  getProcreateBlendModeLabel,
  normalizeBlendMode,
  PROCREATE_BLEND_MODES,
} from '../psd/blendModes.ts';
import {
  buildDynamicPurposesFromParts,
  collectDynamicSubPartSuggestions,
  findMatchingPartForLayerTag,
  resolvePartColorsForLayer,
} from '../psd/dynamicPurposes.ts';
import {
  getEffectiveLeafOrderTopToBottom,
  insertLayerIdAbove,
  moveLayerIdInOrder,
  resolveEffectiveLayerStack,
} from '../psd/layerStack.ts';
import { exportBakedPsdBufferCore, parsePsdBufferCore } from '../psd/psdCore.ts';
import type { ColorPart, LayerSemanticTag, PsdDocumentModel } from '../types.ts';
import { buildVisionSystemPrompt } from '../vision/prompt.ts';
import { buildGeminiGenerationConfig } from '../vision/vlmClient.ts';

function makeSolidImageData(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { width, height, data };
}

function makeLineartBoxImageData(width: number, height: number): {
  width: number;
  height: number;
  data: Uint8ClampedArray;
} {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 10; y <= height - 11; y++) {
    for (let x = 10; x <= width - 11; x++) {
      if (x === 10 || x === width - 11 || y === 10 || y === height - 11) {
        const off = (y * width + x) * 4;
        data[off] = 24;
        data[off + 1] = 20;
        data[off + 2] = 28;
        data[off + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

function makeSyntheticPsdBuffer(): ArrayBuffer {
  const w = 64;
  const h = 64;
  const raw = writePsdBuffer({
    width: w,
    height: h,
    children: [
      {
        name: '背景',
        left: 0,
        top: 0,
        right: w,
        bottom: h,
        imageData: makeSolidImageData(w, h, 240, 240, 245, 255) as unknown as ImageData,
      },
      {
        name: '皮肤',
        left: 16,
        top: 16,
        right: 48,
        bottom: 48,
        imageData: makeSolidImageData(32, 32, 248, 224, 210, 255) as unknown as ImageData,
      },
      {
        name: '头发-前',
        left: 12,
        top: 12,
        right: 52,
        bottom: 44,
        imageData: makeSolidImageData(40, 32, 160, 120, 140, 255) as unknown as ImageData,
      },
      {
        name: '线稿',
        left: 0,
        top: 0,
        right: w,
        bottom: h,
        imageData: makeLineartBoxImageData(w, h) as unknown as ImageData,
      },
    ],
  });
  return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
}

describe('Procreate 26 Blend Modes (registry + shader codes + CPU math)', () => {
  it('registers all 26 Procreate blend modes with distinct shader integers 0..25', () => {
    expect(PROCREATE_BLEND_MODES).toHaveLength(26);
    const shaderInts = new Set(PROCREATE_BLEND_MODES.map((m) => blendModeToShaderInt(m.id)));
    expect(shaderInts.size).toBe(26);
    for (let i = 0; i < 26; i++) {
      expect(shaderInts.has(i)).toBe(true);
    }
    expect(getProcreateBlendModeLabel('multiply')).toBe('正片叠底');
    expect(getProcreateBlendModeLabel('linear dodge')).toBe('添加');
    expect(getProcreateBlendModeLabel('hard mix')).toBe('实色混合');
    expect(normalizeBlendMode('pass through')).toBe('normal');
  });

  it('produces valid bounded RGB results for every single Procreate blend mode', () => {
    for (const m of PROCREATE_BLEND_MODES) {
      const [r, g, b] = blendRgbCpu(m.id, 0.72, 0.38, 0.55, 0.25, 0.85, 0.42);
      expect(Number.isFinite(r) && r >= 0 && r <= 1).toBe(true);
      expect(Number.isFinite(g) && g >= 0 && g <= 1).toBe(true);
      expect(Number.isFinite(b) && b >= 0 && b <= 1).toBe(true);
    }

    // Spot-check canonical formulas
    const [mr, mg, mb] = blendRgbCpu('multiply', 0.5, 0.8, 0.2, 0.4, 0.5, 1.0);
    expect(mr).toBeCloseTo(0.2, 4);
    expect(mg).toBeCloseTo(0.4, 4);
    expect(mb).toBeCloseTo(0.2, 4);

    // Linear dodge (Add / 添加)
    const [ar, ag, ab] = blendRgbCpu('linear dodge', 0.6, 0.7, 0.2, 0.5, 0.2, 0.3);
    expect(ar).toBeCloseTo(1.0, 4);
    expect(ag).toBeCloseTo(0.9, 4);
    expect(ab).toBeCloseTo(0.5, 4);

    // Darker Color / Lighter Color (non-separable luminance comparisons)
    expect(blendRgbCpu('darker color', 0.8, 0.8, 0.8, 0.2, 0.3, 0.4)).toEqual([0.2, 0.3, 0.4]);
    expect(blendRgbCpu('lighter color', 0.2, 0.3, 0.4, 0.8, 0.8, 0.8)).toEqual([0.8, 0.8, 0.8]);

    // Hard Mix (实色混合)
    expect(blendRgbCpu('hard mix', 0.6, 0.2, 0.5, 0.5, 0.2, 0.5)).toEqual([1, 0, 1]);

    // Divide (划分)
    const [dr, dg, db] = blendRgbCpu('divide', 0.5, 0.25, 0.9, 0.5, 0.5, 0.5);
    expect(dr).toBeCloseTo(1.0, 4);
    expect(dg).toBeCloseTo(0.5, 4);
    expect(db).toBeCloseTo(1.0, 4);

    // Luminosity preserves destination chroma while adopting source luminance
    const [lr, lg, lb] = blendRgbCpu('luminosity', 0.8, 0.2, 0.2, 0.9, 0.9, 0.9);
    const outLum = 0.3 * lr + 0.59 * lg + 0.11 * lb;
    expect(outLum).toBeCloseTo(0.9, 2);
    expect(lr).toBeGreaterThan(lg);
  });
});

describe('Scanline Flood Fill (all-visible Reference & current-layer modes)', () => {
  function makeBoxReference(size: number): Uint8ClampedArray {
    // Draw a 1px dark enclosed square border from x=4..size-5, y=4..size-5
    const buf = new Uint8ClampedArray(size * size * 4);
    for (let y = 4; y <= size - 5; y++) {
      for (let x = 4; x <= size - 5; x++) {
        const isBorder = x === 4 || x === size - 5 || y === 4 || y === size - 5;
        if (isBorder) {
          const off = (y * size + x) * 4;
          buf[off] = 20;
          buf[off + 1] = 20;
          buf[off + 2] = 24;
          buf[off + 3] = 255;
        }
      }
    }
    return buf;
  }

  it('fills inside an enclosed lineart region on a blank layer (all-visible mode) without leaking outside', () => {
    const size = 24;
    const reference = makeBoxReference(size);
    const blankTarget = new Uint8ClampedArray(size * size * 4);

    const filled = applyFloodFillToRgba({
      referenceRgba: reference,
      targetRgba: blankTarget,
      width: size,
      height: size,
      seedX: 12,
      seedY: 12,
      colorHex: '#FF6699',
      opacity: 1,
      tolerance: 25,
      expandPx: 0,
    });

    // Interior of [5..18] × [5..18] = 14 × 14 = 196 pixels
    expect(filled).toBe(14 * 14);
    // Center pixel is filled with #FF6699
    const centerOff = (12 * size + 12) * 4;
    expect(blankTarget[centerOff]).toBe(255);
    expect(blankTarget[centerOff + 1]).toBe(102);
    expect(blankTarget[centerOff + 2]).toBe(153);
    expect(blankTarget[centerOff + 3]).toBe(255);

    // Exterior pixel (1,1) remains completely transparent
    expect(blankTarget[(1 * size + 1) * 4 + 3]).toBe(0);
    // Border pixel (4,12) remains untouched when expandPx = 0
    expect(blankTarget[(12 * size + 4) * 4 + 3]).toBe(0);
  });

  it('expands fill 1px underneath anti-aliased lineart when expandPx = 1', () => {
    const size = 24;
    const reference = makeBoxReference(size);
    const blankTarget = new Uint8ClampedArray(size * size * 4);

    applyFloodFillToRgba({
      referenceRgba: reference,
      targetRgba: blankTarget,
      width: size,
      height: size,
      seedX: 12,
      seedY: 12,
      colorHex: '#33AAFF',
      opacity: 1,
      tolerance: 25,
      expandPx: 1,
    });

    // Border pixel at (4, 12) now receives color underneath lineart to prevent white halo
    expect(blankTarget[(12 * size + 4) * 4 + 3]).toBe(255);
    // Far exterior (1, 1) still stays transparent
    expect(blankTarget[(1 * size + 1) * 4 + 3]).toBe(0);
  });

  it('fills only matching region on current-layer mode without crossing contrasting stripes', () => {
    const size = 16;
    const layer = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const off = (y * size + x) * 4;
        if (x < 8) {
          layer[off] = 200;
          layer[off + 1] = 200;
          layer[off + 2] = 200;
          layer[off + 3] = 255;
        } else {
          layer[off] = 30;
          layer[off + 1] = 40;
          layer[off + 2] = 50;
          layer[off + 3] = 255;
        }
      }
    }

    const filled = applyFloodFillToRgba({
      referenceRgba: layer,
      targetRgba: layer,
      width: size,
      height: size,
      seedX: 2,
      seedY: 8,
      colorHex: '#22CC88',
      opacity: 1,
      tolerance: 20,
      expandPx: 0,
    });

    expect(filled).toBe(8 * 16);
    expect(layer[(8 * size + 2) * 4]).toBe(0x22);
    // Right half remains dark #1E2832
    expect(layer[(8 * size + 12) * 4]).toBe(30);
  });
});

describe('Procreate Layer Stack + Full-Res Lossless Export Roundtrip', () => {
  it('reorders layers, inserts custom painted layer above anchor, applies blend/opacity/clipping, and roundtrips cleanly in exported PSD', () => {
    const rawPsdBuffer = makeSyntheticPsdBuffer();
    const parsed = parsePsdBufferCore(rawPsdBuffer, 512);
    const doc: PsdDocumentModel = {
      fileName: 'synthetic_test.psd',
      fileSizeBytes: rawPsdBuffer.byteLength,
      width: parsed.width,
      height: parsed.height,
      previewScale: parsed.previewScale,
      previewWidth: parsed.previewWidth,
      previewHeight: parsed.previewHeight,
      layers: parsed.layers,
      renderOrderIds: parsed.renderOrderIds,
      sourceFile: new Blob([rawPsdBuffer]),
    };

    const initialLeafOrder = getEffectiveLeafOrderTopToBottom(doc, [], null);
    expect(initialLeafOrder.length).toBe(4);

    // 1. Insert new custom layer right above index 2
    const anchorId = initialLeafOrder[2];
    const customLayer: CustomLayerSpec = {
      id: 'custom_test_1',
      name: '新建高光层',
      blendMode: 'normal',
      opacity: 1,
      clipping: false,
      hidden: false,
      parentId: null,
      depth: 0,
    };
    const afterInsert = insertLayerIdAbove(initialLeafOrder, customLayer.id, anchorId);
    expect(afterInsert[2]).toBe(customLayer.id);
    expect(afterInsert[3]).toBe(anchorId);

    // 2. Drag custom layer up to very top (index 0)
    const afterMove = moveLayerIdInOrder(afterInsert, customLayer.id, afterInsert[0]);
    expect(afterMove[0]).toBe(customLayer.id);

    // 3. Paint a brush stroke + all-visible bucket fill op on the custom layer
    const strokeOp: StrokePaintOp = {
      kind: 'stroke',
      id: 'op_stroke_1',
      tool: 'brush',
      brushPreset: 'hard-round',
      color: '#FF4488',
      sizeRatio: 0.12,
      opacity: 0.9,
      simulatePressure: false,
      points: [
        { x: 0.3, y: 0.3, pressure: 0.7 },
        { x: 0.5, y: 0.5, pressure: 0.8 },
        { x: 0.7, y: 0.4, pressure: 0.6 },
      ],
    };
    const fillOp: FillPaintOp = {
      kind: 'fill',
      id: 'op_fill_1',
      color: '#44CCFF',
      opacity: 0.8,
      tolerance: 25,
      expandPx: 1,
      referenceMode: 'all-visible',
      x: 0.5,
      y: 0.5,
    };

    // Also test software replay directly in headless Node (no Canvas 2D)
    const testBuf = replayLayerPaintOps({
      canvasWidth: 64,
      canvasHeight: 64,
      ops: [strokeOp],
    });
    let nonEmptyCount = 0;
    for (let i = 3; i < testBuf.length; i += 4) {
      if (testBuf[i] > 0) nonEmptyCount++;
    }
    expect(nonEmptyCount).toBeGreaterThan(20);

    // 4. Resolve stack & check UI / Render ordering
    const stack = resolveEffectiveLayerStack(doc, {
      visibilityOverrides: {},
      blendModeOverrides: { [customLayer.id]: 'linear dodge' },
      opacityOverrides: { [customLayer.id]: 0.75 },
      clippingOverrides: { [customLayer.id]: true },
      customLayers: [customLayer],
      layerOrderOverride: afterMove,
      layerPaintOps: { [customLayer.id]: [strokeOp, fillOp] },
    });

    expect(stack.uiLayers[0].id).toBe(customLayer.id);
    expect(stack.uiLayers[0].blendMode).toBe('linear dodge');
    expect(stack.uiLayers[0].opacity).toBe(0.75);
    expect(stack.uiLayers[0].clipping).toBe(true);
    // Render order is bottom-to-top, so custom layer must be LAST
    expect(stack.renderLayers[stack.renderLayers.length - 1].id).toBe(customLayer.id);

    // 5. Export full-res baked PSD (including all-visible bucket fill!) and re-parse to confirm Procreate compatibility
    const exportedBytes = exportBakedPsdBufferCore({
      rawBuffer: rawPsdBuffer,
      gradientMaps: {},
      visibilityOverrides: {},
      blendModeOverrides: { [customLayer.id]: 'linear dodge' },
      opacityOverrides: { [customLayer.id]: 0.75 },
      clippingOverrides: { [customLayer.id]: true },
      customLayers: [customLayer],
      layerOrderOverride: afterMove,
      layerPaintOps: { [customLayer.id]: [strokeOp, fillOp] },
      previewScale: parsed.previewScale,
      keepOriginalBackup: false,
    });

    const reparsed = parsePsdBufferCore(exportedBytes, 512);
    expect(reparsed.layers[0].name).toBe('新建高光层');
    expect(reparsed.layers[0].blendMode).toBe('linear dodge');
    expect(reparsed.layers[0].clipping).toBe(true);
    expect(reparsed.layers[0].opacity).toBeCloseTo(0.75, 1);
    expect(reparsed.layers[0].hasPixels).toBe(true);
  });
});

describe('Gemini Helium API Compliance & Compact Multi-Card Prompt', () => {
  it('omits deprecated temperature and uses LOW / MINIMAL thinkingLevel on gemini-helium', () => {
    const lowCfg = buildGeminiGenerationConfig('gemini-helium', {
      jsonMode: true,
      thinkingPreference: 'low',
    });
    expect(lowCfg).not.toHaveProperty('temperature');
    expect(lowCfg.responseMimeType).toBe('application/json');
    expect(lowCfg.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });

    const minCfg = buildGeminiGenerationConfig('gemini-helium', {
      jsonMode: true,
      thinkingPreference: 'minimal',
    });
    expect(minCfg).not.toHaveProperty('temperature');
    expect(minCfg.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' });

    // Gemini 3.8 Flash does not support MINIMAL -> safely upgrades to LOW
    const flash38 = buildGeminiGenerationConfig('gemini-3.8-flash', {
      jsonMode: true,
      thinkingPreference: 'minimal',
    });
    expect(flash38).not.toHaveProperty('temperature');
    expect(flash38.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });

    // Legacy Gemini 2.5 Flash retains temperature
    const legacy = buildGeminiGenerationConfig('gemini-2.5-flash', {
      jsonMode: true,
      thinkingPreference: 'low',
    });
    expect(legacy.temperature).toBe(0.15);
    expect(legacy).not.toHaveProperty('thinkingConfig');
  });

  it('keeps the multi-layout system prompt compact while preserving above/below label disambiguation & open per-dot labels', () => {
    const prompt = buildVisionSystemPrompt();
    // Compact token budget (< 2200 chars)
    expect(prompt.length).toBeLessThan(2200);
    expect(prompt).toContain('正上方');
    expect(prompt).toContain('正下方');
    expect(prompt).toContain('最小视觉间距');
    expect(prompt).toContain('单块多色');
    expect(prompt).toContain('不限死固定选项');
    expect(prompt).toContain('严禁强行套「主色/亮/暗」');
    expect(prompt).toContain('globalNotes');
  });
});

describe('Open Sub-Parts & Per-Swatch Free-Text Labels (no hardcoded 主色/亮/暗)', () => {
  it('preserves exact card order and per-point labels (上/中/下) on a swatch-chart even for pale adjacent squares', () => {
    // Construct a 120x40 white card with 3 distinct pale eye squares from left -> right:
    // 上 (#B8C3F0), 中 (#CBE2F8), 下 (#E8ECFB)
    const w = 120;
    const h = 40;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
    const fillRect = (x0: number, x1: number, r: number, g: number, b: number) => {
      for (let y = 10; y < 30; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * w + x) * 4;
          data[off] = r;
          data[off + 1] = g;
          data[off + 2] = b;
          data[off + 3] = 255;
        }
      }
    };
    fillRect(10, 35, 0xb8, 0xc3, 0xf0); // 上
    fillRect(45, 70, 0xcb, 0xe2, 0xf8); // 中
    fillRect(80, 105, 0xe8, 0xec, 0xfb); // 下

    const img = { width: w, height: h, data } as unknown as ImageData;
    const bg = detectBackgroundProfile(img);
    const sampled = sampleColorsFromRegion(
      img,
      { x: 0.05, y: 0.1, width: 0.9, height: 0.8 },
      [
        { x: 22 / w, y: 20 / h, label: '上' },
        { x: 57 / w, y: 20 / h, label: '中' },
        { x: 92 / w, y: 20 / h, label: '下' },
      ],
      bg,
      [],
      ['#B8C3F0', '#CBE2F8', '#E8ECFB'],
      4,
      { cardLayout: 'swatch-chart' },
    );

    expect(sampled).toHaveLength(3);
    expect(sampled.map((c) => c.label)).toEqual(['上', '中', '下']);
    expect(sampled.map((c) => c.hex)).toEqual(['#B8C3F0', '#CBE2F8', '#E8ECFB']);
  });

  it('infers contextual dot labels cleanly (从上到下, 底色+阴影, 眼尾 and 眼角) without hardcoding 亮部/暗部', () => {
    const dummyColor = {
      hex: '#AABBCC',
      r: 170,
      g: 187,
      b: 204,
      lightness: 0.7,
      weight: 0.33,
      role: 'base' as const,
    };

    // 1. Explicit c.label always wins
    expect(
      resolveDotDisplayLabel(
        { label: '眼睛1', subPart: '从上到下', notes: '', colors: [] },
        { ...dummyColor, label: '上眼睑' },
        0,
        3,
      ),
    ).toBe('上眼睑');

    // 2. Smart contextual fallback for 从上到下
    const eyePart = { label: '眼睛1', subPart: '从上到下', notes: '从上到下', colors: [] };
    expect([0, 1, 2].map((i) => resolveDotDisplayLabel(eyePart, dummyColor, i, 3))).toEqual([
      '上',
      '中',
      '下',
    ]);

    // 3. Smart contextual fallback for 底色+阴影1+阴影2
    const hairPart = { label: '头发', subPart: '底色与阴影', notes: '底色+阴影1+阴影2', colors: [] };
    expect([0, 1, 2].map((i) => resolveDotDisplayLabel(hairPart, dummyColor, i, 3))).toEqual([
      '底色',
      '阴影1',
      '阴影2',
    ]);

    // 4. Smart split fallback for 眼尾 and 眼角
    const cornerPart = { label: '眼尾 and 眼角', subPart: '眼尾与眼角', notes: '', colors: [] };
    expect([0, 1].map((i) => resolveDotDisplayLabel(cornerPart, dummyColor, i, 2))).toEqual([
      '眼尾',
      '眼角',
    ]);

    // 5. Generic fallback uses neutral 色1/色2 (never forced 暗部/亮部)
    const plainPart = { label: '挑染', subPart: '挑染', notes: '', colors: [] };
    expect([0, 1].map((i) => resolveDotDisplayLabel(plainPart, dummyColor, i, 2))).toEqual([
      '色1',
      '色2',
    ]);
  });

  it('keeps custom dot labels and semantic order intact when drag-adjusting a pin', () => {
    const eyePart: ColorPart = {
      id: 'p_eye',
      category: 'body',
      subPart: '眼睛(从上到下)',
      label: '眼睛1',
      notes: '从上到下',
      region: { x: 0.08, y: 0.25, width: 0.28, height: 0.1 },
      anchor: { x: 0.2, y: 0.3 },
      colors: [
        { hex: '#E8ECFB', r: 232, g: 236, b: 251, lightness: 0.94, point: { x: 0.12, y: 0.3 }, weight: 0.33, role: 'highlight', label: '上' },
        { hex: '#CBE2F8', r: 203, g: 226, b: 248, lightness: 0.89, point: { x: 0.2, y: 0.3 }, weight: 0.33, role: 'base', label: '中' },
        { hex: '#B8C3F0', r: 184, g: 195, b: 240, lightness: 0.81, point: { x: 0.28, y: 0.3 }, weight: 0.33, role: 'shadow', label: '下' },
      ],
      mappedLayerIds: [],
      confidence: 0.96,
      source: 'vlm',
    };

    const { nextSnapshot } = applyPartColorAdjustmentToSnapshot(
      { ...EMPTY_STUDIO_SNAPSHOT, parts: [eyePart] },
      {
        partId: 'p_eye',
        colorIndex: 1, // drag the middle ("中") dot to a much darker blue!
        oldHex: '#CBE2F8',
        nextPoint: { x: 0.21, y: 0.31 },
        nextHex: '#223366',
        nextRgb: { r: 34, g: 51, b: 102 },
        nextLightness: 0.32,
      },
      [],
      false,
    );

    const updated = nextSnapshot.parts[0];
    // Order stays 上 -> 中 -> 下 even though 中 became darker than 下!
    expect(updated.colors.map((c) => c.label)).toEqual(['上', '中', '下']);
    expect(updated.colors[1].hex).toBe('#223366');
  });

  it('syncs dynamically named color parts & individual color dots into right-side purpose options, auto-matches, and resolves per-dot 1-click fill colors', () => {
    const cornerPart: ColorPart = {
      id: 'p_corner',
      category: 'body',
      subPart: '眼尾与眼角',
      label: '眼尾 and 眼角',
      notes: '粉蓝分半',
      region: { x: 0.7, y: 0.25, width: 0.1, height: 0.1 },
      anchor: { x: 0.75, y: 0.3 },
      colors: [
        { hex: '#F4C4DF', r: 244, g: 196, b: 223, lightness: 0.85, point: { x: 0.73, y: 0.3 }, weight: 0.5, role: 'base', label: '眼尾' },
        { hex: '#C3E2F8', r: 195, g: 226, b: 248, lightness: 0.88, point: { x: 0.77, y: 0.3 }, weight: 0.5, role: 'highlight', label: '眼角' },
      ],
      mappedLayerIds: [],
      confidence: 0.95,
      source: 'vlm',
    };
    const eyePart: ColorPart = {
      id: 'p_eye1',
      category: 'body',
      subPart: '从上到下',
      label: '眼睛1',
      notes: '从上到下',
      region: { x: 0.08, y: 0.25, width: 0.28, height: 0.1 },
      anchor: { x: 0.2, y: 0.3 },
      colors: [
        { hex: '#B8C3F0', r: 184, g: 195, b: 240, lightness: 0.81, point: { x: 0.12, y: 0.3 }, weight: 0.33, role: 'shadow', label: '上' },
        { hex: '#CBE2F8', r: 203, g: 226, b: 248, lightness: 0.89, point: { x: 0.2, y: 0.3 }, weight: 0.33, role: 'base', label: '中' },
        { hex: '#E8ECFB', r: 232, g: 236, b: 251, lightness: 0.94, point: { x: 0.28, y: 0.3 }, weight: 0.33, role: 'highlight', label: '下' },
      ],
      mappedLayerIds: [],
      confidence: 0.96,
      source: 'vlm',
    };

    const parts = [eyePart, cornerPart];

    // 1. Dynamic right-side purpose options include BOTH whole parts AND named single dots!
    const dynOpts = buildDynamicPurposesFromParts(parts);
    expect(dynOpts.map((o) => o.label)).toEqual([
      '眼睛1',
      '眼睛1·上',
      '眼睛1·中',
      '眼睛1·下',
      '眼尾 and 眼角',
      '眼尾 and 眼角·眼尾',
      '眼尾 and 眼角·眼角',
    ]);
    expect(dynOpts.find((o) => o.label === '眼睛1')?.slotIndex).toBe(1);

    // 2. Dynamic datalist suggestions put live color-card terms ahead of static defaults
    const bodySuggestions = collectDynamicSubPartSuggestions(parts, 'body');
    expect(bodySuggestions.slice(0, 8)).toEqual(
      expect.arrayContaining(['眼睛1', '从上到下', '上', '眼睛1·上', '中', '下']),
    );
    expect(bodySuggestions).toContain('眼尾');
    expect(bodySuggestions).toContain('眼角');

    // 3. Auto-matching a layer tagged with a live dot name finds the exact parent ColorPart
    const tailLayerTag: LayerSemanticTag = {
      category: 'body',
      subPart: '眼尾',
      label: '眼尾 and 眼角·眼尾',
      role: 'paint',
      source: 'manual',
      confidence: 1,
    };
    const matched = findMatchingPartForLayerTag(tailLayerTag, parts);
    expect(matched?.id).toBe('p_corner');

    // 4. 1-click fill resolves ONLY the pink 眼尾 dot for the 眼尾 layer, while whole-part layer gets all 3 colors!
    const tailColors = resolvePartColorsForLayer(cornerPart, tailLayerTag);
    expect(tailColors).toHaveLength(1);
    expect(tailColors[0].hex).toBe('#F4C4DF');

    const wholeEyeTag: LayerSemanticTag = {
      category: 'body',
      subPart: '从上到下',
      slotIndex: 1,
      label: '眼睛1',
      role: 'paint',
      source: 'manual',
      confidence: 1,
    };
    const wholeColors = resolvePartColorsForLayer(eyePart, wholeEyeTag);
    expect(wholeColors).toHaveLength(3);
  });
});
