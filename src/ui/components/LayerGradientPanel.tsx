import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { BlendMode } from 'ag-psd';
import {
  ArrowLeftRight,
  CornerDownRight,
  Eraser,
  Eye,
  EyeOff,
  Folder,
  GripVertical,
  Layers,
  Loader2,
  Paintbrush,
  Pipette,
  Plus,
  RotateCcw,
  ScanEye,
  Trash2,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  createStopId,
  gradientConfigToCss,
  sortStops,
  synthesizeGradientMapFromColors,
} from '../../core/color/gradient.ts';
import { clamp01 } from '../../core/color/oklab.ts';
import {
  getProcreateBlendModeLabel,
  normalizeBlendMode,
  PROCREATE_BLEND_GROUPS,
  PROCREATE_BLEND_MODES,
} from '../../core/psd/blendModes.ts';
import { buildDynamicPurposesFromParts } from '../../core/psd/dynamicPurposes.ts';
import { formatLayerPurposeLabel } from '../../core/psd/layerSemantics.ts';
import type { EffectiveLayerNode } from '../../core/psd/layerStack.ts';
import {
  CATEGORY_METADATA,
  type ColorPart,
  type GradientInterpolation,
  type GradientMapConfig,
  type GradientPresetStyle,
  type GradientRampDirection,
  type GradientStop,
  type GrayscaleMode,
  type LayerSemanticTag,
  type PsdDocumentModel,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';
import { LayerPurposeEditor, type LayerPurposeSaveMeta } from './LayerPurposeEditor.tsx';

interface LayerGradientPanelProps {
  readonly doc: PsdDocumentModel | null;
  readonly effectiveLayers: readonly EffectiveLayerNode[];
  readonly parts: readonly ColorPart[];
  readonly selectedLayerId: string | null;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly layerTags: Record<string, LayerSemanticTag>;
  readonly isIdentifyingLayers: boolean;
  readonly activeStopId: string | null;
  readonly isPickingStopColor: boolean;
  readonly rampDirection: GradientRampDirection;
  readonly autoRange: boolean;
  readonly onToggleRampDirection: () => void;
  readonly onToggleAutoRange: () => void;
  readonly onIdentifyLayersWithAi: (scanAll?: boolean) => void;
  readonly onUpdateLayerTag: (
    layerId: string,
    next: LayerSemanticTag | null,
    meta?: LayerPurposeSaveMeta,
  ) => void;
  readonly onSelectLayer: (layerId: string) => void;
  readonly onToggleLayerVisibility: (layerId: string, nextVisible: boolean) => void;
  readonly onCreateLayer: () => void;
  readonly onDeleteCustomLayer: (layerId: string) => void;
  readonly onRenameCustomLayer: (layerId: string, name: string) => void;
  readonly onReorderLayers: (activeId: string, overId: string) => void;
  readonly onUpdateLayerBlendMode: (layerId: string, mode: BlendMode) => void;
  readonly onUpdateLayerOpacity: (layerId: string, opacity: number, options?: EditOptions) => void;
  readonly onToggleLayerClipping: (layerId: string, clipping: boolean) => void;
  readonly onClearLayerPaint: (layerId: string) => void;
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

const PRESET_OPTIONS: ReadonlyArray<{ readonly id: GradientPresetStyle; readonly label: string }> = [
  { id: 'natural', label: '自然影调' },
  { id: 'cel', label: '赛璐璐' },
  { id: 'deep', label: '深邃线稿' },
  { id: 'exact', label: '原色保留' },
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
  const purposeText = formatLayerPurposeLabel(tag);
  if (tag.role === 'lineart') {
    return {
      text: purposeText,
      className: 'layer-tag-pill role-protected',
      title: '线稿保护层：一键套用时自动跳过（点击可修改用途）',
    };
  }
  if (tag.role === 'effect') {
    return {
      text: purposeText,
      className: 'layer-tag-pill role-protected',
      title: `${tag.label}保护层：一键套用时自动跳过，避免误染（点击可修改用途）`,
    };
  }
  if (tag.role === 'background') {
    return {
      text: purposeText,
      className: 'layer-tag-pill role-protected',
      title: '背景保护层：一键套用时自动跳过（点击可修改用途）',
    };
  }
  const srcLabel =
    tag.source === 'vlm' ? 'AI 拼图识别' : tag.source === 'manual' ? '手动标记' : '命名规则';
  return {
    text: purposeText,
    className: `layer-tag-pill role-paint ${tag.source === 'vlm' ? 'src-vlm' : ''}`,
    title: `语义用途：${CATEGORY_METADATA[tag.category].label} / ${tag.subPart}${tag.slotIndex ? ` #${tag.slotIndex}` : ''}（${srcLabel}，点击可手动修正）`,
  };
}

interface SortableLayerRowProps {
  readonly layer: EffectiveLayerNode;
  readonly colorParts: readonly ColorPart[];
  readonly isSelected: boolean;
  readonly gm: GradientMapConfig | undefined;
  readonly tag: LayerSemanticTag | undefined;
  readonly isEditingTag: boolean;
  readonly rampDirection: GradientRampDirection;
  readonly onSelect: () => void;
  readonly onToggleVisibility: () => void;
  readonly onToggleTagEditor: () => void;
  readonly onSaveTag: (next: LayerSemanticTag, meta?: LayerPurposeSaveMeta) => void;
  readonly onClearTag: () => void;
  readonly onCancelTag: () => void;
}

function SortableLayerRow({
  layer,
  colorParts,
  isSelected,
  gm,
  tag,
  isEditingTag,
  rampDirection,
  onSelect,
  onToggleVisibility,
  onToggleTagEditor,
  onSaveTag,
  onClearTag,
  onCancelTag,
}: SortableLayerRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: layer.id, disabled: layer.isGroup });

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
    position: isDragging ? 'relative' : undefined,
  };

  const ownVisible = !layer.hidden;
  const pill = !layer.isGroup && layer.hasPixels ? getTagPillDisplay(tag) : null;
  const blendLabel =
    !layer.isGroup && normalizeBlendMode(layer.blendMode) !== 'normal'
      ? getProcreateBlendModeLabel(layer.blendMode)
      : null;

  return (
    <div ref={setNodeRef} style={style}>
      <div
        className={`layer-row ${isSelected ? 'selected' : ''} ${!ownVisible ? 'hidden-layer' : ''} ${isDragging ? 'dragging-layer' : ''}`}
        style={{ paddingLeft: 6 + layer.depth * 14 }}
        onClick={() => {
          if (!layer.isGroup) onSelect();
        }}
        data-layer-id={layer.id}
      >
        {!layer.isGroup ? (
          <button
            type="button"
            className="layer-drag-handle"
            aria-label={`拖动调整「${layer.name}」顺序`}
            title="拖动调整图层上下顺序（支持触控长按拖拽）"
            onClick={(e) => e.stopPropagation()}
            {...attributes}
            {...listeners}
          >
            <GripVertical size={12} />
          </button>
        ) : (
          <span style={{ width: 14, flexShrink: 0 }} />
        )}

        <button
          type="button"
          className="layer-vis-btn"
          onClick={(e) => {
            e.stopPropagation();
            onToggleVisibility();
          }}
          title={ownVisible ? '隐藏图层' : '显示图层'}
        >
          {ownVisible ? <Eye size={13} /> : <EyeOff size={13} />}
        </button>

        {layer.clipping && (
          <CornerDownRight
            size={12}
            style={{ color: 'var(--accent)', flexShrink: 0 }}
            aria-label="剪贴蒙版"
          />
        )}

        {layer.isGroup ? (
          <Folder size={13} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} />
        ) : layer.isCustom ? (
          <span
            className="layer-swatch-mini custom-layer-swatch"
            title="新建可绘制图层"
          >
            <Paintbrush size={9} />
          </span>
        ) : (
          <span
            className="layer-swatch-mini"
            style={{ backgroundColor: layer.dominantHex ?? '#55555b' }}
          />
        )}

        <span
          className={`layer-name ${layer.isGroup ? 'layer-group-name' : ''}`}
          title={layer.path !== layer.name ? layer.path : layer.name}
        >
          {layer.name}
        </span>

        {layer.hasPaintOps && !layer.isGroup && (
          <span className="layer-paint-dot" title="该图层包含笔刷/橡皮/油漆桶绘制内容" />
        )}

        {pill && (
          <button
            type="button"
            className={pill.className}
            title={pill.title}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTagEditor();
            }}
          >
            {pill.text}
          </button>
        )}

        {blendLabel && <span className="layer-badge">{blendLabel}</span>}

        {!layer.isGroup && layer.opacity < 0.995 && (
          <span className="layer-badge">{Math.round(layer.opacity * 100)}%</span>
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

      {isEditingTag && (
        <LayerPurposeEditor
          key={layer.id}
          layer={layer}
          existingTag={tag}
          colorParts={colorParts}
          onSave={onSaveTag}
          onClear={onClearTag}
          onCancel={onCancelTag}
        />
      )}
    </div>
  );
}

