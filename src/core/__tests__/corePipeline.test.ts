import { initializeCanvas, readPsd, writePsdUint8Array } from 'ag-psd';
import { Effect, Schema } from 'effect';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

initializeCanvas(
  () => {
    throw new Error('Not needed in useImageData mode');
  },
  (width, height) =>
    ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
      colorSpace: 'srgb',
    }) as ImageData,
);
import {
  analyzeColorCardLocally,
  scanMissingColors,
  suggestPsdLayersForPart,
} from '../color/coverage.ts';
import {
  applyGradientMapToPixels,
  buildGradientLut,
  gradientConfigToCss,
  synthesizeGradientMapFromColors,
} from '../color/gradient.ts';
import {
  hexDistanceOkLab,
  hexToRgb,
  okLabToRgb,
  rgbToHex,
  rgbToOkLab,
} from '../color/oklab.ts';
import { buildProcreateSwatchesFile } from '../color/procreateSwatches.ts';
import { detectBackgroundProfile, samplePixelPatch } from '../color/sampler.ts';
import {
  exportBakedPsdBufferCore,
  exportFullResPngRgbaCore,
  parsePsdBufferCore,
} from '../psd/psdCore.ts';
import type { ColorPart, PsdLayerNode, SampledColor } from '../types.ts';
import { VlmAnalysisResponseSchema } from '../vision/schema.ts';
import { extractJsonObjectString } from '../vision/vlmClient.ts';
import { compositeLayersCpu } from '../../renderer/compositorCpu.ts';

function makeSyntheticImageData(
  width: number,
  height: number,
  fillHex: string,
): ImageData {
  const { r, g, b } = hexToRgb(fillHex);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width, height, data, colorSpace: 'srgb' } as ImageData;
}

function fillRect(
  img: ImageData,
  x0: number,
  y0: number,
  w: number,
  h: number,
  hex: string,
) {
  const { r, g, b } = hexToRgb(hex);
  for (let y = y0; y < Math.min(img.height, y0 + h); y++) {
    for (let x = x0; x < Math.min(img.width, x0 + w); x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255;
    }
  }
}

describe('OKLab perceptual color math', () => {
  it('round-trips sRGB through OKLab accurately', () => {
    const samples = ['#7D2F3A', '#F7DFD2', '#4B91C9', '#1D181C', '#E88B9C'];
    for (const hex of samples) {
      const rgb = hexToRgb(hex);
      const lab = rgbToOkLab(rgb.r, rgb.g, rgb.b);
      const back = okLabToRgb(lab.L, lab.a, lab.b);
      expect(Math.abs(back.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back.b - rgb.b)).toBeLessThanOrEqual(1);
    }
  });
});

describe('Gradient Map LUT & pixel baking', () => {
  it('maps grayscale shadows/highlights cleanly and preserves alpha transparency', () => {
    const colors: SampledColor[] = [
      { hex: '#3C2323', r: 60, g: 35, b: 35, lightness: 0.3, weight: 0.4, role: 'shadow' },
      { hex: '#B84A5E', r: 184, g: 74, b: 94, lightness: 0.55, weight: 0.6, role: 'highlight' },
    ];
    const gm = synthesizeGradientMapFromColors(colors, { style: 'exact' });
    const lut = buildGradientLut(gm.stops, gm.interpolation);
    expect(lut.length).toBe(256 * 4);

    // 3 pixels: dark opaque, light opaque, transparent
    const src = new Uint8ClampedArray([
      10, 10, 10, 255,
      245, 245, 245, 255,
      128, 128, 128, 0,
    ]);
    const baked = applyGradientMapToPixels(src, gm);

    // Dark pixel maps near shadow color, light pixel near highlight color
    expect(hexDistanceOkLab(rgbToHex(baked[0], baked[1], baked[2]), '#3C2323')).toBeLessThan(0.08);
    expect(hexDistanceOkLab(rgbToHex(baked[4], baked[5], baked[6]), '#B84A5E')).toBeLessThan(0.08);
    // Transparent pixel stays strictly transparent
    expect(baked[11]).toBe(0);

    // Procreate light-left puts bright highlight (#B84A5E) on left (0.0%) and dark shadow (#3C2323) on right (100.0%)
    const procreateCss = gradientConfigToCss(gm.stops, 'oklab', 'light-left');
    expect(procreateCss).toContain('#B84A5E 0.0%');
    expect(procreateCss).toContain('#3C2323 100.0%');

    // Photoshop dark-left puts dark shadow on left (0.0%) and bright highlight on right (100.0%)
    const psCss = gradientConfigToCss(gm.stops, 'oklab', 'dark-left');
    expect(psCss).toContain('#3C2323 0.0%');
    expect(psCss).toContain('#B84A5E 100.0%');
  });
});

