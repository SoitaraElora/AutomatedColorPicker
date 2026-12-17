import {
  ArrowLeftRight,
  CornerDownRight,
  Eye,
  EyeOff,
  Folder,
  Layers,
  Pipette,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  createStopId,
  gradientConfigToCss,
  sortStops,
  synthesizeGradientMapFromColors,
} from '../../core/color/gradient.ts';
import { clamp01 } from '../../core/color/oklab.ts';
import type {
  ColorPart,
  GradientInterpolation,
  GradientMapConfig,
  GradientPresetStyle,
  GradientRampDirection,
  GradientStop,
  GrayscaleMode,
  PsdDocumentModel,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';

interface LayerGradientPanelProps {
  readonly doc: PsdDocumentModel | null;
  readonly parts: readonly ColorPart[];
  readonly selectedLayerId: string | null;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly activeStopId: string | null;
  readonly isPickingStopColor: boolean;
  readonly rampDirection: GradientRampDirection;
  readonly onToggleRampDirection: () => void;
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

const PRESET_OPTIONS: ReadonlyArray<{ readonly id: GradientPresetStyle; readonly label: string }> = [
  { id: 'natural', label: '自然影调' },
  { id: 'cel', label: '赛璐璐' },
  { id: 'deep', label: '深邃线稿' },
  { id: 'exact', label: '原色保留' },
];

export function LayerGradientPanel({
  doc,
  parts,
  selectedLayerId,
  gradientMaps,
  visibilityOverrides,
  activeStopId,
  isPickingStopColor,
  rampDirection,
  onToggleRampDirection,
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
  const isLightLeft = rampDirection === 'light-left';

  const selectedLayer = doc?.layers.find((l) => l.id === selectedLayerId) ?? null;
  const activeConfig =
    selectedLayer && !selectedLayer.isGroup ? gradientMaps[selectedLayer.id] ?? null : null;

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
        </div>
        <span className="pane-meta">
          {doc ? `${doc.renderOrderIds.length} 像素层` : '未导入'}
        </span>
      </div>

      {/* Hierarchical PSD Layer Tree */}
      <div className="layer-tree-scroll">
        {!doc ? (
          <div className="callout" style={{ margin: 6, textAlign: 'center' }}>
            导入 PSD 后将在此显示完整分组、剪贴蒙版与混合模式。
          </div>
        ) : (
          doc.layers.map((layer) => {
            const hasOv = Object.prototype.hasOwnProperty.call(visibilityOverrides, layer.id);
            const ownVisible = hasOv ? visibilityOverrides[layer.id] : !layer.hidden;
            const gm = gradientMaps[layer.id];
            const isSel = layer.id === selectedLayerId;

            return (
              <div
                key={layer.id}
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