export function LayerGradientPanel({
  doc,
  effectiveLayers,
  parts,
  selectedLayerId,
  gradientMaps,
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
  onCreateLayer,
  onDeleteCustomLayer,
  onRenameCustomLayer,
  onReorderLayers,
  onUpdateLayerBlendMode,
  onUpdateLayerOpacity,
  onToggleLayerClipping,
  onClearLayerPaint,
  onUpdateGradientMap,
  onBeginHistoryTransaction,
  onCommitHistoryTransaction,
  onSetActiveStopId,
  onRequestPickStopFromCard,
}: LayerGradientPanelProps) {
  const rampBarRef = useRef<HTMLDivElement>(null);
  const [hexEdit, setHexEdit] = useState<{ readonly stopId: string; readonly value: string } | null>(null);
  const [editingTagLayerId, setEditingTagLayerId] = useState<string | null>(null);
  const isLightLeft = rampDirection === 'light-left';

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 160, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const selectedLayer = effectiveLayers.find((l) => l.id === selectedLayerId) ?? null;
  const activeConfig =
    selectedLayer && !selectedLayer.isGroup ? gradientMaps[selectedLayer.id] ?? null : null;

  const paintableLayers = effectiveLayers.filter((l) => !l.isGroup && l.hasPixels);
  const sortableLeafIds = effectiveLayers.filter((l) => !l.isGroup).map((l) => l.id);
  const untaggedCount = paintableLayers.filter((l) => !l.isCustom && !layerTags[l.id]).length;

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

  const toggleTagEditor = (layerId: string) => {
    if (editingTagLayerId === layerId) {
      setEditingTagLayerId(null);
      return;
    }
    onSelectLayer(layerId);
    setEditingTagLayerId(layerId);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    onReorderLayers(String(active.id), String(over.id));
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
          <span>图层</span>
          <span className="pane-meta">
            {doc ? `${sortableLeafIds.length} 层` : '未导入'}
          </span>
        </div>
        {doc && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              id="btn-create-layer"
              type="button"
              className="btn btn-sm btn-surface"
              style={{ height: 24, padding: '0 7px', fontSize: 11 }}
              onClick={onCreateLayer}
              title="在当前选中图层上方新建空白图层（可用于笔刷、橡皮擦、参考线稿油漆桶填色）"
            >
              <Plus size={12} />
              <span>新建</span>
            </button>
            {paintableLayers.length > 0 && (
              <button
                id="btn-identify-layers"
                type="button"
                className={`btn btn-sm ${untaggedCount > 0 ? 'btn-accent' : 'btn-surface'}`}
                style={{ height: 24, padding: '0 7px', fontSize: 11 }}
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
                      ? `AI识层(${untaggedCount})`
                      : 'AI识层'}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Draggable Procreate-Style Layer Stack */}
      <div className="layer-tree-scroll">
        {!doc ? (
          <div className="callout" style={{ margin: 6, textAlign: 'center' }}>
            导入 PSD 后可新建图层、拖动排序、切换 26 种 Procreate 混合模式，并使用笔刷 / 橡皮擦 / 油漆桶与渐变映射。
          </div>
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={sortableLeafIds} strategy={verticalListSortingStrategy}>
              {effectiveLayers.map((layer) => (
                <SortableLayerRow
                  key={layer.id}
                  layer={layer}
                  colorParts={parts}
                  isSelected={layer.id === selectedLayerId}
                  gm={gradientMaps[layer.id]}
                  tag={layerTags[layer.id]}
                  isEditingTag={editingTagLayerId === layer.id}
                  rampDirection={rampDirection}
                  onSelect={() => onSelectLayer(layer.id)}
                  onToggleVisibility={() => onToggleLayerVisibility(layer.id, layer.hidden)}
                  onToggleTagEditor={() => toggleTagEditor(layer.id)}
                  onSaveTag={(nextTag, meta) => {
                    onUpdateLayerTag(layer.id, nextTag, meta);
                    setEditingTagLayerId(null);
                  }}
                  onClearTag={() => {
                    onUpdateLayerTag(layer.id, null);
                    setEditingTagLayerId(null);
                  }}
                  onCancelTag={() => setEditingTagLayerId(null)}
                />
              ))}
            </SortableContext>
          </DndContext>
        )}
      </div>

      {/* Selected Layer Procreate Properties Strip (26 Blend Modes + Opacity + Clipping + Custom Actions) */}
      {doc && selectedLayer && !selectedLayer.isGroup && (
        <div className="layer-props-strip" aria-label="选中图层混合模式与属性">
          <div className="layer-props-row">
            <select
              id="select-layer-blend-mode"
              className="layer-bind-select"
              style={{ flex: 1, minWidth: 110 }}
              aria-label="图层混合模式"
              title="切换 Procreate 图层混合模式（支持全部 26 种）"
              value={normalizeBlendMode(selectedLayer.blendMode)}
              onChange={(e) => onUpdateLayerBlendMode(selectedLayer.id, e.target.value as BlendMode)}
            >
              {PROCREATE_BLEND_GROUPS.map((group) => (
                <optgroup key={group} label={group}>
                  {PROCREATE_BLEND_MODES.filter((m) => m.group === group).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>

            <button
              id="btn-toggle-layer-clipping"
              type="button"
              className={`btn btn-sm ${selectedLayer.clipping ? 'btn-accent' : 'btn-surface'}`}
              style={{ height: 28, padding: '0 7px', fontSize: 11 }}
              onClick={() => onToggleLayerClipping(selectedLayer.id, !selectedLayer.clipping)}
              title="切换剪贴蒙版（仅在下方图层不透明像素范围内显示）"
            >
              <CornerDownRight size={12} />
              <span>剪贴</span>
            </button>

            {selectedLayer.hasPaintOps && (
              <button
                id="btn-clear-layer-paint"
                type="button"
                className="btn btn-icon-sm btn-ghost"
                onClick={() => onClearLayerPaint(selectedLayer.id)}
                title="清空该图层上的笔刷/橡皮/油漆桶绘制内容（可撤回）"
              >
                <Eraser size={13} />
              </button>
            )}

            {selectedLayer.isCustom && (
              <button
                id="btn-delete-custom-layer"
                type="button"
                className="btn btn-icon-sm btn-ghost"
                onClick={() => onDeleteCustomLayer(selectedLayer.id)}
                title="删除此新建图层（可撤回）"
              >
                <Trash2 size={13} />
              </button>
            )}
          </div>

          <div className="layer-props-row">
            {selectedLayer.isCustom && (
              <input
                id="input-custom-layer-name"
                type="text"
                className="part-note-input"
                style={{ width: 96, flex: '0 0 auto', height: 24, fontSize: 11 }}
                aria-label="新建图层名称"
                value={selectedLayer.name}
                onChange={(e) => onRenameCustomLayer(selectedLayer.id, e.target.value)}
              />
            )}
            <label className="layer-opacity-inline">
              <span>不透明度</span>
              <input
                id="range-layer-opacity"
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(selectedLayer.opacity * 100)}
                onChange={(e) =>
                  onUpdateLayerOpacity(selectedLayer.id, Number(e.target.value) / 100, {
                    coalesceKey: `layer-opacity:${selectedLayer.id}`,
                    coalesceMs: 700,
                  })
                }
              />
              <span className="pane-meta" style={{ minWidth: 32, textAlign: 'right' }}>
                {Math.round(selectedLayer.opacity * 100)}%
              </span>
            </label>
          </div>
        </div>
      )}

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
            {/* Quick-fill from any recognized ColorCard Part OR individual named color dot */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {(() => {
                const dynOptions = buildDynamicPurposesFromParts(parts);
                const wholeOpts = dynOptions.filter((o) => !o.isSingleDot);
                const dotOpts = dynOptions.filter((o) => o.isSingleDot);
                return (
                  <select
                    id="select-layer-quick-apply-part"
                    className="layer-bind-select"
                    value={activeConfig?.sourcePartId ? `part:${activeConfig.sourcePartId}` : ''}
                    aria-label="从色卡部位或命名色点快速填充渐变"
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      const picked = dynOptions.find((o) => o.id === val);
                      if (!picked) return;
                      const parentPart = parts.find((item) => item.id === picked.partId);
                      if (!parentPart) return;
                      if (picked.isSingleDot && picked.colorIndex !== undefined) {
                        const singleColor = parentPart.colors[picked.colorIndex];
                        if (!singleColor) return;
                        const next = synthesizeGradientMapFromColors([singleColor], {
                          style: activeConfig?.presetStyle ?? 'natural',
                          sourcePartId: parentPart.id,
                          existingStrength: activeConfig?.strength ?? 1,
                          targetLuminance: autoRange ? selectedLayer.luminanceStats : undefined,
                        });
                        onUpdateGradientMap(
                          selectedLayer.id,
                          next,
                          `套用「${picked.displayText}」单点渐变`,
                        );
                        onSetActiveStopId(next.stops[Math.floor(next.stops.length / 2)]?.id ?? null);
                      } else {
                        applyPartPreset(
                          parentPart,
                          activeConfig?.presetStyle ?? 'natural',
                          `套用「${parentPart.label}」渐变`,
                        );
                      }
                    }}
                  >
                    <option value="">
                      {parts.length > 0
                        ? `套用色卡部位/色点到「${selectedLayer.name}」…`
                        : '识别色卡后可一键导入色阶…'}
                    </option>
                    {wholeOpts.length > 0 && (
                      <optgroup label="整组色卡部位">
                        {wholeOpts.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.displayText} ({opt.colorsCount}色)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {dotOpts.length > 0 && (
                      <optgroup label="单个命名色点">
                        {dotOpts.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.displayText} ({opt.hex})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                );
              })()}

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
