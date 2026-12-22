import { Check, X } from 'lucide-react';
import { useState } from 'react';
import {
  CATEGORY_METADATA,
  PART_CATEGORIES,
  type LayerSemanticRole,
  type LayerSemanticTag,
  type PartCategory,
  type PsdLayerNode,
} from '../../core/types.ts';

interface LayerPurposeEditorProps {
  readonly layer: PsdLayerNode;
  readonly existingTag: LayerSemanticTag | undefined;
  readonly onSave: (nextTag: LayerSemanticTag) => void;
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
  };
}

/**
 * Reusable inline/popover editor for manually fixing a PSD layer's semantic purpose
 * (used in LayerGradientPanel, PalettePanel, and ColorCardPanel Fullscreen view).
 */
export function LayerPurposeEditor({
  layer,
  existingTag,
  onSave,
  onClear,
  onCancel,
  className = '',
}: LayerPurposeEditorProps) {
  const [draft, setDraft] = useState<EditorDraft>(() => createInitialDraft(existingTag));

  const handleSave = () => {
    const parsedSlot = draft.slotIndex ? Number.parseInt(draft.slotIndex, 10) : undefined;
    const validSlot =
      parsedSlot !== undefined && Number.isFinite(parsedSlot) && parsedSlot >= 1
        ? parsedSlot
        : undefined;
    const cleanLabel =
      draft.label.trim() || (validSlot ? `${draft.subPart}-${validSlot}` : draft.subPart);

    onSave({
      category: draft.category,
      subPart: draft.subPart,
      slotIndex: draft.role === 'paint' ? validSlot : undefined,
      label: cleanLabel,
      role: draft.role,
      source: 'manual',
      confidence: 1,
    });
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
                });
              } else if (nextRole === 'effect') {
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: 'other',
                  subPart: '眼泪/泪光',
                  slotIndex: '',
                  label: '眼泪/泪光',
                });
              } else if (nextRole === 'background') {
                setDraft({
                  ...draft,
                  role: nextRole,
                  category: 'accessory',
                  subPart: '背景/特效',
                  slotIndex: '',
                  label: '背景底色',
                });
              } else {
                const nextCat = draft.category === 'other' ? 'hair' : draft.category;
                const nextSub = CATEGORY_METADATA[nextCat].subParts.includes(draft.subPart)
                  ? draft.subPart
                  : CATEGORY_METADATA[nextCat].subParts[0];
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
            <span>特殊保护类型</span>
            <select
              className="layer-bind-select"
              aria-label="特殊保护类型"
              value={draft.subPart}
              onChange={(e) => {
                const nextSub = e.target.value;
                setDraft({
                  ...draft,
                  category: 'other',
                  subPart: nextSub,
                  label: nextSub,
                });
              }}
            >
              {!EFFECT_SUBPARTS.includes(draft.subPart as (typeof EFFECT_SUBPARTS)[number]) && (
                <option value={draft.subPart}>{draft.subPart}</option>
              )}
              {EFFECT_SUBPARTS.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}
                </option>
              ))}
            </select>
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
            <span>细分部位</span>
            <select
              className="layer-bind-select"
              aria-label="细分部位"
              value={draft.subPart}
              onChange={(e) => {
                const nextSub = e.target.value;
                setDraft({
                  ...draft,
                  subPart: nextSub,
                  label: draft.slotIndex ? `${nextSub}-${draft.slotIndex}` : nextSub,
                });
              }}
            >
              {!CATEGORY_METADATA[draft.category].subParts.includes(draft.subPart) && (
                <option value={draft.subPart}>{draft.subPart}</option>
              )}
              {CATEGORY_METADATA[draft.category].subParts.map((sp) => (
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
