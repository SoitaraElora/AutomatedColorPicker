import {
  ArrowLeftRight,
  Check,
  CornerDownRight,
  Eye,
  EyeOff,
  Folder,
  Layers,
  Loader2,
  Pipette,
  Plus,
  RotateCcw,
  ScanEye,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  createStopId,
  gradientConfigToCss,
  sortStops,
  synthesizeGradientMapFromColors,
} from '../../core/color/gradient.ts';
import { clamp01 } from '../../core/color/oklab.ts';
import {
  CATEGORY_METADATA,
  PART_CATEGORIES,
  type ColorPart,
  type GradientInterpolation,
  type GradientMapConfig,
  type GradientPresetStyle,
  type GradientRampDirection,
  type GradientStop,
  type GrayscaleMode,
  type LayerSemanticRole,
  type LayerSemanticTag,
  type PartCategory,
  type PsdDocumentModel,
  type PsdLayerNode,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';

interface LayerGradientPanelProps {
  readonly doc: PsdDocumentModel | null;
  readonly parts: readonly ColorPart[];
  readonly selectedLayerId: string | null;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly layerTags: Record<string, LayerSemanticTag>;
  readonly isIdentifyingLayers: boolean;
  readonly activeStopId: string | null;
  readonly isPickingStopColor: boolean;
  readonly rampDirection: GradientRampDirection;
  readonly autoRange: boolean;
  readonly onToggleRampDirection: () => void;
  readonly onToggleAutoRange: () => void;
  readonly onIdentifyLayersWithAi: (scanAll?: boolean) => void;
  readonly onUpdateLayerTag: (layerId: string, next: LayerSemanticTag | null) => void;
  readonly onSelectLayer: (layerId: string) => void;
  readonly onToggleLayerVisibility: (layerId: string, nextVisible: boolean) => void;
  readonly onUpdateGradientMap: (
    layerId: string,
    next: GradientMapConfig | null,
    label: string,
    options?: EditOptions,
  ) => void;
  readonly onBeginHistoryTransaction: (label: string) => void;
  readonly onCommitHistoryTransaction: () => void;
  readonly onSetActiveStopId: (stopId: string | null) => void;
  readonly onRequestPickStopFromCard: (stopId: string) => void;
}

interface TagEditorDraft {
  readonly layerId: string;
  readonly role: LayerSemanticRole;
  readonly category: PartCategory;
  readonly subPart: string;
  readonly slotIndex: string;
  readonly label: string;
}

const PRESET_OPTIONS: ReadonlyArray<{ readonly id: GradientPresetStyle; readonly label: string }> = [
  { id: 'natural', label: '自然影调' },
  { id: 'cel', label: '赛璐璐' },
  { id: 'deep', label: '深邃线稿' },
  { id: 'exact', label: '原色保留' },
];

const ROLE_OPTIONS: ReadonlyArray<{ readonly id: LayerSemanticRole; readonly label: string }> = [
  { id: 'paint', label: '填色层 (自动配对)' },
  { id: 'lineart', label: '线稿·保护 (跳过)' },
  { id: 'effect', label: '特效·保护 (跳过)' },
  { id: 'background', label: '背景·保护 (跳过)' },
];

function getTagPillDisplay(tag: LayerSemanticTag | undefined): {
  readonly text: string;
  readonly className: string;
  readonly title: string;
} {
  if (!tag) {
    return {
      text: '未打标',
      className: 'layer-tag-pill role-untagged',
      title: '未打标图层（一键套用不会瞎猜）；点击手动打标，或点上方「AI 识图层」自动识别',
    };
  }
  if (tag.role === 'lineart') {
    return {
      text: '线稿·保护',
      className: 'layer-tag-pill role-protected',
      title: '线稿保护层：一键套用时自动跳过（点击可修改标签）',
    };
  }
  if (tag.role === 'effect') {
    const shortEffectLabel =
      tag.subPart === '眼泪/泪光'
        ? '眼泪·保护'
        : tag.subPart === '背后投影/阴影'
          ? '背后投影·保护'
          : tag.subPart === '阴影叠色'
            ? '阴影·保护'
            : '特效·保护';
    return {
      text: shortEffectLabel,
      className: 'layer-tag-pill role-protected',
      title: `${tag.label}保护层：一键套用时自动跳过，避免误染（点击可修改标签）`,
    };
  }
  if (tag.role === 'background') {
    return {
      text: '背景·保护',
      className: 'layer-tag-pill role-protected',
      title: '背景保护层：一键套用时自动跳过（点击可修改标签）',
    };
  }
  const srcLabel =
    tag.source === 'vlm' ? 'AI 拼图识别' : tag.source === 'manual' ? '手动标记' : '命名规则';
  return {
    text: tag.label,
    className: `layer-tag-pill role-paint ${tag.source === 'vlm' ? 'src-vlm' : ''}`,
    title: `语义标签：${CATEGORY_METADATA[tag.category].label} / ${tag.subPart}${tag.slotIndex ? ` #${tag.slotIndex}` : ''}（${srcLabel}，点击可编辑）`,
  };
}

export function LayerGradientPanel({
  doc,
  parts,
  selectedLayerId,
  gradientMaps,
  visibilityOverrides,
  layerTags,
  isIdentifyingLayers,
  activeStopId,
  isPickingStopColor,
  rampDirection,
  autoRange,
  onToggleRampDirection,
  onToggleAutoRange,
  onIdentifyLayersWithAi,
  onUpdateLayerTag,
  onSelectLayer,
  onToggleLayerVisibility,
  onUpdateGradientMap,
  onBeginHistoryTransaction,
  onCommitHistoryTransaction,
  onSetActiveStopId,
  onRequestPickStopFromCard,
}: LayerGradientPanelProps) {
  const rampBarRef = useRef<HTMLDivElement>(null);
  const [hexEdit, setHexEdit] = useState<{ readonly stopId: string; readonly value: string } | null>(null);
  const [tagDraft, setTagDraft] = useState<TagEditorDraft | null>(null);
  const isLightLeft = rampDirection === 'light-left';

  const selectedLayer = doc?.layers.find((l) => l.id === selectedLayerId) ?? null;
  const activeConfig =
    selectedLayer && !selectedLayer.isGroup ? gradientMaps[selectedLayer.id] ?? null : null;

  const paintableLayers = doc ? doc.layers.filter((l) => !l.isGroup && l.hasPixels) : [];
  const untaggedCount = paintableLayers.filter((l) => !layerTags[l.id]).length;

  const sortedStops = activeConfig ? sortStops(activeConfig.stops) : [];
  const activeStop =
    sortedStops.find((s) => s.id === activeStopId) ?? sortedStops[Math.floor(sortedStops.length / 2)] ?? null;
  const resolvedStopId = activeStop?.id ?? null;

  useEffect(() => {
    if (resolvedStopId !== activeStopId) {
      onSetActiveStopId(resolvedStopId);
    }
  }, [resolvedStopId, activeStopId, onSetActiveStopId]);

  const hexInputValue =
    activeStop && hexEdit?.stopId === activeStop.id ? hexEdit.value : (activeStop?.hex ?? '');

  const openTagEditor = (layer: PsdLayerNode) => {
    if (tagDraft?.layerId === layer.id) {
      setTagDraft(null);
      return;
    }
    onSelectLayer(layer.id);
    const existing = layerTags[layer.id];
    const category: PartCategory = existing?.category ?? 'hair';
    const subPart = existing?.subPart ?? CATEGORY_METADATA[category].subParts[0];
    const slotIndex = existing?.slotIndex ? String(existing.slotIndex) : '';
    const role: LayerSemanticRole = existing?.role ?? 'paint';
    setTagDraft({
      layerId: layer.id,
      role,
      category,
      subPart,
      slotIndex,
      label: existing?.label ?? subPart,
    });
  };

  const handleSaveTagDraft = () => {
    if (!tagDraft) return;
    const parsedSlot = tagDraft.slotIndex ? Number.parseInt(tagDraft.slotIndex, 10) : undefined;
    const validSlot =
      parsedSlot !== undefined && Number.isFinite(parsedSlot) && parsedSlot >= 1
        ? parsedSlot
        : undefined;
    const cleanLabel =
      tagDraft.label.trim() ||
      (validSlot ? `${tagDraft.subPart}-${validSlot}` : tagDraft.subPart);
    onUpdateLayerTag(tagDraft.layerId, {
      category: tagDraft.category,
      subPart: tagDraft.subPart,
      slotIndex: tagDraft.role === 'paint' ? validSlot : undefined,
      label: cleanLabel,
      role: tagDraft.role,
      source: 'manual',
      confidence: 1,
    });
    setTagDraft(null);
  };

  const updateCurrentMap = (
    label: string,
    updater: (prev: GradientMapConfig) => GradientMapConfig,
    options?: EditOptions,
  ) => {
    if (!selectedLayer || selectedLayer.isGroup) return;
    const base: GradientMapConfig = activeConfig ?? {
      enabled: true,
      stops: [
        { id: createStopId(), position: 0, hex: '#281B22' },
        { id: createStopId(), position: 0.52, hex: '#8F4756' },
        { id: createStopId(), position: 1, hex: '#F6DDE2' },
      ],
      interpolation: 'oklab',
      grayscaleMode: 'luma709',
      strength: 1,
      preserveLuminance: false,
    };
    onUpdateGradientMap(selectedLayer.id, updater(base), label, options);
  };

  const clientXToLuminancePos = (clientX: number, rect: DOMRect): number => {
    const raw = clamp01((clientX - rect.left) / rect.width);
    return isLightLeft ? clamp01(1 - raw) : raw;
  };

  const luminancePosToVisualPct = (pos: number): number => {
    return (isLightLeft ? 1 - pos : pos) * 100;
  };

  const handleStopDrag = (stop: GradientStop, e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onSetActiveStopId(stop.id);
    const bar = rampBarRef.current;
    if (!bar || !activeConfig) return;

    onBeginHistoryTransaction('拖动渐变节点');
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = bar.getBoundingClientRect();

    const moveTo = (clientX: number) => {
      const pos = clientXToLuminancePos(clientX, rect);
      updateCurrentMap('拖动渐变节点', (prev) => ({
        ...prev,
        stops: sortStops(
          prev.stops.map((s) => (s.id === stop.id ? { ...s, position: Number(pos.toFixed(3)) } : s)),
        ),
      }));
    };

    const onMove = (ev: PointerEvent) => moveTo(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      onCommitHistoryTransaction();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleRampBarClick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const bar = rampBarRef.current;
    if (!bar || !selectedLayer || selectedLayer.isGroup) return;
    const rect = bar.getBoundingClientRect();
    const pos = clientXToLuminancePos(e.clientX, rect);
    const newId = createStopId();
    const seedHex = activeStop?.hex ?? '#B86A78';
    updateCurrentMap('添加渐变节点', (prev) => ({
      ...prev,
      enabled: true,
      stops: sortStops([...prev.stops, { id: newId, position: Number(pos.toFixed(3)), hex: seedHex }]),
    }));
    onSetActiveStopId(newId);
  };

  const applyPartPreset = (part: ColorPart, style: GradientPresetStyle, label: string) => {
    if (!selectedLayer || selectedLayer.isGroup) return;
    const next = synthesizeGradientMapFromColors(part.colors, {
      style,
      sourcePartId: part.id,
      existingStrength: activeConfig?.strength ?? 1,
      targetLuminance: autoRange ? selectedLayer.luminanceStats : undefined,
    });
    onUpdateGradientMap(selectedLayer.id, next, label);
    onSetActiveStopId(next.stops[Math.floor(next.stops.length / 2)]?.id ?? null);
  };

  const boundPart = activeConfig?.sourcePartId
    ? parts.find((p) => p.id === activeConfig.sourcePartId) ?? null
    : null;

  return (
    <aside className="pane pane-right" aria-label="PSD 图层与渐变映射编辑器">
      <div className="pane-section-header">
        <div className="pane-title">
          <Layers size={13} />
          <span>PSD 图层结构</span>
          <span className="pane-meta">
            {doc ? `${doc.renderOrderIds.length} 层` : '未导入'}
          </span>
        </div>
        {doc && paintableLayers.length > 0 && (
          <button
            id="btn-identify-layers"
            type="button"
            className={`btn btn-sm ${untaggedCount > 0 ? 'btn-accent' : 'btn-surface'}`}
            style={{ height: 24, padding: '0 8px', fontSize: 11 }}
            disabled={isIdentifyingLayers}
            onClick={() => onIdentifyLayersWithAi(untaggedCount === 0)}
            title={
              untaggedCount > 0
                ? `用 1 张拼图低成本 AI 识别 ${untaggedCount} 个未打标图层（识别后写入模板缓存，下次 0 Token）`
                : '用 AI 拼图重新校验全部像素图层的部位语义'
            }
          >
            {isIdentifyingLayers ? (
              <Loader2 size={12} className="spin" />
            ) : (
              <ScanEye size={12} />
            )}
            <span>
              {isIdentifyingLayers
                ? '识图中…'
                : untaggedCount > 0
                  ? `AI 识图层 (${untaggedCount})`
                  : 'AI 识图层'}
            </span>
          </button>
        )}
      </div>

      {/* Hierarchical PSD Layer Tree */}
      <div className="layer-tree-scroll">
        {!doc ? (
          <div className="callout" style={{ margin: 6, textAlign: 'center' }}>
            导入 PSD 后将在此显示完整分组、剪贴蒙版与语义标签；支持 <code>头发-前</code> / <code>头发——后</code> / <code>配饰-1</code> 零 Token 模糊命名识别。
          </div>
        ) : (
          doc.layers.map((layer) => {
            const hasOv = Object.prototype.hasOwnProperty.call(visibilityOverrides, layer.id);
            const ownVisible = hasOv ? visibilityOverrides[layer.id] : !layer.hidden;
            const gm = gradientMaps[layer.id];
            const isSel = layer.id === selectedLayerId;
            const tag = layerTags[layer.id];
            const pill = !layer.isGroup && layer.hasPixels ? getTagPillDisplay(tag) : null;
            const isEditingTag = tagDraft?.layerId === layer.id;

            return (
              <div key={layer.id}>
                <div
                  className={`layer-row ${isSel ? 'selected' : ''} ${!ownVisible ? 'hidden-layer' : ''}`}
                  style={{ paddingLeft: 8 + layer.depth * 14 }}
                  onClick={() => {
                    if (!layer.isGroup) onSelectLayer(layer.id);
                  }}
                >
                  <button
                    type="button"
                    className="layer-vis-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleLayerVisibility(layer.id, !ownVisible);
                    }}
                    title={ownVisible ? '隐藏图层' : '显示图层'}
                  >
                    {ownVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>

                  {layer.clipping && (
                    <CornerDownRight size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  )}

                  {layer.isGroup ? (
                    <Folder size={13} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} />
                  ) : (
                    <span
                      className="layer-swatch-mini"
                      style={{ backgroundColor: layer.dominantHex ?? '#55555b' }}
                    />
                  )}

                  <span className={`layer-name ${layer.isGroup ? 'layer-group-name' : ''}`}>
                    {layer.name}
                  </span>

                  {pill && (
                    <button
                      type="button"
                      className={pill.className}
                      title={pill.title}
                      onClick={(e) => {
                        e.stopPropagation();
                        openTagEditor(layer);
                      }}
                    >
                      {pill.text}
                    </button>
                  )}

                  {layer.blendMode !== 'normal' && !layer.isGroup && (
                    <span className="layer-badge">{layer.blendMode}</span>
                  )}

                  {gm && gm.enabled && gm.strength > 0 && (
                    <span
                      className="layer-grad-bar-mini"
                      style={{
                        background: gradientConfigToCss(gm.stops, gm.interpolation, rampDirection),
                      }}
                      title="已启用渐变映射"
                    />
                  )}
                </div>

                {isEditingTag && tagDraft && (
                  <div
                    className="layer-tag-editor"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="layer-tag-editor-grid">
                      <label className="layer-tag-editor-label">
                        <span>图层用途</span>
                        <select
                          className="layer-bind-select"
                          value={tagDraft.role}
                          onChange={(e) => {
                            const nextRole = e.target.value as LayerSemanticRole;
                            if (nextRole === 'lineart') {
                              setTagDraft({
                                ...tagDraft,
                                role: nextRole,
                                category: 'other',
                                subPart: '线稿',
                                slotIndex: '',
                                label: '线稿',
                              });
                            } else if (nextRole === 'effect') {
                              setTagDraft({
                                ...tagDraft,
                                role: nextRole,
                                category: 'other',
                                subPart: '高光',
                                slotIndex: '',
                                label: '发光/高光',
                              });
                            } else if (nextRole === 'background') {
                              setTagDraft({
                                ...tagDraft,
                                role: nextRole,
                                category: 'accessory',
                                subPart: '背景/特效',
                                slotIndex: '',
                                label: '背景底色',
                              });
                            } else {
                              setTagDraft({
                                ...tagDraft,
                                role: nextRole,
                                label: tagDraft.slotIndex
                                  ? `${tagDraft.subPart}-${tagDraft.slotIndex}`
                                  : tagDraft.subPart,
                              });
                            }
                          }}
                        >
                          {ROLE_OPTIONS.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      {tagDraft.role === 'effect' && (
                        <label className="layer-tag-editor-label">
                          <span>特殊保护类型</span>
                          <select
                            className="layer-bind-select"
                            value={tagDraft.subPart}
                            onChange={(e) => {
                              const nextSub = e.target.value;
                              setTagDraft({
                                ...tagDraft,
                                category: 'other',
                                subPart: nextSub,
                                label: nextSub,
                              });
                            }}
                          >
                            {['眼泪/泪光', '背后投影/阴影', '阴影叠色', '高光'].map((sp) => (
                              <option key={sp} value={sp}>
                                {sp}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {tagDraft.role === 'paint' && (
                        <label className="layer-tag-editor-label">
                          <span>所属大类</span>
                          <select
                            className="layer-bind-select"
                            value={tagDraft.category}
                            onChange={(e) => {
                              const nextCat = e.target.value as PartCategory;
                              const firstSub = CATEGORY_METADATA[nextCat].subParts[0];
                              setTagDraft({
                                ...tagDraft,
                                category: nextCat,
                                subPart: firstSub,
                                label: tagDraft.slotIndex
                                  ? `${firstSub}-${tagDraft.slotIndex}`
                                  : firstSub,
                              });
                            }}
                          >
                            {PART_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                {CATEGORY_METADATA[cat].label}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    {tagDraft.role === 'paint' && (
                      <div className="layer-tag-editor-grid">
                        <label className="layer-tag-editor-label">
                          <span>细分部位</span>
                          <select
                            className="layer-bind-select"
                            value={tagDraft.subPart}
                            onChange={(e) => {
                              const nextSub = e.target.value;
                              setTagDraft({
                                ...tagDraft,
                                subPart: nextSub,
                                label: tagDraft.slotIndex
                                  ? `${nextSub}-${tagDraft.slotIndex}`
                                  : nextSub,
                              });
                            }}
                          >
                            {!CATEGORY_METADATA[tagDraft.category].subParts.includes(
                              tagDraft.subPart,
                            ) && <option value={tagDraft.subPart}>{tagDraft.subPart}</option>}
                            {CATEGORY_METADATA[tagDraft.category].subParts.map((sp) => (
                              <option key={sp} value={sp}>
                                {sp}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="layer-tag-editor-label">
                          <span>序号槽位（多件配饰/服饰）</span>
                          <select
                            className="layer-bind-select"
                            value={tagDraft.slotIndex}
                            onChange={(e) => {
                              const nextSlot = e.target.value;
                              setTagDraft({
                                ...tagDraft,
                                slotIndex: nextSlot,
                                label: nextSlot
                                  ? `${tagDraft.subPart}-${nextSlot}`
                                  : tagDraft.subPart,
                              });
                            }}
                          >
                            <option value="">无编号</option>
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                              <option key={n} value={String(n)}>
                                #{n}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}

                    <label className="layer-tag-editor-label">
                      <span>显示标签</span>
                      <input
                        type="text"
                        className="part-note-input"
                        value={tagDraft.label}
                        onChange={(e) =>
                          setTagDraft({ ...tagDraft, label: e.target.value })
                        }
                      />
                    </label>

                    <div className="layer-tag-editor-actions">
                      {tag ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => {
                            onUpdateLayerTag(layer.id, null);
                            setTagDraft(null);
                          }}
                        >
                          清除标签
                        </button>
                      ) : (
                        <span className="pane-meta">保存后自动记忆模板</span>
                      )}
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setTagDraft(null)}
                        >
                          <X size={12} />
                          <span>取消</span>
                        </button>
                        <button
                          id="btn-save-layer-tag"
                          type="button"
                          className="btn btn-sm btn-accent"
                          onClick={handleSaveTagDraft}
                        >
                          <Check size={12} />
                          <span>保存标签</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Gradient Map Editor for Selected Layer */}
      <div className="gradient-editor-panel">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <div className="pane-title">
            <span>渐变映射</span>
            <button
              id="btn-toggle-ramp-direction"
              type="button"
              className="btn btn-sm btn-surface"
              style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
              onClick={onToggleRampDirection}
              title="切换渐变条亮暗方向（仅改变编辑界面方向，不改变画面最终色效）"
            >
              {isLightLeft ? '亮左·暗右 (Procreate)' : '暗左·亮右 (PS)'}
            </button>
          </div>
          {selectedLayer && !selectedLayer.isGroup && activeConfig && (
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                className={`btn btn-sm ${activeConfig.enabled ? 'btn-active' : 'btn-ghost'}`}
                onClick={() =>
                  updateCurrentMap('切换渐变映射开关', (prev) => ({
                    ...prev,
                    enabled: !prev.enabled,
                  }))
                }
              >
                {activeConfig.enabled ? '已开启' : '已关闭'}
              </button>
              <button
                type="button"
                className="btn btn-icon-sm btn-ghost"
                onClick={() => onUpdateGradientMap(selectedLayer.id, null, '清除图层渐变映射')}
                title="重置清除该图层的渐变映射"
              >
                <RotateCcw size={13} />
              </button>
            </div>
          )}
        </div>

        {!selectedLayer || selectedLayer.isGroup ? (
          <div className="callout" style={{ fontSize: 11.5 }}>
            在上方列表或中间画布轻点任意一个像素图层，即可实时编辑它的渐变映射曲线。
          </div>
        ) : (
          <>
            {/* Quick-fill from any recognized ColorCard Part */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <select
                className="layer-bind-select"
                value={activeConfig?.sourcePartId ?? ''}
                aria-label="从色卡部位快速填充渐变"
                onChange={(e) => {
                  const p = parts.find((item) => item.id === e.target.value);
                  if (p) {
                    applyPartPreset(
                      p,
                      activeConfig?.presetStyle ?? 'natural',
                      `套用「${p.label}」渐变`,
                    );
                  }
                }}
              >
                <option value="">
                  {parts.length > 0
                    ? `套用色卡部位到「${selectedLayer.name}」…`
                    : '识别色卡后可一键导入色阶…'}
                </option>
                {parts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.subPart} · {p.label} ({p.colors.length}色)
                  </option>
                ))}
              </select>

              {!activeConfig && (
                <button
                  id="btn-new-gradient"
                  type="button"
                  className="btn btn-sm btn-accent"
                  onClick={() => updateCurrentMap('新建渐变映射', (prev) => prev)}
                >
                  <Plus size={12} />
                  <span>新建</span>
                </button>
              )}
            </div>

            <label
              className="toggle-row"
              style={{ cursor: 'pointer' }}
              title="按目标图层真实像素明度区间 [p5–p95] 自动对齐暗/亮色标，解决白发过亮或深发发死问题"
            >
              <span>
                明度自适应锚定 (Auto-Range)
                {selectedLayer.luminanceStats
                  ? ` · ${Math.round(selectedLayer.luminanceStats.p5 * 100)}%–${Math.round(selectedLayer.luminanceStats.p95 * 100)}%`
                  : ''}
              </span>
              <input
                id="chk-auto-range"
                type="checkbox"
                checked={autoRange}
                onChange={onToggleAutoRange}
              />
            </label>

            {activeConfig && (
              <>
                {/* Preset Style Switcher (when sourced from a ColorPart) */}
                {boundPart && (
                  <div className="segmented" role="group" aria-label="渐变影调风格">
                    {PRESET_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`seg-btn ${activeConfig.presetStyle === opt.id ? 'active' : ''}`}
                        onClick={() => applyPartPreset(boundPart, opt.id, `切换「${opt.label}」预设`)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Interactive Draggable Gradient Ramp Bar */}
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 11,
                      color: 'var(--ink-muted)',
                      marginBottom: 4,
                    }}
                  >
                    <span>{isLightLeft ? '亮部 100%' : '暗部 0%'}</span>
                    <span>点色带添加节点 · 拖动调分布</span>
                    <span>{isLightLeft ? '暗部 0%' : '亮部 100%'}</span>
                  </div>
                  <div className="grad-ramp-track-wrap">
                    <div
                      ref={rampBarRef}
                      className="grad-ramp-bar"
                      style={{
                        background: gradientConfigToCss(
                          sortedStops,
                          activeConfig.interpolation,
                          rampDirection,
                        ),
                      }}
                      onPointerDown={handleRampBarClick}
                    />
                    {sortedStops.map((stop) => (
                      <button
                        key={stop.id}
                        type="button"
                        className={`grad-stop-handle ${stop.id === activeStop?.id ? 'active' : ''}`}
                        style={{
                          left: `${luminancePosToVisualPct(stop.position)}%`,
                          backgroundColor: stop.hex,
                        }}
                        onPointerDown={(e) => handleStopDrag(stop, e)}
                        title={`明度 ${Math.round(stop.position * 100)}% · ${stop.hex}`}
                        aria-label={`渐变节点 明度 ${Math.round(stop.position * 100)}%`}
                      />
                    ))}
                  </div>
                </div>

                {/* Selected Stop Editor */}
                {activeStop && (
                  <div className="grad-stop-inspector">
                    <input
                      type="color"
                      className="color-well"
                      value={activeStop.hex}
                      aria-label="节点颜色选择器"
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setHexEdit(null);
                        updateCurrentMap(
                          '修改渐变节点颜色',
                          (prev) => ({
                            ...prev,
                            stops: prev.stops.map((s) =>
                              s.id === activeStop.id ? { ...s, hex: val } : s,
                            ),
                          }),
                          {
                            coalesceKey: `color:${selectedLayer.id}:${activeStop.id}`,
                            coalesceMs: 900,
                          },
                        );
                      }}
                    />

                    <input
                      type="text"
                      className="hex-input"
                      value={hexInputValue}
                      aria-label="节点 HEX 色号"
                      onChange={(e) => {
                        const v = e.target.value;
                        setHexEdit({ stopId: activeStop.id, value: v });
                        if (/^#[0-9a-fA-F]{6}$/.test(v.trim())) {
                          const normalized = v.trim().toUpperCase();
                          setHexEdit(null);
                          updateCurrentMap('修改渐变节点色号', (prev) => ({
                            ...prev,
                            stops: prev.stops.map((s) =>
                              s.id === activeStop.id ? { ...s, hex: normalized } : s,
                            ),
                          }));
                        }
                      }}
                      onBlur={() => setHexEdit(null)}
                    />

                    <button
                      type="button"
                      className={`btn btn-sm btn-surface ${isPickingStopColor ? 'btn-active' : ''}`}
                      onClick={() => onRequestPickStopFromCard(activeStop.id)}
                      title="直接从左侧色卡图吸取颜色到此节点"
                    >
                      <Pipette size={12} />
                      <span>吸色卡</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-icon-sm btn-ghost"
                      onClick={() =>
                        updateCurrentMap('反转渐变方向', (prev) => ({
                          ...prev,
                          stops: sortStops(
                            prev.stops.map((s) => ({
                              ...s,
                              position: Number((1 - s.position).toFixed(3)),
                            })),
                          ),
                        }))
                      }
                      title="反转渐变方向"
                    >
                      <ArrowLeftRight size={13} />
                    </button>

                    <button
                      type="button"
                      className="btn btn-icon-sm btn-ghost"
                      disabled={sortedStops.length <= 2}
                      onClick={() => {
                        if (sortedStops.length <= 2) return;
                        updateCurrentMap('删除渐变节点', (prev) => ({
                          ...prev,
                          stops: prev.stops.filter((s) => s.id !== activeStop.id),
                        }));
                      }}
                      title="删除当前节点（至少保留 2 个）"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}

                {/* Blend Strength Slider with Gesture Transaction + Coalescing */}
                <div className="slider-field">
                  <div className="slider-head">
                    <span>映射混合强度</span>
                    <span className="pane-meta">{Math.round(activeConfig.strength * 100)}%</span>
                  </div>
                  <input
                    id="input-gradient-strength"
                    type="range"
                    className="studio-range"
                    min={0}
                    max={100}
                    value={Math.round(activeConfig.strength * 100)}
                    onPointerDown={() => onBeginHistoryTransaction('调节映射混合强度')}
                    onPointerUp={() => onCommitHistoryTransaction()}
                    onPointerCancel={() => onCommitHistoryTransaction()}
                    onBlur={() => onCommitHistoryTransaction()}
                    onChange={(e) =>
                      updateCurrentMap(
                        '调节映射混合强度',
                        (prev) => ({
                          ...prev,
                          strength: Number(e.target.value) / 100,
                        }),
                        {
                          coalesceKey: `strength:${selectedLayer.id}`,
                          coalesceMs: 700,
                        },
                      )
                    }
                  />
                </div>

                {/* Color Space Interpolation & Grayscale Source */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div className="segmented" aria-label="插值色彩空间">
                    {(
                      [
                        ['oklab', 'OKLab 平滑'],
                        ['srgb', 'sRGB 经典'],
                      ] as readonly [GradientInterpolation, string][]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={`seg-btn ${activeConfig.interpolation === id ? 'active' : ''}`}
                        onClick={() =>
                          updateCurrentMap(`切换 ${label} 插值`, (prev) => ({
                            ...prev,
                            interpolation: id,
                          }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <select
                    className="layer-bind-select"
                    value={activeConfig.grayscaleMode}
                    aria-label="明度映射算法"
                    onChange={(e) =>
                      updateCurrentMap('切换明度映射算法', (prev) => ({
                        ...prev,
                        grayscaleMode: e.target.value as GrayscaleMode,
                      }))
                    }
                  >
                    <option value="luma709">Rec.709 明度</option>
                    <option value="oklabL">OKLab 感知明度</option>
                    <option value="desaturate">均匀去色明度</option>
                  </select>
                </div>

                <label className="toggle-row" style={{ cursor: 'pointer' }}>
                  <span>保持原图层明度层次（仅换色相与彩度）</span>
                  <input
                    type="checkbox"
                    checked={activeConfig.preserveLuminance}
                    onChange={(e) =>
                      updateCurrentMap('切换保持原明度层次', (prev) => ({
                        ...prev,
                        preserveLuminance: e.target.checked,
                      }))
                    }
                  />
                </label>
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