describe('Waste filtering, anti-omission guard, and bilingual PSD layer pairing', () => {
  it('detects top waste banner, samples exact pixels, and flags unassigned vivid colors', () => {
    const img = makeSyntheticImageData(240, 240, '#FAF8F8');
    // Top decorative waste banner (rows 0..22) separated by clean paper gap (rows 23..48)
    fillRect(img, 0, 0, 240, 22, '#FADBE4');
    // Character hair block
    fillRect(img, 40, 60, 80, 70, '#59292E');
    // Character dress block
    fillRect(img, 130, 130, 80, 80, '#2B2529');
    // Small vivid cyan eyes accent (not assigned yet!)
    fillRect(img, 70, 145, 26, 26, '#3AA7E8');

    const bg = detectBackgroundProfile(img);
    expect(bg.hexes[0]).toBe('#FAF8F8');

    const exact = samplePixelPatch(img, { x: 80 / 240, y: 95 / 240 }, 2);
    expect(exact.hex).toBe('#59292E');

    const dummyLayers: PsdLayerNode[] = [
      {
        id: 'L_hair_front',
        name: '前发',
        path: '头发 / 前发',
        depth: 1,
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
        right: 100,
        bottom: 100,
        hasPixels: true,
        previewWidth: 100,
        previewHeight: 100,
        previewLeft: 0,
        previewTop: 0,
      },
      {
        id: 'L_line',
        name: '线稿',
        path: '线稿',
        depth: 0,
        isGroup: false,
        hidden: false,
        effectiveVisible: true,
        opacity: 1,
        blendMode: 'multiply',
        clipping: false,
        parentId: null,
        childIds: [],
        left: 0,
        top: 0,
        right: 100,
        bottom: 100,
        hasPixels: true,
        previewWidth: 100,
        previewHeight: 100,
        previewLeft: 0,
        previewTop: 0,
      },
    ];

    // Check bilingual PSD matcher pairs front hair accurately and never pairs hair to lineart
    const matched = suggestPsdLayersForPart(
      { category: 'hair', subPart: '前发', label: '前发主色' },
      dummyLayers,
    );
    expect(matched).toContain('L_hair_front');
    expect(matched).not.toContain('L_line');

    // Run local analyzer and verify top waste banner was isolated
    const local = analyzeColorCardLocally(img, bg, dummyLayers);
    expect(local.ignoredRegions.some((r) => r.kind === 'border')).toBe(true);
    expect(local.parts.length).toBeGreaterThanOrEqual(2);

    // Explicitly test anti-omission guard when cyan eye color is missing from assigned parts
    const partialParts: ColorPart[] = [
      {
        id: 'p1',
        category: 'hair',
        subPart: '前发',
        label: '前发',
        notes: '',
        region: { x: 0.15, y: 0.25, width: 0.35, height: 0.3 },
        anchor: { x: 0.3, y: 0.4 },
        colors: [{ hex: '#59292E', r: 89, g: 41, b: 46, lightness: 0.34, weight: 1, role: 'base' }],
        mappedLayerIds: [],
        confidence: 1,
        source: 'manual',
      },
    ];
    const missing = scanMissingColors(img, partialParts, bg, local.ignoredRegions, 0.09);
    expect(missing.some((m) => hexDistanceOkLab(m.hex, '#3AA7E8') < 0.06)).toBe(true);
  });
});

