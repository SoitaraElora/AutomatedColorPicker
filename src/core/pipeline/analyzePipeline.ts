import { Effect } from 'effect';
import {
  analyzeColorCardLocally,
  scanMissingColors,
} from '../color/coverage.ts';
import { clamp01 } from '../color/oklab.ts';
import {
  detectBackgroundProfile,
  detectEdgeWasteRegions,
  sampleColorsFromRegion,
  samplePixelPatch,
} from '../color/sampler.ts';
import {
  extractInitialLayerSemantics,
  matchPartsToSemanticLayers,
} from '../psd/layerSemantics.ts';
import type {
  AnalysisResult,
  ColorPart,
  IgnoredRegion,
  LayerSemanticTag,
  NormalizedPoint,
  NormalizedRect,
  PsdLayerNode,
  VisionProviderConfig,
} from '../types.ts';
import { isVlmConfigured, requestVlmAnalysisEffect } from '../vision/vlmClient.ts';

function normalizeRect(r: NormalizedRect): NormalizedRect {
  const x = clamp01(r.x);
  const y = clamp01(r.y);
  const w = clamp01(Math.max(0.02, Math.min(1 - x, r.width)));
  const h = clamp01(Math.max(0.02, Math.min(1 - y, r.height)));
  return { x, y, width: w, height: h };
}

function rectsOverlapHeavily(a: NormalizedRect, b: NormalizedRect): boolean {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.width, b.x + b.width);
  const iy1 = Math.min(a.y + a.height, b.y + b.height);
  if (ix1 <= ix0 || iy1 <= iy0) return false;
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 && inter / minArea > 0.55;
}

export interface AnalyzeCardInput {
  readonly imageData: ImageData;
  readonly psdLayers: readonly PsdLayerNode[];
  readonly layerTags?: Record<string, LayerSemanticTag>;
  readonly visionConfig: VisionProviderConfig;
  readonly mode: 'auto' | 'vlm' | 'local';
}

/**
 * Master Effect-TS Analysis Pipeline:
 * 1. Estimates card background profile.
 * 2. Runs Universal VLM (if configured & requested) OR falls back cleanly to local OKLab analyzer.
 * 3. Ground-truths every VLM part via local pixel sampling (eliminates AI hex drift!).
 * 4. Merges waste/text/border ignored regions.
 * 5. Runs anti-omission global scan to catch any unassigned colors ("疑似遗漏色").
 * 6. Reconciles PSD layer bindings via semantic tags (protecting lineart/effect/background & untagged generic layers).
 */
