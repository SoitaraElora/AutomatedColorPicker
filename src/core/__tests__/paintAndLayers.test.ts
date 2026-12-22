import { writePsdBuffer } from 'ag-psd';
import { describe, expect, it } from 'vitest';
import { blendRgbCpu } from '../../renderer/compositorCpu.ts';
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
  getEffectiveLeafOrderTopToBottom,
  insertLayerIdAbove,
  moveLayerIdInOrder,
  resolveEffectiveLayerStack,
} from '../psd/layerStack.ts';
import { exportBakedPsdBufferCore, parsePsdBufferCore } from '../psd/psdCore.ts';
import type { PsdDocumentModel } from '../types.ts';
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

  it('keeps the multi-layout system prompt compact while preserving above/below label disambiguation & remark rules', () => {
    const prompt = buildVisionSystemPrompt();
    // Compact token budget (< 2000 chars vs legacy verbose prompts)
    expect(prompt.length).toBeLessThan(2000);
    expect(prompt).toContain('正上方');
    expect(prompt).toContain('正下方');
    expect(prompt).toContain('最小视觉间距');
    expect(prompt).toContain('单块多色');
    expect(prompt).toContain('globalNotes');
  });
});