describe('Effect v4 Schema VLM response validation', () => {
  it('parses fenced VLM JSON and validates cleanly with Effect Schema', async () => {
    const raw = [
      '```json',
      JSON.stringify({
        globalNotes: '喜欢稍稍深一些的线稿',
        ignoredRegions: [
          {
            kind: 'text',
            reason: '半透明文字备注',
            region: { x: 0.2, y: 0.55, width: 0.6, height: 0.2 },
          },
        ],
        parts: [
          {
            category: 'hair',
            subPart: '挑染',
            label: '酒红挑染',
            notes: '仅右侧一缕',
            region: { x: 0.2, y: 0.3, width: 0.1, height: 0.3 },
            samplePoints: [{ x: 0.25, y: 0.42 }],
            aiColors: ['#B84A5E'],
            suggestedPsdLayerIds: ['L_4_1'],
            confidence: 0.95,
          },
        ],
      }),
      '```',
    ].join('\n');

    const jsonStr = extractJsonObjectString(raw);
    const decoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(VlmAnalysisResponseSchema)(JSON.parse(jsonStr)),
    );
    expect(decoded.globalNotes).toBe('喜欢稍稍深一些的线稿');
    expect(decoded.parts).toHaveLength(1);
    expect(decoded.parts[0].category).toBe('hair');
  });
});

