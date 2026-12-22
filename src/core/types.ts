import type { BlendMode } from 'ag-psd';

/**
 * Top-level semantic category matching illustration color-card workflows:
 * 头发 (hair), 身体与五官 (body), 服饰 (clothing), 装饰与道具 (accessory), 线稿/其他 (other).
 */
export const PART_CATEGORIES = [
  'hair',
  'body',
  'clothing',
  'accessory',
  'other',
] as const;

export type PartCategory = (typeof PART_CATEGORIES)[number];

export interface CategoryMeta {
  readonly id: PartCategory;
  readonly label: string;
  readonly subParts: readonly string[];
}

export const CATEGORY_METADATA: Record<PartCategory, CategoryMeta> = {
  hair: {
    id: 'hair',
    label: '头发',
    subParts: ['前发', '后发', '挑染', '底色与阴影', '发尾渐变', '发丝阴影', '其他发部'],
  },
  body: {
    id: 'body',
    label: '身体与五官',
    subParts: ['皮肤', '眼睛', '眼睛(从上到下)', '眼尾与眼角', '睫毛', '瞳孔高光', '腮红/唇色'],
  },
  clothing: {
    id: 'clothing',
    label: '服饰',
    subParts: ['上衣/主体', '裙摆/下装', '内衬/辅色', '袖套/袜子', '蕾丝/花边', '底色与阴影'],
  },
  accessory: {
    id: 'accessory',
    label: '装饰与道具',
    subParts: ['头饰/发饰', '蝴蝶结/丝带', '宝石/金属', '配饰/装饰', '手持道具', '背景/特效'],
  },
  other: {
    id: 'other',
    label: '线稿与杂项',
    subParts: ['线稿', '眼泪/泪光', '背后投影/阴影', '阴影叠色', '高光', '其他部件'],
  },
};

export interface NormalizedPoint {
  /** Normalized horizontal position [0..1] on the color card image */
  readonly x: number;
  /** Normalized vertical position [0..1] on the color card image */
  readonly y: number;
}

export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SampledColor {
  readonly hex: string;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  /** OKLab perceptual lightness [0..1] */
  readonly lightness: number;
  /** Normalized position on color card where this exact color was sampled */
  readonly point?: NormalizedPoint;
  /** Share of pixels within the part's sampled region [0..1] */
  readonly weight: number;
  /** Fallback tonal role hint within a ramp */
  readonly role: 'shadow' | 'base' | 'highlight' | 'accent';
  /** Free-text per-swatch label from the color card or user (e.g. 底色 / 阴影1 / 上 / 中 / 下 / 眼尾 / 眼角) */
  readonly label?: string;
}

export interface ColorPart {
  readonly id: string;
  readonly category: PartCategory;
  readonly subPart: string;
  readonly label: string;
  readonly notes: string;
  readonly region: NormalizedRect;
  readonly anchor: NormalizedPoint;
  /** Ordered dark -> mid -> light exact colors sampled from the PNG pixels */
  readonly colors: readonly SampledColor[];
  /** PSD layer IDs currently bound to this color part */
  readonly mappedLayerIds: readonly string[];
  /** Confidence score [0..1] for AI/auto recognition */
  readonly confidence: number;
  /** Source of this part entry */
  readonly source: 'vlm' | 'local' | 'manual' | 'rescued';
}

export interface MissingColorCluster {
  readonly id: string;
  readonly hex: string;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly lightness: number;
  /** Approximate pixel percentage of non-background foreground area */
  readonly areaRatio: number;
  readonly anchor: NormalizedPoint;
  readonly region: NormalizedRect;
  readonly suggestedCategory: PartCategory;
  readonly suggestedLabel: string;
}

export interface IgnoredRegion {
  readonly id: string;
  readonly reason: string;
  readonly kind: 'text' | 'watermark' | 'border' | 'background' | 'waste';
  readonly region: NormalizedRect;
  readonly sampleHex?: string;
}

export type GradientInterpolation = 'oklab' | 'srgb';
export type GrayscaleMode = 'luma709' | 'oklabL' | 'desaturate';
export type GradientPresetStyle = 'natural' | 'cel' | 'deep' | 'exact';
/**
 * Visual editing orientation of the Gradient Map ramp bar:
 * - 'light-left': Procreate convention (Highlight 100% on left -> Shadow 0% on right)
 * - 'dark-left': Photoshop/CSP convention (Shadow 0% on left -> Highlight 100% on right)
 */
