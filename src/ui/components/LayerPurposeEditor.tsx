import { Check, Sparkles, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  buildDynamicPurposesFromParts,
  collectDynamicSubPartSuggestions,
  type DynamicColorCardPurpose,
} from '../../core/psd/dynamicPurposes.ts';
import {
  CATEGORY_METADATA,
  PART_CATEGORIES,
  type ColorPart,
  type LayerSemanticRole,
  type LayerSemanticTag,
  type PartCategory,
  type PsdLayerNode,
} from '../../core/types.ts';

export interface LayerPurposeSaveMeta {
  /** Explicit ColorPart ID chosen from the live color-card purpose picker for instant pairing */
  readonly bindPartId?: string;
}

interface LayerPurposeEditorProps {
  readonly layer: PsdLayerNode;
  readonly existingTag: LayerSemanticTag | undefined;
  readonly colorParts?: readonly ColorPart[];
  readonly onSave: (nextTag: LayerSemanticTag, meta?: LayerPurposeSaveMeta) => void;
  readonly onClear?: () => void;
  readonly onCancel: () => void;
  readonly className?: string;
}

const ROLE_OPTIONS: ReadonlyArray<{ readonly id: LayerSemanticRole; readonly label: string }> = [
  { id: 'paint', label: '填色层 (自动配对)' },
  { id: 'lineart', label: '线稿·保护 (跳过)' },
  { id: 'effect', label: '特效·保护 (跳过)' },
  { id: 'background', label: '背景·保护 (跳过)' },
];

const EFFECT_SUBPARTS = ['眼泪/泪光', '背后投影/阴影', '阴影叠色', '高光'] as const;

interface EditorDraft {
  readonly role: LayerSemanticRole;
  readonly category: PartCategory;
  readonly subPart: string;
  readonly slotIndex: string;
  readonly label: string;
  readonly selectedPurposeId: string;
  readonly bindPartId?: string;
}

function createInitialDraft(existing: LayerSemanticTag | undefined): EditorDraft {
  const category: PartCategory = existing?.category ?? 'hair';
  const subPart = existing?.subPart ?? CATEGORY_METADATA[category].subParts[0];
  const slotIndex = existing?.slotIndex ? String(existing.slotIndex) : '';
  const role: LayerSemanticRole = existing?.role ?? 'paint';
  return {
    role,
    category,
    subPart,
    slotIndex,
    label: existing?.label ?? subPart,
    selectedPurposeId: '',
  };
}

/**
 * Reusable inline/popover editor for manually fixing a PSD layer's semantic purpose
 * (used in LayerGradientPanel, PalettePanel, and ColorCardPanel Fullscreen view).
 * Dynamically syncs live color-card part names & custom per-dot names so matching
 * and 1-click fill always stay aligned with the current color card!
 */