describe('Compositor, ag-psd roundtrip & Procreate .swatches export', () => {
  it('composites clipping mask accurately and round-trips PSD binary via ag-psd', () => {
    // 2x2 base layer: left column opaque white, right column transparent
    const basePx = new Uint8ClampedArray([
      255, 255, 255, 255, 0, 0, 0, 0,
      255, 255, 255, 255, 0, 0, 0, 0,
    ]);
    // 2x2 clipped red layer covering all 4 pixels
    const clipPx = new Uint8ClampedArray([
      220, 40, 60, 255, 220, 40, 60, 255,
      220, 40, 60, 255, 220, 40, 60, 255,
    ]);

    const comp = compositeLayersCpu(2, 2, [
      {
        id: 'base',
        visible: true,
        opacity: 1,
        blendMode: 'normal',
        clipping: false,
        left: 0,
        top: 0,
        width: 2,
        height: 2,
        pixels: basePx,
      },
      {
        id: 'clipped',
        visible: true,
        opacity: 1,
        blendMode: 'normal',
        clipping: true,
        left: 0,
        top: 0,
        width: 2,
        height: 2,
        pixels: clipPx,
      },
    ]);
    // Top-left pixel receives red, top-right remains strictly transparent due to clipping mask
    expect(comp[0]).toBe(220);
    expect(comp[3]).toBe(255);
    expect(comp[7]).toBe(0);

    // PSD write & read roundtrip
    const bytes = writePsdUint8Array({
      width: 2,
      height: 2,
      children: [
        {
          name: '前发',
          left: 0,
          top: 0,
          right: 2,
          bottom: 2,
          imageData: { width: 2, height: 2, data: basePx },
        },
      ],
    });
    const parsed = readPsd(bytes, { useImageData: true });
    expect(parsed.width).toBe(2);
    expect(parsed.children?.[0]?.name).toBe('前发');
  });

  it('generates valid Procreate .swatches ZIP archive with 30-slot Swatches.json', () => {
    const parts: ColorPart[] = [
      {
        id: 'p1',
        category: 'hair',
        subPart: '前发',
        label: '酒红前发',
        notes: '',
        region: { x: 0, y: 0, width: 0.2, height: 0.2 },
        anchor: { x: 0.1, y: 0.1 },
        colors: [
          { hex: '#59292E', r: 89, g: 41, b: 46, lightness: 0.34, weight: 0.5, role: 'shadow' },
          { hex: '#B84A5E', r: 184, g: 74, b: 94, lightness: 0.55, weight: 0.5, role: 'highlight' },
        ],
        mappedLayerIds: [],
        confidence: 1,
        source: 'local',
      },
    ];
    const archive = buildProcreateSwatchesFile('测试色卡', parts);
    const unzipped = unzipSync(archive);
    expect(unzipped['Swatches.json']).toBeDefined();
    const parsed = JSON.parse(strFromU8(unzipped['Swatches.json'])) as Array<{
      name: string;
      swatches: unknown[];
    }>;
    expect(parsed[0].name).toBe('测试色卡');
    expect(parsed[0].swatches).toHaveLength(30);
    expect(parsed[0].swatches[0]).not.toBeNull();
    expect(parsed[0].swatches[2]).toBeNull();
  });

  it('streams large full-canvas Procreate-style PSDs with tight preview trimming and zero-recode export', () => {
    const W = 1000;
    const H = 600;
    // Layer 1: sparse full-canvas layer (only a 100x100 gray patch at x=400..500, y=200..300)
    const sparse = new Uint8ClampedArray(W * H * 4);
    for (let y = 200; y < 300; y++) {
      for (let x = 400; x < 500; x++) {
        const i = (y * W + x) * 4;
        sparse[i] = 128;
        sparse[i + 1] = 128;
        sparse[i + 2] = 128;
        sparse[i + 3] = 255;
      }
    }
    // Layer 2: completely blank scratch layer
    const blank = new Uint8ClampedArray(W * H * 4);
    // Layer 3: untouched accent layer (50x50 patch at x=100..150, y=100..150)
    const untouched = new Uint8ClampedArray(W * H * 4);
    for (let y = 100; y < 150; y++) {
      for (let x = 100; x < 150; x++) {
        const i = (y * W + x) * 4;
        untouched[i] = 40;
        untouched[i + 1] = 180;
        untouched[i + 2] = 220;
        untouched[i + 3] = 255;
      }
    }

    const bytes = writePsdUint8Array({
      width: W,
      height: H,
      children: [
        { name: '稀疏前发', left: 0, top: 0, right: W, bottom: H, imageData: { width: W, height: H, data: sparse } },
        { name: '空白草稿', left: 0, top: 0, right: W, bottom: H, imageData: { width: W, height: H, data: blank } },
        { name: '未改动眼睛', left: 0, top: 0, right: W, bottom: H, imageData: { width: W, height: H, data: untouched } },
      ],
    });
    const rawBuf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(rawBuf).set(bytes);

    let lastProgress = { completed: 0, total: 0 };
    const parsed = parsePsdBufferCore(rawBuf, 500, (completed, total) => {
      lastProgress = { completed, total };
    });

    expect(parsed.width).toBe(1000);
    expect(parsed.height).toBe(600);
    expect(parsed.previewScale).toBe(0.5);
    expect(lastProgress).toEqual({ completed: 3, total: 3 });

    // Blank layer should be skipped from renderOrderIds (0 bytes allocated!)
    const sparseNode = parsed.layers.find((l) => l.name === '稀疏前发')!;
    const blankNode = parsed.layers.find((l) => l.name === '空白草稿')!;
    expect(blankNode.hasPixels).toBe(false);
    expect(parsed.renderOrderIds).toHaveLength(2);

    // Sparse layer preview should be tightly trimmed (~50x50 instead of 500x300!)
    expect(sparseNode.hasPixels).toBe(true);
    expect(sparseNode.previewWidth).toBeLessThanOrEqual(52);
    expect(sparseNode.previewHeight).toBeLessThanOrEqual(52);
    expect(sparseNode.previewLeft).toBe(200);
    expect(sparseNode.previewTop).toBe(100);

    // Apply gradient map ONLY to sparse layer, keep untouched layer via zero-recode rawData pass-through
    const gm = synthesizeGradientMapFromColors(
      [
        { hex: '#2A1018', r: 42, g: 16, b: 24, lightness: 0.2, weight: 0.5, role: 'shadow' },
        { hex: '#E04868', r: 224, g: 72, b: 104, lightness: 0.6, weight: 0.5, role: 'highlight' },
      ],
      { style: 'exact' },
    );

    const exportedPsdBuf = exportBakedPsdBufferCore({
      rawBuffer: rawBuf,
      gradientMaps: { [sparseNode.id]: gm },
      visibilityOverrides: {},
      keepOriginalBackup: true,
    });
    const reParsed = parsePsdBufferCore(exportedPsdBuf, 500);
    // Should include hidden backup copy + recolored layer + blank + untouched = 4 layers
    expect(reParsed.layers).toHaveLength(4);
    expect(reParsed.layers.some((l) => l.name.includes('原色备份') && l.hidden)).toBe(true);

    // Streaming full-res PNG export produces exact 1000x600 RGBA buffer with recolored pixels at (450, 250)
    const pngRes = exportFullResPngRgbaCore({
      rawBuffer: rawBuf,
      gradientMaps: { [sparseNode.id]: gm },
      visibilityOverrides: {},
      backgroundColor: null,
    });
    expect(pngRes.width).toBe(1000);
    expect(pngRes.height).toBe(600);
    const pngRgba = new Uint8ClampedArray(pngRes.rgbaBuffer);
    const sampleIdx = (250 * 1000 + 450) * 4;
    // Mid-gray (128,128,128) recolored toward reddish-pink (R noticeably higher than G & B)
    expect(pngRgba[sampleIdx]).toBeGreaterThan(pngRgba[sampleIdx + 1] + 40);
    expect(pngRgba[sampleIdx + 3]).toBe(255);
  });
});
