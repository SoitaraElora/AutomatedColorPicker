import type { BlendMode } from 'ag-psd';
import { Effect } from 'effect';
import { Image as ImageIcon, Layers, Palette } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyPartColorAdjustmentToSnapshot,
  applyPartColorDeletionToSnapshot,
  countLayersUsingPartColor,
  type PinColorAdjustmentInput,
  type PinColorDeletionInput,
} from './core/color/adjustColorSync.ts';
import { synthesizeGradientMapFromColors } from './core/color/gradient.ts';
import { buildProcreateSwatchesFile } from './core/color/procreateSwatches.ts';
import { detectBackgroundProfile, sampleColorsFromRegion } from './core/color/sampler.ts';
import {
  decodeColorCardEffect,
  stripFileExt,
  triggerBlobDownload,
} from './core/fileHelpers.ts';
import {
  createCustomLayerId,
  DEFAULT_PAINT_SETTINGS,
  type CustomLayerSpec,
  type PaintOperation,
  type PaintToolSettings,
} from './core/paint/paintTypes.ts';
import { runColorCardAnalysisPipeline } from './core/pipeline/analyzePipeline.ts';
import { getProcreateBlendModeLabel } from './core/psd/blendModes.ts';
import {
  findMatchingPartForLayerTag,
  resolvePartColorsForLayer,
} from './core/psd/dynamicPurposes.ts';
import {
  extractInitialLayerSemantics,
  formatLayerNameWithPurpose,
  matchPartsToSemanticLayers,
} from './core/psd/layerSemantics.ts';
import {
  getEffectiveLeafOrderTopToBottom,
  insertLayerIdAbove,
  moveLayerIdInOrder,
  resolveEffectiveLayerStack,
} from './core/psd/layerStack.ts';
import {
  exportBakedPsdEffect,
  exportFullResPngEffect,
  parsePsdEffect,
} from './core/psd/psdService.ts';
import type {
  ColorCardImage,
  ColorPart,
  GradientRampDirection,
  IgnoredRegion,
  LayerSemanticTag,
  MissingColorCluster,
  NormalizedPoint,
  PsdDocumentModel,
  SampledColor,
  VisionProviderConfig,
} from './core/types.ts';
import { identifyPsdLayersViaVlmEffect } from './core/vision/layerVisionClient.ts';
import { isVlmConfigured } from './core/vision/vlmClient.ts';
import {
  generateDemoColorCardBlob,
  generateDemoPsdBuffer,
} from './demo/demoGenerator.ts';
import {
  loadAutoRange,
  loadRampDirection,
  loadVisionConfig,
  saveAutoRange,
  saveRampDirection,
  saveVisionConfig,
} from './state/settingsStorage.ts';
import {
  computePsdFingerprint,
  loadCachedTemplateSemantics,
  saveCachedTemplateSemantics,
} from './state/templateCache.ts';
import { usePwaUpdater } from './pwa/usePwaUpdater.ts';
import {
  EMPTY_STUDIO_SNAPSHOT,
  useStudioHistory,
  type EditOptions,
  type StudioSnapshot,
} from './state/useStudioHistory.ts';
import { AiSettingsModal } from './ui/components/AiSettingsModal.tsx';
import {
  ColorCardPanel,
  type EyedropperIntent,
} from './ui/components/ColorCardPanel.tsx';
import { ExportModal } from './ui/components/ExportModal.tsx';
import { LayerGradientPanel } from './ui/components/LayerGradientPanel.tsx';
import type { LayerPurposeSaveMeta } from './ui/components/LayerPurposeEditor.tsx';
import { PalettePanel } from './ui/components/PalettePanel.tsx';
import { PsdCanvasPanel } from './ui/components/PsdCanvasPanel.tsx';
import { TopBar } from './ui/components/TopBar.tsx';

interface ToastMessage {
  readonly id: number;
  readonly text: string;
}

type MobileTab = 'card' | 'canvas' | 'layers';

/**
 * When transitioning from grouped PSD tree into a flat custom/reordered stack,
 * freezes ancestor-hidden leaf layers into visibilityOverrides so hidden PSD folders
 * never unexpectedly pop visible.
 */
function preserveHiddenGroupVisibility(
  doc: PsdDocumentModel,
  prevVisibility: Record<string, boolean>,
): Record<string, boolean> {
  const byId = new Map(doc.layers.map((l) => [l.id, l]));
  const ownVis = (id: string): boolean => {
    if (Object.prototype.hasOwnProperty.call(prevVisibility, id)) {
      return prevVisibility[id];
    }
    return !(byId.get(id)?.hidden ?? false);
  };

  let nextVis = prevVisibility;
  for (const l of doc.layers) {
    if (l.isGroup || !l.parentId) continue;
    if (!ownVis(l.id)) continue;
    let curParent: string | null = l.parentId;
    while (curParent) {
      if (!ownVis(curParent)) {
        if (nextVis === prevVisibility) {
          nextVis = { ...prevVisibility };
        }
        nextVis[l.id] = false;
        break;
      }
      curParent = byId.get(curParent)?.parentId ?? null;
    }
  }
  return nextVis;
}