export function LayerPurposeEditor({
  layer,
  existingTag,
  colorParts = [],
  onSave,
  onClear,
  onCancel,
  className = '',
}: LayerPurposeEditorProps) {
  const [draft, setDraft] = useState<EditorDraft>(() => createInitialDraft(existingTag));

  const dynamicPurposes = useMemo(
    () => buildDynamicPurposesFromParts(colorParts),
    [colorParts],
  );
  const wholePartPurposes = useMemo(
    () => dynamicPurposes.filter((p) => !p.isSingleDot),
    [dynamicPurposes],
  );
  const singleDotPurposes = useMemo(
    () => dynamicPurposes.filter((p) => p.isSingleDot),
    [dynamicPurposes],
  );
  const dynamicSubSuggestions = useMemo(
    () => collectDynamicSubPartSuggestions(colorParts, draft.category),
    [colorParts, draft.category],
  );

  const applyDynamicPurpose = (opt: DynamicColorCardPurpose) => {
    setDraft({
      role: 'paint',
      category: opt.category,
      subPart: opt.subPart,
      slotIndex: opt.slotIndex ? String(opt.slotIndex) : '',
      label: opt.label,
      selectedPurposeId: opt.id,
      bindPartId: opt.partId,
    });
  };

  const handleSave = () => {
    const parsedSlot = draft.slotIndex ? Number.parseInt(draft.slotIndex, 10) : undefined;
    const validSlot =
      parsedSlot !== undefined && Number.isFinite(parsedSlot) && parsedSlot >= 1
        ? parsedSlot
        : undefined;
    const cleanSub = draft.subPart.trim() || CATEGORY_METADATA[draft.category].subParts[0];
    const cleanLabel =
      draft.label.trim() || (validSlot ? `${cleanSub}-${validSlot}` : cleanSub);

    onSave(
      {
        category: draft.category,
        subPart: cleanSub,
        slotIndex: draft.role === 'paint' ? validSlot : undefined,
        label: cleanLabel,
        role: draft.role,
        source: 'manual',
        confidence: 1,
      },
      draft.role === 'paint' && draft.bindPartId ? { bindPartId: draft.bindPartId } : undefined,
    );
  };

  return (
    <div
      className={`layer-tag-editor ${className}`.trim()}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          fontSize: 11,
          color: 'var(--ink-secondary)',
        }}
      >
        <strong style={{ color: 'var(--ink-primary)', fontWeight: 600 }}>
          修改图层用途：「{layer.name}」
        </strong>
        <span className="pane-meta">自动写入模板缓存</span>
      </div>

      {/* Live Color-Card Purpose Sync Picker (updates automatically whenever AI or user names color dots!) */}
      {dynamicPurposes.length > 0 && (
        <div className="layer-purpose-card-box">
          <div className="layer-purpose-card-header">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={11} style={{ color: 'var(--accent)' }} />
              <span>同步自当前色卡（选中后自动配对一键填色）</span>
            </span>
          </div>

          <select
            id="select-layer-purpose-from-card"
            className="layer-bind-select"
            aria-label="从当前色卡同步用途"
            value={draft.selectedPurposeId}
            onChange={(e) => {
              const found = dynamicPurposes.find((p) => p.id === e.target.value);
              if (found) applyDynamicPurpose(found);
            }}
          >
            <option value="">快捷对齐当前色卡部位 / 命名色点…</option>
            {wholePartPurposes.length > 0 && (
              <optgroup label="色卡整组部位（套用整组色阶）">
                {wholePartPurposes.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.displayText} ({opt.colorsCount}色)
                  </option>
                ))}
              </optgroup>
            )}
            {singleDotPurposes.length > 0 && (
              <optgroup label="色卡命名色点（单点精准填色）">
                {singleDotPurposes.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.displayText} ({opt.hex})
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <div className="layer-purpose-card-picks">
            {dynamicPurposes.map((opt) => {
              const isPicked =
                draft.selectedPurposeId === opt.id ||
                (!draft.selectedPurposeId &&
                  draft.role === 'paint' &&
                  draft.label.trim() === opt.label);
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-purpose-chip-id={opt.id}
                  className={`layer-purpose-chip ${isPicked ? 'active' : ''} ${opt.isSingleDot ? 'dot-chip' : ''}`}
                  onClick={() => applyDynamicPurpose(opt)}
                  title={
                    opt.isSingleDot
                      ? `单点精准配对「${opt.displayText}」(${opt.hex})，保存后一键套用仅用该点色`
                      : `整组配对「${opt.displayText}」(${opt.colorsCount}色)，保存后自动绑定`
                  }
                >
                  <span
                    className="swatch-dot"
                    style={{ backgroundColor: opt.hex, width: 10, height: 10, borderRadius: 3 }}
                  />
                  <span>{opt.isSingleDot ? opt.label : opt.displayText}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="layer-tag-editor-grid">
        <label className="layer-tag-editor-label">
          <span>图层用途</span>
          <select
            className="layer-bind-select"
            aria-label="图层用途"
            value={draft.role}
            onChange={(e) => {
              const nextRole = e.target.value as LayerSemanticRole;
              if (nextRole === 'lineart') {
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: 'other',
                  subPart: '线稿',
                  slotIndex: '',
                  label: '线稿',
                  selectedPurposeId: '',
                  bindPartId: undefined,
                });
              } else if (nextRole === 'effect') {
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: 'other',
                  subPart: '眼泪/泪光',
                  slotIndex: '',
                  label: '眼泪/泪光',
                  selectedPurposeId: '',
                  bindPartId: undefined,
                });
              } else if (nextRole === 'background') {
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: 'accessory',
                  subPart: '背景/特效',
                  slotIndex: '',
                  label: '背景底色',
                  selectedPurposeId: '',
                  bindPartId: undefined,
                });
              } else {
                const nextCat = draft.category === 'other' ? 'hair' : draft.category;
                const nextSub = draft.subPart.trim() || CATEGORY_METADATA[nextCat].subParts[0];
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: nextCat,
                  subPart: nextSub,
                  label: draft.slotIndex ? `${nextSub}-${draft.slotIndex}` : nextSub,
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

        {draft.role === 'effect' && (
          <label className="layer-tag-editor-label">
            <span>特殊保护类型（可自由输入）</span>
            <input
              type="text"
              list={`layer-effect-subparts-${layer.id}`}
              className="layer-bind-select"
              aria-label="特殊保护类型"
              value={draft.subPart}
              placeholder="如：眼泪/泪光、背后投影…"
              onChange={(e) => {
                const nextSub = e.target.value;
                setDraft({
                  ...draft,
                  category: 'other',
                  subPart: nextSub,
                  label: nextSub,
                  selectedPurposeId: '',
                  bindPartId: undefined,
                });
              }}
            />
            <datalist id={`layer-effect-subparts-${layer.id}`}>
              {EFFECT_SUBPARTS.map((sp) => (
                <option key={sp} value={sp} />
              ))}
            </datalist>
          </label>
        )}

        {draft.role === 'paint' && (
          <label className="layer-tag-editor-label">
            <span>所属大类</span>
            <select
              className="layer-bind-select"
              aria-label="所属大类"
              value={draft.category}
              onChange={(e) => {
                const nextCat = e.target.value as PartCategory;
                const firstSub = CATEGORY_METADATA[nextCat].subParts[0];
                setDraft({
                  ...draft,
                  category: nextCat,
                  subPart: firstSub,
                  label: draft.slotIndex ? `${firstSub}-${draft.slotIndex}` : firstSub,
                  selectedPurposeId: '',
                  bindPartId: undefined,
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

      {draft.role === 'paint' && (
        <div className="layer-tag-editor-grid">
          <label className="layer-tag-editor-label">
            <span>细分部位（含色卡动态命名）</span>
            <input
              type="text"
              list={`layer-paint-subparts-${layer.id}-${draft.category}`}
              className="layer-bind-select"
              aria-label="细分部位"
              value={draft.subPart}
              placeholder="如：前发 / 眼尾 / 上 / 从上到下…"
              onChange={(e) => {
                const nextSub = e.target.value;
                setDraft({
                  ...draft,
                  subPart: nextSub,
                  label: draft.slotIndex ? `${nextSub}-${draft.slotIndex}` : nextSub,
                  selectedPurposeId: '',
                  bindPartId: undefined,
                });
              }}
            />
            <datalist id={`layer-paint-subparts-${layer.id}-${draft.category}`}>
              {dynamicSubSuggestions.map((sp) => (
                <option key={sp} value={sp} />
              ))}
            </datalist>
          </label>

          <label className="layer-tag-editor-label">
            <span>序号槽位（多件配饰/服饰）</span>
            <select
              className="layer-bind-select"
              aria-label="序号槽位"
              value={draft.slotIndex}
              onChange={(e) => {
                const nextSlot = e.target.value;
                setDraft({
                  ...draft,
                  slotIndex: nextSlot,
                  label: nextSlot ? `${draft.subPart}-${nextSlot}` : draft.subPart,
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
        <span>显示用途标签</span>
        <input
          type="text"
          className="part-note-input"
          aria-label="显示用途标签"
          value={draft.label}
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
        />
      </label>

      <div className="layer-tag-editor-actions">
        {existingTag && onClear ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClear}>
            清除标签
          </button>
        ) : (
          <span className="pane-meta">可撤回 (⌘Z)</span>
        )}
        <div style={{ display: 'flex', gap: 5 }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
            <X size={12} />
            <span>取消</span>
          </button>
          <button
            id="btn-save-layer-tag"
            type="button"
            className="btn btn-sm btn-accent"
            onClick={handleSave}
          >
            <Check size={12} />
            <span>保存用途</span>
          </button>
        </div>
      </div>
    </div>
  );
}
