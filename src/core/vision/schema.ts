import { Schema } from 'effect';
import { PART_CATEGORIES } from '../types.ts';

export const VlmPointSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  label: Schema.optionalKey(Schema.String),
});

export const VlmRegionSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});

export const VlmPartSchema = Schema.Struct({
  category: Schema.Literals(PART_CATEGORIES),
  subPart: Schema.String,
  label: Schema.String,
  notes: Schema.optionalKey(Schema.String),
  region: VlmRegionSchema,
  samplePoints: Schema.optionalKey(Schema.Array(VlmPointSchema)),
  aiColors: Schema.optionalKey(Schema.Array(Schema.String)),
  suggestedPsdLayerIds: Schema.optionalKey(Schema.Array(Schema.String)),
  confidence: Schema.optionalKey(Schema.Number),
});

export const VlmIgnoredRegionSchema = Schema.Struct({
  kind: Schema.Literals(['text', 'watermark', 'border', 'background', 'waste']),
  reason: Schema.String,
  region: VlmRegionSchema,
});

export const VlmAnalysisResponseSchema = Schema.Struct({
  cardLayout: Schema.optionalKey(Schema.Literals(['chibi', 'swatch-chart', 'mixed'])),
  globalNotes: Schema.optionalKey(Schema.String),
  wasteColors: Schema.optionalKey(Schema.Array(Schema.String)),
  ignoredRegions: Schema.optionalKey(Schema.Array(VlmIgnoredRegionSchema)),
  parts: Schema.Array(VlmPartSchema),
});

export type VlmAnalysisResponse = Schema.Schema.Type<typeof VlmAnalysisResponseSchema>;