export function App() {
  const [psdDoc, setPsdDoc] = useState<PsdDocumentModel | null>(null);
  const [colorCard, setColorCard] = useState<ColorCardImage | null>(null);
  const [visionConfig, setVisionConfig] = useState<VisionProviderConfig>(() =>
    loadVisionConfig(),
  );
  const [rampDirection, setRampDirection] = useState<GradientRampDirection>(() =>
    loadRampDirection(),
  );
  const [autoRange, setAutoRange] = useState<boolean>(() => loadAutoRange());

  // Unified Undo / Redo creative workspace history
  const history = useStudioHistory();
  const {
    parts,
    missingColors,
    ignoredRegions,
    globalNotes,
    gradientMaps,
    visibilityOverrides,
    blendModeOverrides,
    opacityOverrides,
    clippingOverrides,
    layerTags,
    customLayers,
    layerOrderOverride,
    layerPaintOps,
  } = history.present;

  // Ephemeral selection & tool UI state (not polled into undo snapshots)
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [highlightedMissingId, setHighlightedMissingId] = useState<string | null>(null);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [activeStopId, setActiveStopId] = useState<string | null>(null);
  const [eyedropperIntent, setEyedropperIntent] = useState<EyedropperIntent>({ mode: 'idle' });
  const [cardCollapsed, setCardCollapsed] = useState(false);
  const [paintSettings, setPaintSettings] = useState<PaintToolSettings>(DEFAULT_PAINT_SETTINGS);

  // Unified resolved layer stack (combines PSD layers, custom layers, drag-order, Procreate blend modes, paint ops)
  const layerStack = useMemo(
    () =>
      resolveEffectiveLayerStack(psdDoc, {
        visibilityOverrides,
        blendModeOverrides,
        opacityOverrides,
        clippingOverrides,
        customLayers,
        layerOrderOverride,
        layerPaintOps,
      }),
    [
      psdDoc,
      visibilityOverrides,
      blendModeOverrides,
      opacityOverrides,
      clippingOverrides,
      customLayers,
      layerOrderOverride,
      layerPaintOps,
    ],
  );

  // Async & modal statuses
  const [isParsingPsd, setIsParsingPsd] = useState(false);
  const [parseProgress, setParseProgress] = useState<{
    readonly completed: number;
    readonly total: number;
  } | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isIdentifyingLayers, setIsIdentifyingLayers] = useState(false);
  const [isExporting, setIsExporting] = useState<'psd' | 'png' | 'swatches' | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<MobileTab>('canvas');
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const toastSeq = useRef(0);
  const pushToast = useCallback((text: string, durationMs = 3800) => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToasts((prev) => [...prev.slice(-2), { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, durationMs);
  }, []);

  const pwaUpdater = usePwaUpdater(Boolean(psdDoc || colorCard));
  const handleManualCheckUpdate = useCallback(async () => {
    const result = await pwaUpdater.checkForUpdate(true);
    if (result === 'update-available') {
      pushToast('检测到新部署版本！点击右上角「更新新版」即可立刻切换', 4500);
    } else if (result === 'up-to-date') {
      pushToast(`当前已是最新版本 (${pwaUpdater.currentVersion})`, 2600);
    } else {
      pushToast('当前处于离线模式或无法连接更新清单', 3200);
    }
  }, [pwaUpdater, pushToast]);

  // Undo / Redo handlers with concise toast feedback
  const handleUndo = useCallback(() => {
    const label = history.undo();
    if (label) {
      pushToast(`已撤回：${label}`, 2200);
    }
  }, [history, pushToast]);

  const handleRedo = useCallback(() => {
    const label = history.redo();
    if (label) {
      pushToast(`已重做：${label}`, 2200);
    }
  }, [history, pushToast]);

  // Global keyboard shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;

      // Do not hijack native text undo while actively typing inside text inputs / textareas
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'TEXTAREA') return;
        if (tag === 'INPUT') {
          const inputType = (target as HTMLInputElement).type;
          if (inputType === 'text' || inputType === 'url' || inputType === 'password' || inputType === 'search') {
            return;
          }
        }
      }

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (history.canUndo) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (history.canRedo) {
          e.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [history.canUndo, history.canRedo, handleUndo, handleRedo]);

  // Clean up colorCard ObjectURL on unmount or swap
  useEffect(() => {
    const url = colorCard?.objectUrl;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [colorCard?.objectUrl]);

  const activeMapCount = Object.values(gradientMaps).filter(
    (gm) => gm.enabled && gm.strength > 0,
  ).length;

  // === Import PSD via Streaming Effect-TS Web Worker Service (0 MB main-thread copy) ===
  const loadPsdFromBlob = useCallback(
    async (fileName: string, file: Blob) => {
      setIsParsingPsd(true);
      setParseProgress(null);
      const outcome = await Effect.runPromise(
        parsePsdEffect(fileName, file, {
          onProgress: (completed, total) => setParseProgress({ completed, total }),
        }).pipe(
          Effect.map((doc) => ({ ok: true as const, doc })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        ),
      );
      setIsParsingPsd(false);
      setParseProgress(null);

      if (!outcome.ok) {
        pushToast(outcome.message, 6800);
        return null;
      }

      const doc = outcome.doc;
      setPsdDoc(doc);

      // Track A (0 Token): Parse fuzzy-hyphen naming rules + load cached template fingerprint tags
      const namingTags = extractInitialLayerSemantics(doc.layers);
      const fingerprint = computePsdFingerprint(doc);
      const cachedTags = loadCachedTemplateSemantics(fingerprint);
      const validLeafIds = new Set(
        doc.layers.filter((l) => !l.isGroup && l.hasPixels).map((l) => l.id),
      );

      const mergedTags: Record<string, LayerSemanticTag> = { ...namingTags };
      let cachedHitCount = 0;
      if (cachedTags) {
        for (const [id, tag] of Object.entries(cachedTags)) {
          if (!validLeafIds.has(id)) continue;
          // Preserve cached manual/AI tags, or naming tags if present
          if (tag.source === 'manual' || tag.source === 'vlm' || !mergedTags[id]) {
            mergedTags[id] = tag;
            cachedHitCount += 1;
          }
        }
      }

      const repaintedParts = (() => {
        if (history.present.parts.length === 0) return [];
        const semanticPairs = matchPartsToSemanticLayers(
          history.present.parts,
          doc.layers,
          mergedTags,
        );
        return history.present.parts.map((part) => ({
          ...part,
          mappedLayerIds: semanticPairs.get(part.id) ?? [],
        }));
      })();

      // Reset undo stack cleanly for the new PSD while preserving any already-analyzed color card parts
      history.resetHistory({
        ...EMPTY_STUDIO_SNAPSHOT,
        parts: repaintedParts,
        missingColors: history.present.missingColors,
        ignoredRegions: history.present.ignoredRegions,
        globalNotes: history.present.globalNotes,
        layerTags: mergedTags,
      });

      const firstLeaf =
        doc.layers.find(
          (l) => !l.isGroup && l.hasPixels && mergedTags[l.id]?.role === 'paint' && mergedTags[l.id]?.category === 'hair',
        ) ??
        doc.layers.find((l) => !l.isGroup && l.hasPixels && mergedTags[l.id]?.role === 'paint') ??
        doc.layers.find((l) => !l.isGroup && l.hasPixels) ??
        null;
      setSelectedLayerId(firstLeaf?.id ?? null);

      const untaggedCount = doc.layers.filter(
        (l) => !l.isGroup && l.hasPixels && !mergedTags[l.id],
      ).length;
      const sizeMb = (doc.fileSizeBytes / (1024 * 1024)).toFixed(1);
      const semanticHint =
        cachedHitCount > 0
          ? `· 命中模板缓存 ${cachedHitCount} 层`
          : untaggedCount > 0
            ? `· ${untaggedCount} 层未命名，可点「AI 识图层」`
            : `· 全部命名自动识别完成`;
      pushToast(
        `已导入 PSD「${fileName}」（${sizeMb} MB · ${doc.width}×${doc.height} · ${doc.renderOrderIds.length} 层 ${semanticHint}）`,
        4600,
      );
      return { doc, layerTags: mergedTags };
    },
    [history, pushToast],
  );

  const handleImportPsdFile = useCallback(
    async (file: File) => {
      await loadPsdFromBlob(file.name, file);
    },
    [loadPsdFromBlob],
  );

  // === Import Color Card PNG ===
  const loadColorCardFromBlob = useCallback(
    async (blob: Blob, fileName: string) => {
      const outcome = await Effect.runPromise(
        decodeColorCardEffect(blob, fileName).pipe(
          Effect.map((img) => ({ ok: true as const, img })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        ),
      );
      if (!outcome.ok) {
        pushToast(outcome.message, 5500);
        return null;
      }
      setColorCard(outcome.img);
      pushToast(`已导入色卡「${fileName}」，点击「智能识色配对」开始识别`);
      return outcome.img;
    },
    [pushToast],
  );

  const handleImportCardFile = useCallback(
    async (file: File) => {
      await loadColorCardFromBlob(file, file.name);
    },
    [loadColorCardFromBlob],
  );

  // === Track B: AI Contact Sheet Semantic Layer Identification (1024×1024 Grid + Template Cache) ===
  const handleIdentifyLayersWithAi = useCallback(
    async (scanAll = false) => {
      if (!psdDoc) return;
      if (!isVlmConfigured(visionConfig)) {
        setAiModalOpen(true);
        pushToast('请先配置通用视觉 AI 接口（如 Gemini Flash-Lite），即可一键识别未命名 PSD 图层', 4800);
        return;
      }

      const allPixelLayers = psdDoc.layers.filter((l) => !l.isGroup && l.hasPixels);
      const untagged = allPixelLayers.filter((l) => !layerTags[l.id]);
      const targets = !scanAll && untagged.length > 0 ? untagged : allPixelLayers;
      if (targets.length === 0) return;

      setIsIdentifyingLayers(true);
      const outcome = await Effect.runPromise(
        identifyPsdLayersViaVlmEffect(visionConfig, psdDoc, targets).pipe(
          Effect.map((data) => ({ ok: true as const, data })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        ),
      );
      setIsIdentifyingLayers(false);

      if (!outcome.ok) {
        pushToast(`AI 识别 PSD 图层失败：${outcome.message}`, 6000);
        return;
      }

      const recognizedCount = Object.keys(outcome.data.tags).length;
      const mergedTags: Record<string, LayerSemanticTag> = {
        ...layerTags,
        ...outcome.data.tags,
      };
      saveCachedTemplateSemantics(computePsdFingerprint(psdDoc), mergedTags);

      history.applyEdit('AI 识别 PSD 图层语义', (prev) => {
        if (prev.parts.length === 0) {
          return { ...prev, layerTags: mergedTags };
        }
        const semanticPairs = matchPartsToSemanticLayers(prev.parts, psdDoc.layers, mergedTags);
        return {
          ...prev,
          layerTags: mergedTags,
          parts: prev.parts.map((p) => {
            // Keep existing valid paintable bindings; fill unpaired parts cleanly
            const existingValid = p.mappedLayerIds.filter(
              (id) => mergedTags[id]?.role === 'paint',
            );
            return {
              ...p,
              mappedLayerIds:
                existingValid.length > 0 ? existingValid : (semanticPairs.get(p.id) ?? []),
            };
          }),
        };
      });

      pushToast(
        `AI 图层识别完成（${outcome.data.sheetCount} 张拼图 · 识别 ${recognizedCount} 层），已写入模板缓存，下次复用 0 Token`,
        4800,
      );
    },
    [psdDoc, visionConfig, layerTags, history, pushToast],
  );

  // === Manual Semantic Layer Tag Update (persisted to Template Cache, Auto-Paired to Color Card & Undo/Redo) ===
  const handleUpdateLayerTag = useCallback(
    (layerId: string, nextTag: LayerSemanticTag | null, meta?: LayerPurposeSaveMeta) => {
      if (!psdDoc) return;
      const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
      const label = nextTag
        ? `标记「${layerName}」为 ${nextTag.label}`
        : `清除「${layerName}」语义标签`;

      const nextTags: Record<string, LayerSemanticTag> = { ...layerTags };
      if (nextTag) {
        nextTags[layerId] = nextTag;
      } else {
        delete nextTags[layerId];
      }
      saveCachedTemplateSemantics(computePsdFingerprint(psdDoc), nextTags);

      // Determine if this paint tag corresponds to a live ColorCard part (explicit pick or semantic match)
      const explicitPart = meta?.bindPartId
        ? parts.find((p) => p.id === meta.bindPartId) ?? null
        : null;
      const matchedPart =
        nextTag && nextTag.role === 'paint'
          ? explicitPart ?? findMatchingPartForLayerTag(nextTag, parts)
          : null;

      history.applyEdit(label, (prev) => {
        const updatedTags: Record<string, LayerSemanticTag> = { ...prev.layerTags };
        if (nextTag) {
          updatedTags[layerId] = nextTag;
        } else {
          delete updatedTags[layerId];
        }

        // 1. Protected layer (lineart/effect/background) -> automatically unbind from all parts
        const isProtected = nextTag !== null && nextTag.role !== 'paint';
        if (isProtected) {
          return {
            ...prev,
            layerTags: updatedTags,
            parts: prev.parts.map((p) =>
              p.mappedLayerIds.includes(layerId)
                ? { ...p, mappedLayerIds: p.mappedLayerIds.filter((id) => id !== layerId) }
                : p,
            ),
          };
        }

        // 2. Paint layer matching a live ColorCard part -> auto-pair cleanly for immediate 1-click fill!
        if (nextTag && nextTag.role === 'paint') {
          const targetPartId =
            (meta?.bindPartId && prev.parts.some((p) => p.id === meta.bindPartId)
              ? meta.bindPartId
              : null) ?? findMatchingPartForLayerTag(nextTag, prev.parts)?.id;

          if (targetPartId) {
            return {
              ...prev,
              layerTags: updatedTags,
              parts: prev.parts.map((p) => {
                if (p.id === targetPartId) {
                  return p.mappedLayerIds.includes(layerId)
                    ? p
                    : { ...p, mappedLayerIds: [...p.mappedLayerIds, layerId] };
                }
                return p.mappedLayerIds.includes(layerId)
                  ? { ...p, mappedLayerIds: p.mappedLayerIds.filter((id) => id !== layerId) }
                  : p;
              }),
            };
          }
        }

        return {
          ...prev,
          layerTags: updatedTags,
        };
      });

      if (!nextTag) {
        pushToast(`已清除「${layerName}」的语义标签`, 2600);
      } else if (matchedPart) {
        pushToast(
          `已将「${layerName}」设为「${nextTag.label}」并自动配对至色卡「${matchedPart.label}」，点「一键套用」即可填色`,
          3800,
        );
      } else {
        pushToast(`已保存「${layerName}」语义标签：${nextTag.label}（已同步至模板缓存）`, 2600);
      }
    },
    [psdDoc, layerStack.uiLayers, layerTags, parts, history, pushToast],
  );

  // === Run Effect-TS Master Analysis Pipeline (auto-scans untagged PSD layers if VLM configured) ===
  const runAnalysisFor = useCallback(
    async (
      card: ColorCardImage,
      doc: PsdDocumentModel | null,
      cfg: VisionProviderConfig,
      options?: {
        readonly recordInHistory?: boolean;
        readonly initialLayerTags?: Record<string, LayerSemanticTag>;
      },
    ) => {
      setIsAnalyzing(true);
      let effectiveTags: Record<string, LayerSemanticTag> =
        options?.initialLayerTags ?? (doc ? history.present.layerTags : {});
      if (doc && Object.keys(effectiveTags).length === 0) {
        effectiveTags = extractInitialLayerSemantics(doc.layers);
      }

      // If VLM is configured and the PSD still has untagged pixel layers (e.g. "照片 3 副本 5"),
      // automatically run 1-shot Contact Sheet identification first and cache it for future 0-Token reuse!
      if (doc && isVlmConfigured(cfg)) {
        const untaggedLayers = doc.layers.filter(
          (l) => !l.isGroup && l.hasPixels && !effectiveTags[l.id],
        );
        if (untaggedLayers.length > 0) {
          setIsIdentifyingLayers(true);
          const layerScan = await Effect.runPromise(
            identifyPsdLayersViaVlmEffect(cfg, doc, untaggedLayers).pipe(
              Effect.map((data) => ({ ok: true as const, data })),
              Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
            ),
          );
          setIsIdentifyingLayers(false);
          if (layerScan.ok) {
            effectiveTags = { ...effectiveTags, ...layerScan.data.tags };
            saveCachedTemplateSemantics(computePsdFingerprint(doc), effectiveTags);
          } else {
            pushToast(`自动识别未命名 PSD 图层跳过：${layerScan.message}`, 5000);
          }
        }
      }

      const result = await Effect.runPromise(
        runColorCardAnalysisPipeline({
          imageData: card.imageData,
          psdLayers: doc?.layers ?? [],
          layerTags: effectiveTags,
          visionConfig: cfg,
          mode: 'auto',
        }),
      );
      setIsAnalyzing(false);

      const applyNext = (prev: StudioSnapshot): StudioSnapshot => ({
        ...prev,
        layerTags: effectiveTags,
        parts: [...result.parts],
        missingColors: [...result.missingColors],
        ignoredRegions: [...result.ignoredRegions],
        globalNotes: result.globalNotes,
      });

      if (options?.recordInHistory === false) {
        history.resetHistory(applyNext(history.present));
      } else {
        history.applyEdit('智能识色配对', applyNext);
      }

      setSelectedPartId(result.parts[0]?.id ?? null);
      setHighlightedMissingId(null);

      for (const w of result.warnings) {
        pushToast(w, 6000);
      }

      const engineTag =
        result.engine === 'vlm'
          ? `AI (${result.modelLabel ?? 'VLM'}) + 本地像素精校`
          : '本地离线 OKLab 引擎';
      pushToast(
        `${engineTag}完成：识别 ${result.parts.length} 个部位、屏蔽 ${result.ignoredRegions.length} 处废色、防漏检出 ${result.missingColors.length} 处疑似遗漏色 (${result.elapsedMs}ms)`,
      );
    },
    [history, pushToast],
  );

  const handleRunAnalysis = useCallback(async () => {
    if (!colorCard) return;
    await runAnalysisFor(colorCard, psdDoc, visionConfig, { recordInHistory: true });
  }, [colorCard, psdDoc, visionConfig, runAnalysisFor]);

  // === One-Click Built-in Demo Workspace ===
  const handleLoadDemo = useCallback(async () => {
    try {
      const demoPsd = generateDemoPsdBuffer();
      const demoBlob = new Blob([demoPsd.buffer], { type: 'image/vnd.adobe.photoshop' });
      const loaded = await loadPsdFromBlob(demoPsd.fileName, demoBlob);
      const demoCard = await generateDemoColorCardBlob();
      const card = await loadColorCardFromBlob(demoCard.blob, demoCard.fileName);
      if (card) {
        await runAnalysisFor(card, loaded?.doc ?? null, visionConfig, {
          recordInHistory: false,
          initialLayerTags: loaded?.layerTags,
        });
      }
    } catch (err) {
      pushToast(`载入示例工程失败：${err instanceof Error ? err.message : String(err)}`, 6000);
    }
  }, [loadPsdFromBlob, loadColorCardFromBlob, runAnalysisFor, visionConfig, pushToast]);

  // === Palette & Eyedropper Actions (all wired into Undo/Redo!) ===
  const handleUpdatePart = useCallback(
    (partId: string, patch: Partial<ColorPart>, label: string, options?: EditOptions) => {
      history.applyEdit(
        label,
        (prev) => ({
          ...prev,
          parts: prev.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)),
        }),
        options,
      );
    },
    [history],
  );

  const handleDeletePart = useCallback(
    (partId: string) => {
      const target = parts.find((p) => p.id === partId);
      history.applyEdit(`删除部位「${target?.label ?? ''}」`, (prev) => ({
        ...prev,
        parts: prev.parts.filter((p) => p.id !== partId),
      }));
      setSelectedPartId((cur) => (cur === partId ? null : cur));
    },
    [history, parts],
  );

  const handleRemoveColorFromPart = useCallback(
    (partId: string, colorIdx: number) => {
      history.applyEdit('移除部位色块', (prev) => ({
        ...prev,
        parts: prev.parts.map((p) => {
          if (p.id !== partId || p.colors.length <= 1) return p;
          return { ...p, colors: p.colors.filter((_, i) => i !== colorIdx) };
        }),
      }));
    },
    [history],
  );

  const handleApplyPartToMappedLayers = useCallback(
    (part: ColorPart) => {
      if (part.mappedLayerIds.length === 0 || part.colors.length === 0) return;
      const layerMap = new Map(layerStack.uiLayers.map((l) => [l.id, l]));
      history.applyEdit(`套用「${part.label}」渐变`, (prev) => {
        const nextMaps = { ...prev.gradientMaps };
        for (const layerId of part.mappedLayerIds) {
          const targetLayer = layerMap.get(layerId);
          const effectiveColors = resolvePartColorsForLayer(part, prev.layerTags[layerId]);
          nextMaps[layerId] = synthesizeGradientMapFromColors(effectiveColors, {
            style: prev.gradientMaps[layerId]?.presetStyle ?? 'natural',
            sourcePartId: part.id,
            existingStrength: prev.gradientMaps[layerId]?.strength ?? 1,
            targetLuminance: autoRange ? targetLayer?.luminanceStats : undefined,
          });
        }
        return { ...prev, gradientMaps: nextMaps };
      });
      setSelectedLayerId(part.mappedLayerIds[0]);
      pushToast(
        `已将「${part.label}」渐变映射套用到 ${part.mappedLayerIds.length} 个 PSD 图层${autoRange ? '（明度自适应锚定）' : ''}`,
      );
    },
    [layerStack.uiLayers, autoRange, history, pushToast],
  );

  const handleBatchApplyAllMapped = useCallback(() => {
    const layerMap = new Map(layerStack.uiLayers.map((l) => [l.id, l]));
    const appliedLayerIds = new Set<string>();
    const skippedProtectedIds = new Set<string>();

    for (const part of parts) {
      if (part.mappedLayerIds.length === 0 || part.colors.length === 0) continue;
      for (const layerId of part.mappedLayerIds) {
        const tag = layerTags[layerId];
        if (tag && tag.role !== 'paint') {
          skippedProtectedIds.add(layerId);
          continue;
        }
        appliedLayerIds.add(layerId);
      }
    }
    if (appliedLayerIds.size === 0) {
      pushToast(
        skippedProtectedIds.size > 0
          ? `未套用：所有绑定层均处于保护状态（线稿/特效/背景），请先检查图层标签`
          : '尚无已配对的色卡部位；可先点「AI 识图层」或手动绑定图层',
        4200,
      );
      return;
    }

    history.applyEdit('一键套用全部渐变', (prev) => {
      const nextMaps = { ...prev.gradientMaps };
      for (const part of prev.parts) {
        if (part.mappedLayerIds.length === 0 || part.colors.length === 0) continue;
        for (const layerId of part.mappedLayerIds) {
          const tag = prev.layerTags[layerId];
          if (tag && tag.role !== 'paint') continue;
          const targetLayer = layerMap.get(layerId);
          const effectiveColors = resolvePartColorsForLayer(part, tag);
          nextMaps[layerId] = synthesizeGradientMapFromColors(effectiveColors, {
            style: prev.gradientMaps[layerId]?.presetStyle ?? 'natural',
            sourcePartId: part.id,
            existingStrength: prev.gradientMaps[layerId]?.strength ?? 1,
            targetLuminance: autoRange ? targetLayer?.luminanceStats : undefined,
          });
        }
      }
      return { ...prev, gradientMaps: nextMaps };
    });

    const extraParts: string[] = [];
    if (autoRange) extraParts.push('明度自适应锚定');
    if (skippedProtectedIds.size > 0) extraParts.push(`已跳过 ${skippedProtectedIds.size} 个保护层`);
    pushToast(
      `一键套用完成：已为 ${appliedLayerIds.size} 个 PSD 图层生成渐变映射${extraParts.length > 0 ? `（${extraParts.join(' · ')}）` : ''}`,
    );
  }, [layerStack.uiLayers, autoRange, history, parts, layerTags, pushToast]);

  const handlePromoteMissingToPart = useCallback(
    (cluster: MissingColorCluster) => {
      const newColor: SampledColor = {
        hex: cluster.hex,
        r: cluster.r,
        g: cluster.g,
        b: cluster.b,
        lightness: cluster.lightness,
        point: cluster.anchor,
        weight: 1,
        role: 'base',
      };
      const draftPart: ColorPart = {
        id: `rescued_${Date.now().toString(36)}`,
        category: cluster.suggestedCategory,
        subPart: cluster.suggestedLabel,
        label: cluster.suggestedLabel,
        notes: '由防漏色扫描收录',
        region: cluster.region,
        anchor: cluster.anchor,
        colors: [newColor],
        mappedLayerIds: [],
        confidence: 0.9,
        source: 'rescued',
      };
      const mappedLayerIds = psdDoc
        ? (matchPartsToSemanticLayers([draftPart], psdDoc.layers, layerTags).get(draftPart.id) ?? [])
        : [];
      const newPart: ColorPart = { ...draftPart, mappedLayerIds };

      history.applyEdit(`收录遗漏色 ${cluster.hex}`, (prev) => ({
        ...prev,
        parts: [...prev.parts, newPart],
        missingColors: prev.missingColors.filter((m) => m.id !== cluster.id),
      }));
      setSelectedPartId(newPart.id);
      setHighlightedMissingId(null);
      pushToast(`已收录遗漏色 ${cluster.hex} 为「${newPart.label}」`);
    },
    [history, psdDoc, layerTags, pushToast],
  );

  const handleRescueWasteRegion = useCallback(
    (region: IgnoredRegion) => {
      if (!colorCard) return;
      const nextIgnored = ignoredRegions.filter((ig) => ig.id !== region.id);
      const bg = detectBackgroundProfile(colorCard.imageData);
      const sampled = sampleColorsFromRegion(
        colorCard.imageData,
        region.region,
        [
          {
            x: region.region.x + region.region.width / 2,
            y: region.region.y + region.region.height / 2,
          },
        ],
        bg,
        nextIgnored,
        region.sampleHex ? [region.sampleHex] : [],
        3,
      );
      const rescued: ColorPart | null =
        sampled.length > 0
          ? {
              id: `unmasked_${Date.now().toString(36)}`,
              category: 'other',
              subPart: '其他部件',
              label: `恢复色块 (${region.kind})`,
              notes: `从屏蔽区恢复：${region.reason}`,
              region: region.region,
              anchor: sampled[0].point ?? {
                x: region.region.x + region.region.width / 2,
                y: region.region.y + region.region.height / 2,
              },
              colors: sampled,
              mappedLayerIds: [],
              confidence: 0.85,
              source: 'rescued',
            }
          : null;

      history.applyEdit('恢复废色屏蔽区域', (prev) => ({
        ...prev,
        ignoredRegions: prev.ignoredRegions.filter((ig) => ig.id !== region.id),
        parts: rescued ? [...prev.parts, rescued] : prev.parts,
      }));
      if (rescued) {
        setSelectedPartId(rescued.id);
      }
      pushToast(`已解除「${region.reason}」的废色屏蔽并提取色块`);
    },
    [colorCard, ignoredRegions, history, pushToast],
  );

  const handleClickSwatch = useCallback(
    (hex: string) => {
      // Always sync tapped color-card swatch straight into Brush / Paint Bucket color
      setPaintSettings((prev) => (prev.color === hex ? prev : { ...prev, color: hex }));

      if (paintSettings.activeTool === 'brush' || paintSettings.activeTool === 'bucket') {
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(hex).catch(() => {});
        }
        pushToast(`已将画笔 / 油漆桶颜色设为 ${hex}`);
        return;
      }

      if (selectedLayerId && activeStopId && gradientMaps[selectedLayerId]) {
        history.applyEdit('填入色卡色块到渐变节点', (prev) => {
          const cur = prev.gradientMaps[selectedLayerId];
          if (!cur) return prev;
          return {
            ...prev,
            gradientMaps: {
              ...prev.gradientMaps,
              [selectedLayerId]: {
                ...cur,
                stops: cur.stops.map((s) => (s.id === activeStopId ? { ...s, hex } : s)),
              },
            },
          };
        });
        pushToast(`已将 ${hex} 填入当前选中的渐变节点（并同步到画笔色）`);
        return;
      }

      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(hex).catch(() => {});
      }
      pushToast(`已复制色号 ${hex}（已同步至画笔色）`);
    },
    [paintSettings.activeTool, selectedLayerId, activeStopId, gradientMaps, history, pushToast],
  );

  // === Procreate-style Layer Management & Painting Handlers (all wired into 60-step Undo/Redo) ===
  const handleChangePaintSettings = useCallback((patch: Partial<PaintToolSettings>) => {
    setPaintSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleCreateLayer = useCallback(() => {
    if (!psdDoc) return;
    const newId = createCustomLayerId();
    const existingNums = customLayers
      .map((c) => {
        const m = /^新建图层\s*(\d+)$/.exec(c.name.trim());
        return m ? Number(m[1]) : 0;
      })
      .filter((n) => n > 0);
    const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : customLayers.length + 1;
    const layerName = `新建图层 ${nextNum}`;

    const newSpec: CustomLayerSpec = {
      id: newId,
      name: layerName,
      blendMode: 'normal',
      opacity: 1,
      clipping: false,
      hidden: false,
      parentId: null,
      depth: 0,
    };

    history.applyEdit(`新建图层「${layerName}」`, (prev) => {
      const wasGrouped = prev.layerOrderOverride === null && prev.customLayers.length === 0;
      const nextVisibility = wasGrouped
        ? preserveHiddenGroupVisibility(psdDoc, prev.visibilityOverrides)
        : prev.visibilityOverrides;
      const curOrder = getEffectiveLeafOrderTopToBottom(
        psdDoc,
        prev.customLayers,
        prev.layerOrderOverride,
      );
      const nextOrder = insertLayerIdAbove(curOrder, newId, selectedLayerId);
      return {
        ...prev,
        visibilityOverrides: nextVisibility,
        customLayers: [...prev.customLayers, newSpec],
        layerOrderOverride: nextOrder,
      };
    });

    setSelectedLayerId(newId);
    pushToast(`已新建图层「${layerName}」，可用笔刷 / 橡皮 / 油漆桶直接绘制`);
  }, [psdDoc, customLayers, selectedLayerId, history, pushToast]);

  const handleDeleteCustomLayer = useCallback(
    (layerId: string) => {
      const target = customLayers.find((c) => c.id === layerId);
      if (!target) return;

      history.applyEdit(`删除图层「${target.name}」`, (prev) => {
        const nextCustom = prev.customLayers.filter((c) => c.id !== layerId);
        const nextOrder = prev.layerOrderOverride
          ? prev.layerOrderOverride.filter((id) => id !== layerId)
          : null;
        const nextPaint = { ...prev.layerPaintOps };
        delete nextPaint[layerId];
        const nextMaps = { ...prev.gradientMaps };
        delete nextMaps[layerId];
        const nextVis = { ...prev.visibilityOverrides };
        delete nextVis[layerId];
        const nextBlend = { ...prev.blendModeOverrides };
        delete nextBlend[layerId];
        const nextOpacity = { ...prev.opacityOverrides };
        delete nextOpacity[layerId];
        const nextClip = { ...prev.clippingOverrides };
        delete nextClip[layerId];
        const nextTags = { ...prev.layerTags };
        delete nextTags[layerId];

        return {
          ...prev,
          customLayers: nextCustom,
          layerOrderOverride: nextOrder,
          layerPaintOps: nextPaint,
          gradientMaps: nextMaps,
          visibilityOverrides: nextVis,
          blendModeOverrides: nextBlend,
          opacityOverrides: nextOpacity,
          clippingOverrides: nextClip,
          layerTags: nextTags,
          parts: prev.parts.map((p) =>
            p.mappedLayerIds.includes(layerId)
              ? { ...p, mappedLayerIds: p.mappedLayerIds.filter((id) => id !== layerId) }
              : p,
          ),
        };
      });

      if (selectedLayerId === layerId) {
        const fallback = layerStack.leafOrderTopToBottom.find((id) => id !== layerId) ?? null;
        setSelectedLayerId(fallback);
      }
      pushToast(`已删除图层「${target.name}」（可撤回）`, 2800);
    },
    [customLayers, selectedLayerId, layerStack.leafOrderTopToBottom, history, pushToast],
  );

  const handleRenameCustomLayer = useCallback(
    (layerId: string, name: string) => {
      history.applyEdit(
        `重命名图层为「${name || '未命名'}」`,
        (prev) => ({
          ...prev,
          customLayers: prev.customLayers.map((c) => (c.id === layerId ? { ...c, name } : c)),
        }),
        { coalesceKey: `rename-layer:${layerId}`, coalesceMs: 900 },
      );
    },
    [history],
  );

  const handleReorderLayers = useCallback(
    (activeId: string, overId: string) => {
      if (!psdDoc || activeId === overId) return;
      const movedName =
        layerStack.uiLayers.find((l) => l.id === activeId)?.name ?? '图层';
      history.applyEdit(`调整「${movedName}」图层顺序`, (prev) => {
        const wasGrouped = prev.layerOrderOverride === null && prev.customLayers.length === 0;
        const nextVisibility = wasGrouped
          ? preserveHiddenGroupVisibility(psdDoc, prev.visibilityOverrides)
          : prev.visibilityOverrides;
        const curOrder = getEffectiveLeafOrderTopToBottom(
          psdDoc,
          prev.customLayers,
          prev.layerOrderOverride,
        );
        const nextOrder = moveLayerIdInOrder(curOrder, activeId, overId);
        return {
          ...prev,
          visibilityOverrides: nextVisibility,
          layerOrderOverride: nextOrder,
        };
      });
    },
    [psdDoc, layerStack.uiLayers, history],
  );

  const handleUpdateLayerBlendMode = useCallback(
    (layerId: string, mode: BlendMode) => {
      const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
      const modeLabel = getProcreateBlendModeLabel(mode);
      history.applyEdit(`切换「${layerName}」混合模式为 ${modeLabel}`, (prev) => ({
        ...prev,
        blendModeOverrides: { ...prev.blendModeOverrides, [layerId]: mode },
      }));
    },
    [layerStack.uiLayers, history],
  );

  const handleUpdateLayerOpacity = useCallback(
    (layerId: string, opacity: number, options?: EditOptions) => {
      const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
      const clamped = Math.max(0, Math.min(1, opacity));
      history.applyEdit(
        `调节「${layerName}」不透明度 (${Math.round(clamped * 100)}%)`,
        (prev) => ({
          ...prev,
          opacityOverrides: { ...prev.opacityOverrides, [layerId]: clamped },
        }),
        options,
      );
    },
    [layerStack.uiLayers, history],
  );

  const handleToggleLayerClipping = useCallback(
    (layerId: string, clipping: boolean) => {
      const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
      history.applyEdit(`${clipping ? '开启' : '取消'}「${layerName}」剪贴蒙版`, (prev) => ({
        ...prev,
        clippingOverrides: { ...prev.clippingOverrides, [layerId]: clipping },
      }));
    },
    [layerStack.uiLayers, history],
  );

  const handleCommitPaintOp = useCallback(
    (layerId: string, op: PaintOperation, label: string) => {
      history.applyEdit(label, (prev) => ({
        ...prev,
        layerPaintOps: {
          ...prev.layerPaintOps,
          [layerId]: [...(prev.layerPaintOps[layerId] ?? []), op],
        },
      }));
    },
    [history],
  );

  const handleClearLayerPaint = useCallback(
    (layerId: string) => {
      const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
      history.applyEdit(`清空「${layerName}」绘制内容`, (prev) => {
        if (!prev.layerPaintOps[layerId]?.length) return prev;
        const nextPaint = { ...prev.layerPaintOps };
        delete nextPaint[layerId];
        return { ...prev, layerPaintOps: nextPaint };
      });
      pushToast(`已清空「${layerName}」上的绘制内容（可撤回）`, 2600);
    },
    [layerStack.uiLayers, history, pushToast],
  );

  const handlePickCanvasColor = useCallback(
    (hex: string) => {
      setPaintSettings((prev) => ({
        ...prev,
        color: hex,
        activeTool: prev.activeTool === 'eyedropper' ? 'brush' : prev.activeTool,
      }));
      pushToast(`已吸取画布颜色 ${hex}（已同步至画笔 / 油漆桶）`, 2600);
    },
    [pushToast],
  );

  const handleCardSampleComplete = useCallback(
    (
      point: NormalizedPoint,
      hex: string,
      rgb: { r: number; g: number; b: number },
      lightness: number,
    ) => {
      if (eyedropperIntent.mode === 'pick-gradient-stop') {
        const stopId = eyedropperIntent.stopId;
        if (selectedLayerId && gradientMaps[selectedLayerId]) {
          history.applyEdit('从色卡吸色到渐变节点', (prev) => {
            const cur = prev.gradientMaps[selectedLayerId];
            if (!cur) return prev;
            return {
              ...prev,
              gradientMaps: {
                ...prev.gradientMaps,
                [selectedLayerId]: {
                  ...cur,
                  stops: cur.stops.map((s) => (s.id === stopId ? { ...s, hex } : s)),
                },
              },
            };
          });
          pushToast(`已从色卡吸取 ${hex} 到渐变节点`);
        }
        setEyedropperIntent({ mode: 'idle' });
        return;
      }

      if (eyedropperIntent.mode === 'add-to-part') {
        const targetId = eyedropperIntent.partId;
        const added: SampledColor = {
          hex,
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          lightness,
          point,
          weight: 0.25,
          role: 'accent',
        };
        history.applyEdit(`补采颜色到「${eyedropperIntent.label}」`, (prev) => ({
          ...prev,
          parts: prev.parts.map((p) => {
            if (p.id !== targetId) return p;
            const hasCustomLabels = p.colors.some((c) => Boolean(c.label?.trim()));
            const nextColors = hasCustomLabels
              ? [...p.colors, added]
              : [...p.colors, added].sort((a, b) => a.lightness - b.lightness);
            return { ...p, colors: nextColors };
          }),
        }));
        pushToast(`已补采 ${hex} 到「${eyedropperIntent.label}」`);
        setEyedropperIntent({ mode: 'idle' });
        return;
      }

      if (eyedropperIntent.mode === 'create-part') {
        const selectedTag = selectedLayerId ? layerTags[selectedLayerId] : undefined;
        const canPrebindSelected =
          Boolean(selectedLayerId) && (!selectedTag || selectedTag.role === 'paint');
        const newPart: ColorPart = {
          id: `manual_${Date.now().toString(36)}`,
          category: 'other',
          subPart: '其他部件',
          label: `手动吸色 ${parts.length + 1}`,
          notes: '通过放大镜吸管精准采集',
          region: {
            x: Math.max(0, point.x - 0.04),
            y: Math.max(0, point.y - 0.04),
            width: 0.08,
            height: 0.08,
          },
          anchor: point,
          colors: [
            {
              hex,
              r: rgb.r,
              g: rgb.g,
              b: rgb.b,
              lightness,
              point,
              weight: 1,
              role: 'base',
            },
          ],
          mappedLayerIds: canPrebindSelected && selectedLayerId ? [selectedLayerId] : [],
          confidence: 1,
          source: 'manual',
        };
        history.applyEdit('吸色新建部位', (prev) => ({
          ...prev,
          parts: [...prev.parts, newPart],
        }));
        setSelectedPartId(newPart.id);
        pushToast(`已新增自定义吸色部位（${hex}）`);
        setEyedropperIntent({ mode: 'idle' });
      }
    },
    [eyedropperIntent, selectedLayerId, layerTags, gradientMaps, parts.length, history, pushToast],
  );

  // === Export Handlers (Full-Res PSD, Full-Res PNG, Procreate .swatches) ===
  const handleExportPsd = useCallback(
    async (keepOriginalBackup: boolean) => {
      if (!psdDoc) return;
      setIsExporting('psd');
      const outcome = await Effect.runPromise(
        exportBakedPsdEffect({
          doc: psdDoc,
          gradientMaps,
          visibilityOverrides,
          blendModeOverrides,
          opacityOverrides,
          clippingOverrides,
          customLayers,
          layerOrderOverride,
          layerPaintOps,
          keepOriginalBackup,
        }).pipe(
          Effect.map((blob) => ({ ok: true as const, blob })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        ),
      );
      setIsExporting(null);
      if (!outcome.ok) {
        pushToast(outcome.message, 6000);
        return;
      }
      const outName = `${stripFileExt(psdDoc.fileName)}_换色.psd`;
      triggerBlobDownload(outcome.blob, outName);
      pushToast(`分层 PSD 导出成功：${outName}`);
    },
    [
      psdDoc,
      gradientMaps,
      visibilityOverrides,
      blendModeOverrides,
      opacityOverrides,
      clippingOverrides,
      customLayers,
      layerOrderOverride,
      layerPaintOps,
      pushToast,
    ],
  );

  const handleExportPng = useCallback(
    async (backgroundColor: string | null) => {
      if (!psdDoc) return;
      setIsExporting('png');
      const outcome = await Effect.runPromise(
        exportFullResPngEffect({
          doc: psdDoc,
          gradientMaps,
          visibilityOverrides,
          blendModeOverrides,
          opacityOverrides,
          clippingOverrides,
          customLayers,
          layerOrderOverride,
          layerPaintOps,
          backgroundColor,
        }).pipe(
          Effect.map((blob) => ({ ok: true as const, blob })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message })),
        ),
      );
      setIsExporting(null);
      if (!outcome.ok) {
        pushToast(outcome.message, 6000);
        return;
      }
      const outName = `${stripFileExt(psdDoc.fileName)}_换色.png`;
      triggerBlobDownload(outcome.blob, outName);
      pushToast(`高清原分辨率 PNG 导出成功：${outName}`);
    },
    [
      psdDoc,
      gradientMaps,
      visibilityOverrides,
      blendModeOverrides,
      opacityOverrides,
      clippingOverrides,
      customLayers,
      layerOrderOverride,
      layerPaintOps,
      pushToast,
    ],
  );

  const handleExportSwatches = useCallback(() => {
    if (parts.length === 0) return;
    setIsExporting('swatches');
    try {
      const name = colorCard ? stripFileExt(colorCard.fileName) : 'ChromaMap色卡';
      const bytes = buildProcreateSwatchesFile(name, parts);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: 'application/zip' });
      triggerBlobDownload(blob, `${name}.swatches`);
      pushToast(`Procreate 色板导出成功：${name}.swatches`);
    } finally {
      setIsExporting(null);
    }
  }, [parts, colorCard, pushToast]);

  const handleCommitPinColorAdjustment = useCallback(
    (adjustment: PinColorAdjustmentInput) => {
      const targetPart = parts.find((p) => p.id === adjustment.partId);
      const partLabel = targetPart?.label ?? '部位';
      const syncedCount = countLayersUsingPartColor(
        gradientMaps,
        adjustment.partId,
        adjustment.oldHex,
      );
      const psdLayers = psdDoc?.layers ?? [];

      history.applyEdit(
        `微调「${partLabel}」取色 ${adjustment.oldHex}→${adjustment.nextHex}`,
        (prev) =>
          applyPartColorAdjustmentToSnapshot(prev, adjustment, psdLayers, autoRange).nextSnapshot,
      );

      pushToast(
        syncedCount > 0
          ? `已更新「${partLabel}」取色 ${adjustment.oldHex} → ${adjustment.nextHex}，并同步修改 ${syncedCount} 个已用 PSD 图层`
          : `已更新「${partLabel}」取色 ${adjustment.oldHex} → ${adjustment.nextHex}`,
        3800,
      );
    },
    [parts, gradientMaps, psdDoc, autoRange, history, pushToast],
  );

  const handleDeletePinColor = useCallback(
    (deletion: PinColorDeletionInput) => {
      const psdLayers = psdDoc?.layers ?? [];
      const preview = applyPartColorDeletionToSnapshot(
        history.present,
        deletion,
        psdLayers,
        autoRange,
      );
      if (preview.nextSnapshot === history.present) return;

      const label = preview.deletedWholePart
        ? `删除识别部位「${preview.partLabel}」`
        : `移除「${preview.partLabel}」色块 ${preview.deletedHex}`;

      history.applyEdit(
        label,
        (prev) =>
          applyPartColorDeletionToSnapshot(prev, deletion, psdLayers, autoRange).nextSnapshot,
      );

      if (preview.deletedWholePart) {
        setSelectedPartId((cur) => (cur === deletion.partId ? null : cur));
        pushToast(`已删除识别部位「${preview.partLabel}」(${preview.deletedHex})，可点击撤回还原`, 3600);
      } else {
        pushToast(
          preview.syncedLayerCount > 0
            ? `已移除「${preview.partLabel}」色块 ${preview.deletedHex}，并同步更新 ${preview.syncedLayerCount} 个已用 PSD 图层`
            : `已移除「${preview.partLabel}」色块 ${preview.deletedHex}（可撤回）`,
          3600,
        );
      }
    },
    [history, psdDoc, autoRange, pushToast],
  );

  return (
    <div className="studio-app">
      <TopBar
        psdName={psdDoc?.fileName ?? null}
        cardName={colorCard?.fileName ?? null}
        isParsingPsd={isParsingPsd}
        parseProgress={parseProgress}
        isAnalyzing={isAnalyzing}
        visionConfig={visionConfig}
        activeMapCount={activeMapCount}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        undoLabel={history.undoLabel}
        redoLabel={history.redoLabel}
        appVersion={pwaUpdater.currentVersion}
        latestVersion={pwaUpdater.latestVersion}
        updateAvailable={pwaUpdater.updateAvailable}
        isCheckingUpdate={pwaUpdater.isChecking}
        onCheckUpdate={handleManualCheckUpdate}
        onApplyUpdate={pwaUpdater.applyUpdate}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onImportPsd={handleImportPsdFile}
        onImportCard={handleImportCardFile}
        onLoadDemo={handleLoadDemo}
        onRunAnalysis={handleRunAnalysis}
        onOpenAiSettings={() => setAiModalOpen(true)}
        onOpenExport={() => setExportModalOpen(true)}
      />

      <main className="workspace" data-active-tab={mobileTab}>
        {/* Left Pane: Color Card Reference + Categorized Palette & Missing Guard */}
        <aside className="pane pane-left" aria-label="色卡参考与分类识别面板">
          <ColorCardPanel
            card={colorCard}
            parts={parts}
            missingColors={missingColors}
            ignoredRegions={ignoredRegions}
            globalNotes={globalNotes}
            psdLayers={layerStack.uiLayers}
            layerTags={layerTags}
            gradientMaps={gradientMaps}
            selectedPartId={selectedPartId}
            highlightedMissingId={highlightedMissingId}
            eyedropperIntent={eyedropperIntent}
            collapsed={cardCollapsed}
            onToggleCollapsed={() => setCardCollapsed((v) => !v)}
            onSetEyedropperIntent={setEyedropperIntent}
            onSelectPart={(partId) => {
              setSelectedPartId(partId);
              const found = parts.find((p) => p.id === partId);
              if (found && found.mappedLayerIds[0]) {
                setSelectedLayerId(found.mappedLayerIds[0]);
              }
            }}
            onUpdatePart={handleUpdatePart}
            onChangeGlobalNotes={(nextNotes) =>
              history.applyEdit(
                '编辑整体备注',
                (prev) => ({ ...prev, globalNotes: nextNotes }),
                { coalesceKey: 'global-notes', coalesceMs: 900 },
              )
            }
            onDeletePart={handleDeletePart}
            onUpdateLayerTag={handleUpdateLayerTag}
            onCommitPinColorAdjustment={handleCommitPinColorAdjustment}
            onDeletePinColor={handleDeletePinColor}
            onPromoteMissingToPart={handlePromoteMissingToPart}
            onRescueWasteRegion={handleRescueWasteRegion}
            onSampleComplete={handleCardSampleComplete}
            onImportCardFile={handleImportCardFile}
          />

          <PalettePanel
            parts={parts}
            missingColors={missingColors}
            ignoredRegions={ignoredRegions}
            globalNotes={globalNotes}
            psdLayers={layerStack.uiLayers}
            layerTags={layerTags}
            selectedPartId={selectedPartId}
            highlightedMissingId={highlightedMissingId}
            hasActiveStopToFill={Boolean(selectedLayerId && activeStopId && gradientMaps[selectedLayerId])}
            rampDirection={rampDirection}
            onChangeGlobalNotes={(nextNotes) =>
              history.applyEdit(
                '编辑整体备注',
                (prev) => ({ ...prev, globalNotes: nextNotes }),
                { coalesceKey: 'global-notes', coalesceMs: 900 },
              )
            }
            onSelectPart={(partId) => {
              setSelectedPartId(partId);
              const found = parts.find((p) => p.id === partId);
              if (found && found.mappedLayerIds[0]) {
                setSelectedLayerId(found.mappedLayerIds[0]);
              }
            }}
            onUpdatePart={handleUpdatePart}
            onUpdateLayerTag={handleUpdateLayerTag}
            onDeletePart={handleDeletePart}
            onRemoveColorFromPart={handleRemoveColorFromPart}
            onStartAddColorEyedropper={(partId, label) => {
              setCardCollapsed(false);
              setEyedropperIntent({ mode: 'add-to-part', partId, label });
              setMobileTab('card');
            }}
            onClickSwatch={(hex) => handleClickSwatch(hex)}
            onApplyPartToMappedLayers={handleApplyPartToMappedLayers}
            onBatchApplyAllMapped={handleBatchApplyAllMapped}
            onLocateMissing={(id) => {
              setCardCollapsed(false);
              setHighlightedMissingId(id);
              setMobileTab('card');
            }}
            onPromoteMissingToPart={handlePromoteMissingToPart}
            onRescueWasteRegion={handleRescueWasteRegion}
          />
        </aside>

        {/* Center Stage: WebGL2 Real-Time PSD Preview + Brush/Eraser/Bucket Studio */}
        <PsdCanvasPanel
          doc={psdDoc}
          layerStack={layerStack}
          gradientMaps={gradientMaps}
          visibilityOverrides={visibilityOverrides}
          layerPaintOps={layerPaintOps}
          selectedLayerId={selectedLayerId}
          paintSettings={paintSettings}
          isParsingPsd={isParsingPsd}
          onChangePaintSettings={handleChangePaintSettings}
          onCommitPaintOp={handleCommitPaintOp}
          onPickCanvasColor={handlePickCanvasColor}
          onNotify={pushToast}
          onSelectLayer={(layerId) => {
            setSelectedLayerId(layerId);
            const layer = layerStack.uiLayers.find((l) => l.id === layerId);
            const tag = layerTags[layerId];
            if (layer) {
              pushToast(
                `已选中图层：${formatLayerNameWithPurpose(layer, tag, { usePath: true })}`,
              );
            }
          }}
          onImportPsdFile={handleImportPsdFile}
          onLoadDemo={handleLoadDemo}
        />

        {/* Right Pane: PSD Layer Tree + Procreate Blend Modes + Gradient Map Editor */}
        <LayerGradientPanel
          doc={psdDoc}
          effectiveLayers={layerStack.uiLayers}
          parts={parts}
          selectedLayerId={selectedLayerId}
          gradientMaps={gradientMaps}
          layerTags={layerTags}
          isIdentifyingLayers={isIdentifyingLayers}
          activeStopId={activeStopId}
          isPickingStopColor={eyedropperIntent.mode === 'pick-gradient-stop'}
          rampDirection={rampDirection}
          autoRange={autoRange}
          onToggleRampDirection={() => {
            const next = rampDirection === 'light-left' ? 'dark-left' : 'light-left';
            setRampDirection(next);
            saveRampDirection(next);
            pushToast(
              next === 'light-left'
                ? '已切换为 Procreate 习惯：亮部在左 → 暗部在右'
                : '已切换为 PS 习惯：暗部在左 → 亮部在右',
            );
          }}
          onToggleAutoRange={() => {
            const next = !autoRange;
            setAutoRange(next);
            saveAutoRange(next);
            pushToast(
              next
                ? '已开启明度自适应锚定：套用渐变时将按各层真实明度 [p5–p95] 对齐色标'
                : '已关闭明度自适应锚定：套用渐变时使用标准 0%–100% 全局区间',
              3200,
            );
          }}
          onIdentifyLayersWithAi={handleIdentifyLayersWithAi}
          onUpdateLayerTag={handleUpdateLayerTag}
          onSelectLayer={setSelectedLayerId}
          onToggleLayerVisibility={(layerId, nextVis) => {
            const layerName = layerStack.uiLayers.find((l) => l.id === layerId)?.name ?? '图层';
            history.applyEdit(`${nextVis ? '显示' : '隐藏'}「${layerName}」`, (prev) => ({
              ...prev,
              visibilityOverrides: { ...prev.visibilityOverrides, [layerId]: nextVis },
            }));
          }}
          onCreateLayer={handleCreateLayer}
          onDeleteCustomLayer={handleDeleteCustomLayer}
          onRenameCustomLayer={handleRenameCustomLayer}
          onReorderLayers={handleReorderLayers}
          onUpdateLayerBlendMode={handleUpdateLayerBlendMode}
          onUpdateLayerOpacity={handleUpdateLayerOpacity}
          onToggleLayerClipping={handleToggleLayerClipping}
          onClearLayerPaint={handleClearLayerPaint}
          onUpdateGradientMap={(layerId, next, label, options) => {
            history.applyEdit(
              label,
              (prev) => {
                const copy = { ...prev.gradientMaps };
                if (next === null) {
                  delete copy[layerId];
                } else {
                  copy[layerId] = next;
                }
                return { ...prev, gradientMaps: copy };
              },
              options,
            );
          }}
          onBeginHistoryTransaction={history.beginTransaction}
          onCommitHistoryTransaction={history.commitTransaction}
          onSetActiveStopId={setActiveStopId}
          onRequestPickStopFromCard={(stopId) => {
            if (!colorCard) {
              pushToast('请先导入色卡图，再从色卡吸色');
              return;
            }
            setCardCollapsed(false);
            setEyedropperIntent({ mode: 'pick-gradient-stop', stopId });
            setMobileTab('card');
            pushToast('请在左侧色卡图上按住拖动吸取颜色');
          }}
        />
      </main>

      {/* Adaptive iPad Split-View / Portrait Bottom Navigation Bar */}
      <nav className="mobile-tabs" aria-label="iPad 分屏视图切换">
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'card' ? 'active' : ''}`}
          onClick={() => setMobileTab('card')}
        >
          <Palette size={15} />
          <span>色卡 & 色板</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'canvas' ? 'active' : ''}`}
          onClick={() => setMobileTab('canvas')}
        >
          <ImageIcon size={15} />
          <span>画布预览</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn ${mobileTab === 'layers' ? 'active' : ''}`}
          onClick={() => setMobileTab('layers')}
        >
          <Layers size={15} />
          <span>图层 & 渐变</span>
        </button>
      </nav>

      {/* Modals */}
      <AiSettingsModal
        open={aiModalOpen}
        config={visionConfig}
        onSave={(next) => {
          setVisionConfig(next);
          saveVisionConfig(next);
          pushToast('通用视觉 AI 接口配置已保存在本机');
        }}
        onClose={() => setAiModalOpen(false)}
      />

      <ExportModal
        open={exportModalOpen}
        doc={psdDoc}
        parts={parts}
        activeMapCount={activeMapCount}
        isExporting={isExporting}
        onExportPsd={handleExportPsd}
        onExportPng={handleExportPng}
        onExportSwatches={handleExportSwatches}
        onClose={() => setExportModalOpen(false)}
      />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="toast-item">
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
