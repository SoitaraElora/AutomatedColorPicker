import type { BlendMode } from 'ag-psd';

export type CanvasToolId = 'select' | 'brush' | 'eraser' | 'bucket' | 'eyedropper';

export type BrushPresetId = 'hard-round' | 'soft-airbrush';

export type BucketReferenceMode = 'all-visible' | 'current-layer';

export interface PaintStrokePoint {
  /** Normalized document X coordinate [0..1] */
  readonly x: number;
  /** Normalized document Y coordinate [0..1] */
  readonly y: number;
  /** Pointer pressure [0..1] (true Apple Pencil pressure when pointerType === 'pen') */
  readonly pressure: number;
}

export interface StrokePaintOp {
  readonly kind: 'stroke';
  readonly id: string;
  readonly tool: 'brush' | 'eraser';
  readonly brushPreset: BrushPresetId;
  /** Fill color hex for brush strokes (unused for eraser) */
  readonly color: string;
  /** Brush diameter normalized against max(doc.width, doc.height) for lossless export scaling */
  readonly sizeRatio: number;
  /** Stroke opacity [0.05..1] */
  readonly opacity: number;
  /** Whether pressure comes from stylus hardware or velocity simulation */
  readonly simulatePressure: boolean;
  readonly points: readonly PaintStrokePoint[];
}

export interface FillPaintOp {
  readonly kind: 'fill';
  readonly id: string;
  /** Normalized seed X coordinate [0..1] */
  readonly x: number;
  /** Normalized seed Y coordinate [0..1] */
  readonly y: number;
  readonly color: string;
  /** Fill opacity [0.05..1] */
  readonly opacity: number;
  /** Color matching tolerance [0..100] */
  readonly tolerance: number;
  /** 'all-visible' = Procreate-style reference all visible layers (e.g. lineart); 'current-layer' = active layer only */
  readonly referenceMode: BucketReferenceMode;
  /** Anti-white-halo edge expansion in preview pixels (0..2), scaled proportionally on full-res export */
  readonly expandPx: number;
}

export type PaintOperation = StrokePaintOp | FillPaintOp;

export interface CustomLayerSpec {
  readonly id: string;
  readonly name: string;
  readonly blendMode: BlendMode;
  readonly opacity: number;
  readonly clipping: boolean;
  readonly hidden: boolean;
  readonly parentId: string | null;
  readonly depth: number;
}

export interface PaintToolSettings {
  readonly activeTool: CanvasToolId;
  readonly color: string;
  readonly brushPreset: BrushPresetId;
  readonly brushSizePx: number;
  readonly brushOpacity: number;
  readonly eraserPreset: BrushPresetId;
  readonly eraserSizePx: number;
  readonly eraserOpacity: number;
  readonly bucketReference: BucketReferenceMode;
  readonly bucketTolerance: number;
  readonly bucketOpacity: number;
  readonly bucketExpandPx: number;
}

export const DEFAULT_PAINT_SETTINGS: PaintToolSettings = {
  activeTool: 'select',
  color: '#D96B84',
  brushPreset: 'hard-round',
  brushSizePx: 22,
  brushOpacity: 1,
  eraserPreset: 'hard-round',
  eraserSizePx: 28,
  eraserOpacity: 1,
  bucketReference: 'all-visible',
  bucketTolerance: 32,
  bucketOpacity: 1,
  bucketExpandPx: 1,
};

let paintOpSeq = 0;

export function createPaintOpId(prefix: 'stroke' | 'fill' = 'stroke'): string {
  paintOpSeq += 1;
  return `${prefix}_${Date.now()}_${paintOpSeq}`;
}

export function createCustomLayerId(): string {
  paintOpSeq += 1;
  return `U_${Date.now()}_${paintOpSeq}`;
}