export function runColorCardAnalysisPipeline(
  input: AnalyzeCardInput,
): Effect.Effect<AnalysisResult> {
  return Effect.gen(function* () {
    const startedAt = performance.now();
    const bg = detectBackgroundProfile(input.imageData);
    const warnings: string[] = [];
    const effectiveLayerTags = input.layerTags ?? extractInitialLayerSemantics(input.psdLayers);

    const shouldTryVlm =
      input.mode === 'vlm' || (input.mode === 'auto' && isVlmConfigured(input.visionConfig));

    if (shouldTryVlm && isVlmConfigured(input.visionConfig)) {
      const vlmOutcome = yield* requestVlmAnalysisEffect(
        input.visionConfig,
        input.imageData,
        input.psdLayers,
        effectiveLayerTags,
      ).pipe(
        Effect.map((data) => ({ ok: true as const, data })),
        Effect.catch((err) =>
          Effect.succeed({
            ok: false as const,
            errorMessage: err.message,
          }),
        ),
      );

      if (vlmOutcome.ok) {
        const vlm = vlmOutcome.data;
        // Only allow VLM auto-binding to leaf pixel layers that have an explicit paintable semantic tag
        const paintableTaggedLayerIds = new Set(
          input.psdLayers
            .filter((l) => !l.isGroup && l.hasPixels && effectiveLayerTags[l.id]?.role === 'paint')
            .map((l) => l.id),
        );

        // Combine VLM ignored regions with local edge-banner detection
        const vlmIgnored: IgnoredRegion[] = (vlm.ignoredRegions ?? []).map((ig, idx) => {
          const rect = normalizeRect(ig.region);
          const sample = samplePixelPatch(
            input.imageData,
            { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
            2,
          );
          return {
            id: `vlm_ig_${idx + 1}`,
            kind: ig.kind,
            reason: ig.reason,
            region: rect,
            sampleHex: sample.hex,
          };
        });

        // Guard against local heuristic `waste_top_banner` falsely masking the top row of a
        // swatch-chart (e.g. 头发 row!) or any region containing VLM-detected color parts!
        const normalizedVlmPartRects = vlm.parts.map((vp) => normalizeRect(vp.region));
        const allVlmPoints: NormalizedPoint[] = vlm.parts.flatMap((vp) =>
          (vp.samplePoints ?? []).map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) })),
        );
        const overlapsAnyVlmPart = (box: NormalizedRect): boolean => {
          if (normalizedVlmPartRects.some((pr) => rectsOverlapHeavily(pr, box))) return true;
          return allVlmPoints.some(
            (pt) =>
              pt.x >= box.x &&
              pt.x <= box.x + box.width &&
              pt.y >= box.y &&
              pt.y <= box.y + box.height,
          );
        };

        const localWaste =
          vlm.cardLayout === 'swatch-chart'
            ? []
            : detectEdgeWasteRegions(input.imageData, bg).filter(
                (lw) => lw.kind === 'border' && !overlapsAnyVlmPart(lw.region),
              );
        const mergedIgnored: IgnoredRegion[] = [...vlmIgnored];
        for (const lw of localWaste) {
          if (!mergedIgnored.some((ig) => rectsOverlapHeavily(ig.region, lw.region))) {
            mergedIgnored.push(lw);
          }
        }

        const wasteColorHexes = (vlm.wasteColors ?? []).filter((h) =>
          /^#?[0-9a-fA-F]{6}$/.test(h.trim()),
        );

        // Ground-truth every VLM part against exact local PNG pixels
        const rawParts: ColorPart[] = vlm.parts.map((vp, idx) => {
          const region = normalizeRect(vp.region);
          const samplePoints = (vp.samplePoints ?? []).map((p) => ({
            x: clamp01(p.x),
            y: clamp01(p.y),
            ...(p.label?.trim() ? { label: p.label.trim() } : {}),
          }));

          const exactColors = sampleColorsFromRegion(
            input.imageData,
            region,
            samplePoints,
            bg,
            mergedIgnored,
            vp.aiColors ?? [],
            Math.max(4, samplePoints.length),
            {
              cardLayout: vlm.cardLayout,
              wasteColorHexes,
            },
          );

          const anchor: NormalizedPoint =
            exactColors[Math.floor(exactColors.length / 2)]?.point ??
            samplePoints[0] ?? {
              x: clamp01(region.x + region.width / 2),
              y: clamp01(region.y + region.height / 2),
            };

          const vlmSuggested = (vp.suggestedPsdLayerIds ?? []).filter((id) =>
            paintableTaggedLayerIds.has(id),
          );

          return {
            id: `vlm_part_${idx + 1}`,
            category: vp.category,
            subPart: vp.subPart || '其他',
            label: vp.label || vp.subPart || `部位 ${idx + 1}`,
            notes: vp.notes?.trim() ?? '',
            region,
            anchor,
            colors: exactColors,
            mappedLayerIds: vlmSuggested,
            confidence: clamp01(vp.confidence ?? 0.88),
            source: 'vlm',
          };
        });

        // Fill remaining unpaired parts using slot-aware semantic matching
        const semanticPairs = matchPartsToSemanticLayers(
          rawParts,
          input.psdLayers,
          effectiveLayerTags,
        );
        const parts: ColorPart[] = rawParts.map((part) => {
          if (part.mappedLayerIds.length > 0) return part;
          return {
            ...part,
            mappedLayerIds: semanticPairs.get(part.id) ?? [],
          };
        });

        // Anti-omission global coverage scan (ignoring uniform swatch-border wasteColors)
        const missingColors = scanMissingColors(
          input.imageData,
          parts,
          bg,
          mergedIgnored,
          0.095,
          wasteColorHexes,
        );

        return {
          engine: 'vlm',
          modelLabel: input.visionConfig.model,
          globalNotes: vlm.globalNotes?.trim() ?? '',
          parts,
          missingColors,
          ignoredRegions: mergedIgnored,
          warnings,
          elapsedMs: Math.round(performance.now() - startedAt),
        };
      }

      // Graceful fallback to local OKLab engine with clear warning toast
      warnings.push(
        `AI 视觉识别未能完成（${vlmOutcome.errorMessage}），已自动回退至本地离线 OKLab 精准识色引擎。`,
      );
    }

    const localResult = analyzeColorCardLocally(input.imageData, bg, input.psdLayers);
    const localSemanticPairs = matchPartsToSemanticLayers(
      localResult.parts,
      input.psdLayers,
      effectiveLayerTags,
    );
    const pairedLocalParts: ColorPart[] = localResult.parts.map((part) => ({
      ...part,
      mappedLayerIds: localSemanticPairs.get(part.id) ?? [],
    }));

    return {
      engine: 'local',
      globalNotes: localResult.globalNotes,
      parts: pairedLocalParts,
      missingColors: localResult.missingColors,
      ignoredRegions: localResult.ignoredRegions,
      warnings,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  });
}
