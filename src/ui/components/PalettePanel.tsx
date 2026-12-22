import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Pipette,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import { useState } from 'react';
import { getContrastInk } from '../../core/color/oklab.ts';
import { collectDynamicSubPartSuggestions } from '../../core/psd/dynamicPurposes.ts';
import { formatLayerNameWithPurpose } from '../../core/psd/layerSemantics.ts';
import {
  CATEGORY_METADATA,
  PART_CATEGORIES,
  type ColorPart,
  type GradientRampDirection,
  type IgnoredRegion,
  type LayerSemanticTag,
  type MissingColorCluster,
  type PartCategory,
  type PsdLayerNode,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';
import { LayerPurposeEditor, type LayerPurposeSaveMeta } from './LayerPurposeEditor.tsx';

interface PalettePanelProps {
  readonly parts: readonly ColorPart[];
  readonly missingColors: readonly MissingColorCluster[];
  readonly ignoredRegions: readonly IgnoredRegion[];
  readonly globalNotes: string;
  readonly psdLayers: readonly PsdLayerNode[];
  readonly layerTags: Record<string, LayerSemanticTag>;
  readonly selectedPartId: string | null;
  readonly highlightedMissingId: string | null;
  readonly hasActiveStopToFill: boolean;
  readonly rampDirection: GradientRampDirection;
  readonly onChangeGlobalNotes: (notes: string) => void;
  readonly onSelectPart: (partId: string) => void;
  readonly onUpdatePart: (
    partId: string,
    patch: Partial<ColorPart>,
    label: string,
    options?: EditOptions,
  ) => void;
  readonly onUpdateLayerTag: (
    layerId: string,
    next: LayerSemanticTag | null,
    meta?: LayerPurposeSaveMeta,
  ) => void;
  readonly onDeletePart: (partId: string) => void;
  readonly onRemoveColorFromPart: (partId: string, hexIndex: number) => void;
  readonly onStartAddColorEyedropper: (partId: string, label: string) => void;
  readonly onClickSwatch: (hex: string, partId: string) => void;
  readonly onApplyPartToMappedLayers: (part: ColorPart) => void;
  readonly onBatchApplyAllMapped: () => void;
  readonly onLocateMissing: (missingId: string) => void;
  readonly onPromoteMissingToPart: (cluster: MissingColorCluster) => void;
  readonly onRescueWasteRegion: (region: IgnoredRegion) => void;
}

export function PalettePanel({
  parts,
  missingColors,
  ignoredRegions,
  globalNotes,
  psdLayers,
  layerTags,
  selectedPartId,
  highlightedMissingId,
  hasActiveStopToFill,
  rampDirection,
  onChangeGlobalNotes,
  onSelectPart,
  onUpdatePart,
  onUpdateLayerTag,
  onDeletePart,
  onRemoveColorFromPart,
  onStartAddColorEyedropper,
  onClickSwatch,
  onApplyPartToMappedLayers,
  onBatchApplyAllMapped,
  onLocateMissing,
  onPromoteMissingToPart,
  onRescueWasteRegion,
}: PalettePanelProps) {
  const [activeCategory, setActiveCategory] = useState<'all' | PartCategory>('all');
  const [wasteOpen, setWasteOpen] = useState(false);
  const [editingPurposeKey, setEditingPurposeKey] = useState<string | null>(null);

  const paintableLayers = psdLayers.filter((l) => !l.isGroup && l.hasPixels);
  const mappedPartsCount = parts.filter((p) => p.mappedLayerIds.length > 0).length;

  const visibleParts =
    activeCategory === 'all'
      ? parts
      : parts.filter((p) => p.category === activeCategory);

  const groupedCategories = PART_CATEGORIES.filter((cat) =>
    visibleParts.some((p) => p.category === cat),
  );

  // Maintain global index numbers matching the pins on the color card
  const indexByPartId = new Map<string, number>();
  parts.forEach((p, i) => indexByPartId.set(p.id, i + 1));

  return (
    <>
      <div className="palette-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div className="pane-title">
            <span>分类色卡与部位配对</span>
            <span className="pane-meta">{parts.length} 项</span>
          </div>
          {mappedPartsCount > 0 && (
            <button
              id="btn-batch-apply"
              type="button"
              className="btn btn-sm btn-accent"
              onClick={onBatchApplyAllMapped}
              title="将所有已绑定 PSD 图层的部位一键生成并套用渐变映射"
            >
              <Wand2 size={12} />
              <span>一键套用全部 ({mappedPartsCount})</span>
            </button>
          )}
        </div>

        <div className="category-tabs" role="tablist" aria-label="部位分类筛选">
          <button
            type="button"
            className={`cat-tab ${activeCategory === 'all' ? 'active' : ''}`}
            onClick={() => setActiveCategory('all')}
          >
            全部 {parts.length}
          </button>
          {(
            [
              ['hair', '头发'],
              ['body', '身体'],
              ['clothing', '服饰'],
              ['accessory', '装饰'],
              ['other', '线稿'],
            ] as const
          ).map(([cat, shortLabel]) => {
            const count = parts.filter((p) => p.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                className={`cat-tab ${activeCategory === cat ? 'active' : ''}`}
                onClick={() => setActiveCategory(cat)}
              >
                {shortLabel}
                {count > 0 ? ` ${count}` : ''}
              </button>
            );
          })}
        </div>
      </div>

      <div className="palette-scroll">
        {/* Global Notes extracted from color card remarks */}
        {(globalNotes || parts.length > 0) && (
          <div className="global-notes-box">
            <div className="global-notes-label">
              <span>单主 / 色卡整体备注</span>
              <span style={{ color: 'var(--ink-muted)', fontWeight: 400 }}>可直接编辑</span>
            </div>
            <textarea
              rows={3}
              className="global-notes-input"
              value={globalNotes}
              placeholder="记录画师/单主备注，例如：以设定颜色位置为主、喜欢稍稍深一些的线稿…"
              onChange={(e) => onChangeGlobalNotes(e.target.value)}
            />
          </div>
        )}

        {/* Anti-omission Missing Colors Guard */}
        {missingColors.length > 0 && (
          <div className="guard-section">
            <div className="guard-header">
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <AlertTriangle size={13} />
                疑似遗漏色防漏复核 ({missingColors.length})
              </span>
              <span style={{ fontSize: 10.5, fontWeight: 400, color: 'var(--ink-secondary)' }}>
                未归类色块
              </span>
            </div>
            {missingColors.map((mc) => (
              <div
                key={mc.id}
                className="missing-row"
                style={{
                  borderColor:
                    highlightedMissingId === mc.id ? 'var(--warn)' : undefined,
                }}
              >
                <span className="swatch-dot" style={{ backgroundColor: mc.hex, width: 18, height: 18 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-primary)' }}>
                    {mc.suggestedLabel}
                  </div>
                  <div className="pane-meta">
                    {mc.hex} · 占比 {(mc.areaRatio * 100).toFixed(1)}%
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-icon-sm btn-ghost"
                  onClick={() => onLocateMissing(mc.id)}
                  title="在色卡图上定位该色块"
                >
                  <Crosshair size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-surface"
                  onClick={() => onPromoteMissingToPart(mc)}
                  title="收录为正式部位"
                >
                  <Plus size={12} />
                  <span>收录</span>
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Empty State before analysis */}
        {parts.length === 0 ? (
          <div className="callout" style={{ textAlign: 'center', padding: '18px 14px' }}>
            导入色卡后点击上方「智能识色配对」，即可自动按<strong>头发（前发/后发/挑染）</strong>、
            <strong>身体</strong>、<strong>服饰</strong>、<strong>装饰</strong>分类提取精确原图色值，并自动过滤水印文字废色。
          </div>
        ) : (
          groupedCategories.map((cat) => {
            const catParts = visibleParts.filter((p) => p.category === cat);
            return (
              <div key={cat} style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <div className="category-group-title">
                  <span>{CATEGORY_METADATA[cat].label}</span>
                  <span className="pane-meta">{catParts.length}</span>
                </div>

                {catParts.map((part) => {
                  const pinNo = indexByPartId.get(part.id) ?? 0;
                  const mainHex =
                    part.colors[Math.floor(part.colors.length / 2)]?.hex ?? '#666666';
                  const isSel = part.id === selectedPartId;

                  return (
                    <div
                      key={part.id}
                      className={`part-item ${isSel ? 'selected' : ''}`}
                      onClick={() => onSelectPart(part.id)}
                    >
                      <div className="part-header">
                        <span
                          className="part-index"
                          style={{
                            backgroundColor: mainHex,
                            color: getContrastInk(mainHex),
                          }}
                        >
                          {pinNo}
                        </span>
                        <input
                          type="text"
                          className="part-title-input"
                          value={part.label}
                          aria-label="部位名称"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            onUpdatePart(part.id, { label: e.target.value }, '修改部位名称', {
                              coalesceKey: `part-label:${part.id}`,
                              coalesceMs: 900,
                            })
                          }
                        />
                        <input
                          type="text"
                          list={`palette-subpart-list-${part.category}`}
                          className="part-sub-input"
                          value={part.subPart}
                          aria-label="细分部位（可自由输入）"
                          placeholder="自由填用途"
                          title="可自由输入细分用途，也可点开下拉选择建议项"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            onUpdatePart(part.id, { subPart: e.target.value }, '修改细分部位', {
                              coalesceKey: `part-subpart:${part.id}`,
                              coalesceMs: 900,
                            })
                          }
                        />
                        <datalist id={`palette-subpart-list-${part.category}`}>
                          {collectDynamicSubPartSuggestions(parts, part.category).map((sp) => (
                            <option key={sp} value={sp} />
                          ))}
                        </datalist>
                        <button
                          type="button"
                          className="btn btn-icon-sm btn-ghost"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeletePart(part.id);
                          }}
                          title="删除该部位"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>

                      {/* Extracted Exact Color Ramp Swatches (preserves labeled card order, or aligns with rampDirection) */}
                      <div className="swatch-row">
                        {(() => {
                          const hasCustomLabels = part.colors.some((c) => Boolean(c.label?.trim()));
                          const ordered =
                            !hasCustomLabels && rampDirection === 'light-left'
                              ? [...part.colors.map((c, idx) => ({ c, idx }))].reverse()
                              : part.colors.map((c, idx) => ({ c, idx }));
                          return ordered.map(({ c, idx }) => (
                            <button
                              key={`${c.hex}_${idx}`}
                              type="button"
                              className="swatch-chip"
                              onClick={(e) => {
                                e.stopPropagation();
                                onClickSwatch(c.hex, part.id);
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                if (part.colors.length > 1) {
                                  onRemoveColorFromPart(part.id, idx);
                                }
                              }}
                              title={
                                hasActiveStopToFill
                                  ? `点击填入当前选中的渐变节点（${c.label ? `${c.label} ` : ''}${c.hex}），右键可移除`
                                  : `点击复制/同步画笔色 ${c.label ? `${c.label} ` : ''}${c.hex}（右键可移除）`
                              }
                            >
                              <span
                                className="swatch-dot"
                                style={{ backgroundColor: c.hex }}
                              />
                              {c.label?.trim() && (
                                <span className="swatch-chip-label">{c.label.trim()}</span>
                              )}
                              <span>{c.hex}</span>
                            </button>
                          ));
                        })()}
                        <button
                          type="button"
                          className="swatch-add-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartAddColorEyedropper(part.id, part.label);
                          }}
                          title="在色卡图上点选补采颜色到此部位"
                        >
                          <Pipette size={11} />
                          <span>补色</span>
                        </button>
                      </div>

                      {/* Part Remark / Note */}
                      <input
                        type="text"
                        className="part-note-input"
                        value={part.notes}
                        placeholder="添加部位备注（如：发尾偏酒红 / 暗部压深）…"
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          onUpdatePart(part.id, { notes: e.target.value }, '编辑部位备注', {
                            coalesceKey: `part-note:${part.id}`,
                            coalesceMs: 900,
                          })
                        }
                      />

                      {/* PSD Layer Pairing + 1-Tap Apply Gradient Map */}
                      <div className="part-mapping-row" onClick={(e) => e.stopPropagation()}>
                        <select
                          className="layer-bind-select"
                          value={part.mappedLayerIds[0] ?? ''}
                          aria-label="绑定 PSD 图层"
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdatePart(
                              part.id,
                              { mappedLayerIds: val ? [val] : [] },
                              '更改 PSD 图层绑定',
                            );
                          }}
                        >
                          <option value="">
                            {paintableLayers.length === 0
                              ? '先导入 PSD 图层…'
                              : '选择对应 PSD 图层…'}
                          </option>
                          {paintableLayers.map((layer) => (
                            <option key={layer.id} value={layer.id}>
                              {formatLayerNameWithPurpose(layer, layerTags[layer.id], { usePath: true })}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={part.mappedLayerIds.length === 0 || part.colors.length === 0}
                          onClick={() => onApplyPartToMappedLayers(part)}
                          title="用该部位的暗→固有→亮色阶一键生成并套用到绑定的 PSD 图层渐变映射"
                        >
                          <Sparkles size={12} />
                          <span>套用渐变</span>
                        </button>
                      </div>

                      {part.mappedLayerIds.length > 0 && (() => {
                        const primaryLayerId = part.mappedLayerIds[0];
                        const primaryLayer = psdLayers.find((l) => l.id === primaryLayerId) ?? null;
                        const editKey = `${part.id}:${primaryLayerId}`;
                        const isEditingThis = editingPurposeKey === editKey;

                        return (
                          <div onClick={(e) => e.stopPropagation()}>
                            <div className="palette-paired-row">
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
                                <Check size={11} style={{ flexShrink: 0 }} />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  已配对：
                                  {part.mappedLayerIds
                                    .map((id) => {
                                      const foundLayer = psdLayers.find((l) => l.id === id);
                                      return foundLayer
                                        ? formatLayerNameWithPurpose(foundLayer, layerTags[id])
                                        : id;
                                    })
                                    .join('、')}
                                </span>
                              </span>
                              {primaryLayer && (
                                <button
                                  type="button"
                                  className={`palette-purpose-btn ${isEditingThis ? 'active' : ''}`}
                                  onClick={() =>
                                    setEditingPurposeKey(isEditingThis ? null : editKey)
                                  }
                                  title="手动修正该 PSD 图层的识别用途（如前发/后发/配饰/线稿保护/眼泪保护）"
                                >
                                  <SlidersHorizontal size={10} />
                                  <span>改用途</span>
                                </button>
                              )}
                            </div>

                            {isEditingThis && primaryLayer && (
                              <LayerPurposeEditor
                                key={primaryLayer.id}
                                layer={primaryLayer}
                                existingTag={layerTags[primaryLayer.id]}
                                colorParts={parts}
                                onSave={(nextTag, meta) => {
                                  onUpdateLayerTag(primaryLayer.id, nextTag, meta);
                                  setEditingPurposeKey(null);
                                }}
                                onClear={() => {
                                  onUpdateLayerTag(primaryLayer.id, null);
                                  setEditingPurposeKey(null);
                                }}
                                onCancel={() => setEditingPurposeKey(null)}
                              />
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            );
          })
        )}

        {/* Collapsible Filtered Waste Regions Audit Drawer */}
        {ignoredRegions.length > 0 && (
          <div className="waste-section">
            <button
              type="button"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                width: '100%',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--ink-secondary)',
              }}
              onClick={() => setWasteOpen((v) => !v)}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                {wasteOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                已自动屏蔽的废色/文字区域 ({ignoredRegions.length})
              </span>
              <span style={{ fontSize: 10.5, color: 'var(--ink-muted)', fontWeight: 400 }}>
                防误采
              </span>
            </button>

            {wasteOpen &&
              ignoredRegions.map((ig) => (
                <div key={ig.id} className="waste-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {ig.sampleHex && (
                      <span
                        className="swatch-dot"
                        style={{ backgroundColor: ig.sampleHex, width: 13, height: 13 }}
                      />
                    )}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ig.reason}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onRescueWasteRegion(ig)}
                    title="如果该区域实际包含有效设定色，点击解除屏蔽并提取"
                  >
                    <RotateCcw size={11} />
                    <span>恢复</span>
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>
    </>
  );
}