export type GradientRampDirection = 'light-left' | 'dark-left';

export interface GradientStop {
  readonly id: string;
  /** Position along luminance axis [0..1] */
  readonly position: number;
  readonly hex: string;
}

export interface GradientMapConfig {
  readonly enabled: boolean;
  readonly stops: readonly GradientStop[];
  readonly interpolation: GradientInterpolation;
  readonly grayscaleMode: GrayscaleMode;
  /** Blend strength with original layer color [0..1] */
  readonly strength: number;
  /** Preserves original layer luminance detail when blending */
  readonly preserveLuminance: boolean;
  /** Optional ID of the ColorPart that generated this map */
  readonly sourcePartId?: string;
  readonly presetStyle?: GradientPresetStyle;
}

export type LayerSemanticRole = 'paint' | 'lineart' | 'effect' | 'background';

export interface LayerSemanticTag {
  readonly category: PartCategory;
  readonly subPart: string;
  /** Optional 1-based slot index from naming like 配饰-1 / 服饰——2 */
  readonly slotIndex?: number;
  readonly label: string;
  readonly role: LayerSemanticRole;
  readonly source: 'naming' | 'vlm' | 'manual';
  readonly confidence: number;
}

export interface LayerLuminanceStats {
  /** 5th percentile luminance of opaque pixels [0..1] */
  readonly p5: number;
  /** 50th percentile (median) luminance of opaque pixels [0..1] */
  readonly p50: number;
  /** 95th percentile luminance of opaque pixels [0..1] */
  readonly p95: number;
}

export interface PsdLayerNode {
  readonly id: string;
  readonly name: string;
  /** Full hierarchical path e.g. "人物 / 头发 / 前发" */
  readonly path: string;
  readonly depth: number;
  readonly isGroup: boolean;
  readonly hidden: boolean;
  /** Effective visibility considering ancestor groups */
  readonly effectiveVisible: boolean;
  /** Layer opacity [0..1] */
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly clipping: boolean;
  readonly parentId: string | null;
  readonly childIds: readonly string[];
  /** Bounds in full-resolution PSD coordinates */
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly hasPixels: boolean;
  /** Preview-scale pixel buffer (RGBA Uint8ClampedArray) for fast WebGL2 rendering */
  readonly previewPixels?: Uint8ClampedArray;
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly previewLeft: number;
  readonly previewTop: number;
  /** Quick representative hex swatch for layer list display */
  readonly dominantHex?: string;
  /** Opaque pixel luminance distribution for Auto-Range gradient map anchoring */
  readonly luminanceStats?: LayerLuminanceStats;
}

export interface PsdDocumentModel {
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly width: number;
  readonly height: number;
  readonly previewScale: number;
  readonly previewWidth: number;
  readonly previewHeight: number;
  /** Layers in tree order (top-most first for UI layer list) */
  readonly layers: readonly PsdLayerNode[];
  /** Render order (bottom-most first) of leaf layers that have pixel data */
  readonly renderOrderIds: readonly string[];
  /** Disk-backed File/Blob reference (0 MB JS heap) read on-demand during full-res export */
  readonly sourceFile: Blob;
}

export interface ColorCardImage {
  readonly fileName: string;
  readonly width: number;
  readonly height: number;
  readonly objectUrl: string;
  readonly imageData: ImageData;
}

export interface AnalysisResult {
  readonly engine: 'vlm' | 'local';
  readonly modelLabel?: string;
  readonly globalNotes: string;
  readonly parts: readonly ColorPart[];
  readonly missingColors: readonly MissingColorCluster[];
  readonly ignoredRegions: readonly IgnoredRegion[];
  readonly warnings: readonly string[];
  readonly elapsedMs: number;
}

export type VisionProtocol = 'openai-compatible' | 'gemini';

export interface VisionProviderConfig {
  readonly protocol: VisionProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** Optional passcode sent via X-Proxy-Passcode when using a self-hosted Cloudflare Worker proxy */
  readonly proxyPasscode: string;
  /** Preset ID for quick selection */
  readonly presetId: string;
}

export interface ExportPsdOptions {
  readonly keepOriginalBackup: boolean;
  readonly fileName: string;
}

export interface ExportPngOptions {
  readonly backgroundColor: string | null; // null = transparent
  readonly fileName: string;
}
