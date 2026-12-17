import {
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Pipette,
  PlusCircle,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { getContrastInk } from '../../core/color/oklab.ts';
import { samplePixelPatch } from '../../core/color/sampler.ts';
import type {
  ColorCardImage,
  ColorPart,
  IgnoredRegion,
  MissingColorCluster,
  NormalizedPoint,
} from '../../core/types.ts';

export type EyedropperIntent =
  | { readonly mode: 'idle' }
  | { readonly mode: 'add-to-part'; readonly partId: string; readonly label: string }
  | { readonly mode: 'create-part' }
  | { readonly mode: 'pick-gradient-stop'; readonly stopId: string };

interface ColorCardPanelProps {
  readonly card: ColorCardImage | null;
  readonly parts: readonly ColorPart[];
  readonly missingColors: readonly MissingColorCluster[];
  readonly ignoredRegions: readonly IgnoredRegion[];
  readonly selectedPartId: string | null;
  readonly highlightedMissingId: string | null;
  readonly eyedropperIntent: EyedropperIntent;
  readonly onSetEyedropperIntent: (intent: EyedropperIntent) => void;
  readonly onSelectPart: (partId: string) => void;
  readonly onSampleComplete: (
    point: NormalizedPoint,
    hex: string,
    rgb: { r: number; g: number; b: number },
    lightness: number,
  ) => void;
  readonly onImportCardFile: (file: File) => void;
}

interface LoupeState {
  readonly localX: number;
  readonly localY: number;
  readonly nx: number;
  readonly ny: number;
  readonly hex: string;
}

export function ColorCardPanel({
  card,
  parts,
  missingColors,
  ignoredRegions,
  selectedPartId,
  highlightedMissingId,
  eyedropperIntent,
  onSetEyedropperIntent,
  onSelectPart,
  onSampleComplete,
  onImportCardFile,
}: ColorCardPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [showWaste, setShowWaste] = useState(true);
  const [loupe, setLoupe] = useState<LoupeState | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isPicking = eyedropperIntent.mode !== 'idle';

  // Draw crisp zoomed pixels inside the magnified eyedropper loupe
  useEffect(() => {
    if (!loupe || !card || !loupeCanvasRef.current) return;
    const canvas = loupeCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height, data } = card.imageData;
    const cx = Math.min(width - 1, Math.max(0, Math.round(loupe.nx * (width - 1))));
    const cy = Math.min(height - 1, Math.max(0, Math.round(loupe.ny * (height - 1))));

    const grid = 11; // 11x11 source pixel patch magnified cleanly
    const half = Math.floor(grid / 2);
    const out = ctx.createImageData(grid, grid);

    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) {
        const sx = Math.min(width - 1, Math.max(0, cx + dx));
        const sy = Math.min(height - 1, Math.max(0, cy + dy));
        const sIdx = (sy * width + sx) * 4;
        const dIdx = ((dy + half) * grid + (dx + half)) * 4;
        out.data[dIdx] = data[sIdx];
        out.data[dIdx + 1] = data[sIdx + 1];
        out.data[dIdx + 2] = data[sIdx + 2];
        out.data[dIdx + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
  }, [loupe, card]);

  const computePointFromEvent = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!frameRef.current || !card) return null;
    const rect = frameRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const localX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const localY = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    const nx = localX / rect.width;
    const ny = localY / rect.height;
    const sample = samplePixelPatch(card.imageData, { x: nx, y: ny }, 1);
    return { localX, localY, nx, ny, sample };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const info = computePointFromEvent(e);
    if (!info) return;
    setLoupe({
      localX: info.localX,
      localY: info.localY,
      nx: info.nx,
      ny: info.ny,
      hex: info.sample.hex,
    });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    if (e.buttons === 0 && e.pointerType === 'mouse' && !loupe) return;
    const info = computePointFromEvent(e);
    if (!info) return;
    setLoupe({
      localX: info.localX,
      localY: info.localY,
      nx: info.nx,
      ny: info.ny,
      hex: info.sample.hex,
    });
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    const info = computePointFromEvent(e);
    setLoupe(null);
    if (!info) return;
    onSampleComplete(
      { x: info.nx, y: info.ny },
      info.sample.hex,
      info.sample.rgb,
      info.sample.lightness,
    );
  };

  return (
    <>
      <div className="pane-section-header">
        <div className="pane-title">
          <span>色卡参考图</span>
          {card && (
            <span className="pane-meta">
              {card.width}×{card.height}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            id="btn-card-eyedropper"
            type="button"
            className={`btn btn-sm btn-ghost ${eyedropperIntent.mode === 'create-part' ? 'btn-active' : ''}`}
            disabled={!card}
            onClick={() =>
              onSetEyedropperIntent(
                eyedropperIntent.mode === 'create-part'
                  ? { mode: 'idle' }
                  : { mode: 'create-part' },
              )
            }
            title="吸管点选色卡新建自定义部位（支持 Apple Pencil / 手指拖动放大镜）"
          >
            <Pipette size={13} />
            <span>吸色</span>
          </button>
          <button
            type="button"
            className="btn btn-icon-sm btn-ghost"
            disabled={!card}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '收起色卡高度' : '放大色卡高度'}
          >
            {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      <div
        className={`color-card-stage ${expanded ? 'expanded' : ''}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files?.[0];
          if (file && file.type.startsWith('image/')) {
            onImportCardFile(file);
          }
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportCardFile(f);
            e.target.value = '';
          }}
        />

        {!card ? (
          <button
            type="button"
            className="color-card-empty"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={22} />
            <strong style={{ color: 'var(--ink-primary)', fontSize: 13 }}>
              点击或拖入 PNG 色卡图
            </strong>
            <span style={{ fontSize: 11.5 }}>
              支持简笔画小人色卡，自动屏蔽备注字样与边框废色
            </span>
          </button>
        ) : (
          <>
            {isPicking && (
              <div className="card-mode-banner">
                <span>
                  {eyedropperIntent.mode === 'pick-gradient-stop'
                    ? '吸色模式：按住拖动取色，松手设为当前渐变节点颜色'
                    : eyedropperIntent.mode === 'add-to-part'
                      ? `补采模式：点选色卡添加颜色到「${eyedropperIntent.label}」`
                      : '新建部位模式：按住色卡取色，松手新增部位'}
                </span>
                <button
                  type="button"
                  className="btn btn-icon-sm btn-ghost"
                  onClick={() => onSetEyedropperIntent({ mode: 'idle' })}
                  title="退出吸色"
                >
                  <X size={13} />
                </button>
              </div>
            )}

            <div
              ref={frameRef}
              className="card-image-frame"
              style={{ cursor: isPicking ? 'crosshair' : 'default' }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={() => setLoupe(null)}
            >
              <img src={card.objectUrl} alt="色卡参考例图" draggable={false} />

              {/* Ignored Waste / Text / Banner Overlays */}
              {showWaste &&
                ignoredRegions.map((ig) => (
                  <div
                    key={ig.id}
                    className="card-waste-box"
                    style={{
                      left: `${ig.region.x * 100}%`,
                      top: `${ig.region.y * 100}%`,
                      width: `${ig.region.width * 100}%`,
                      height: `${ig.region.height * 100}%`,
                    }}
                    title={`已屏蔽废色区域：${ig.reason}`}
                  >
                    <span className="card-waste-tag">已屏蔽 · {ig.kind === 'text' ? '字样' : ig.kind === 'border' ? '边框' : '废色'}</span>
                  </div>
                ))}

              {/* Numbered Recognized Part Pins */}
              {showPins &&
                !isPicking &&
                parts.map((part, idx) => {
                  const mainHex = part.colors[Math.floor(part.colors.length / 2)]?.hex ?? '#888888';
                  const isSel = part.id === selectedPartId;
                  return (
                    <button
                      key={part.id}
                      type="button"
                      className={`card-pin ${isSel ? 'selected' : ''}`}
                      style={{
                        left: `${part.anchor.x * 100}%`,
                        top: `${part.anchor.y * 100}%`,
                        backgroundColor: mainHex,
                        color: getContrastInk(mainHex),
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectPart(part.id);
                      }}
                      title={`${idx + 1}. ${part.label} (${mainHex})`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}

              {/* Highlighted Missing Color Marker */}
              {showPins &&
                !isPicking &&
                missingColors.map((mc) => {
                  const isHi = mc.id === highlightedMissingId;
                  return (
                    <div
                      key={mc.id}
                      className={`card-pin card-pin-missing ${isHi ? 'selected' : ''}`}
                      style={{
                        left: `${mc.anchor.x * 100}%`,
                        top: `${mc.anchor.y * 100}%`,
                        backgroundColor: mc.hex,
                        color: getContrastInk(mc.hex),
                      }}
                      title={`疑似遗漏色：${mc.suggestedLabel} (${mc.hex})`}
                    >
                      !
                    </div>
                  );
                })}

              {/* Magnified Pixel Eyedropper Loupe */}
              {loupe && (
                <div
                  className="eyedropper-loupe"
                  style={{ left: loupe.localX, top: loupe.localY }}
                >
                  <div className="loupe-ring" style={{ borderColor: loupe.hex }}>
                    <canvas ref={loupeCanvasRef} width={11} height={11} />
                    <div className="loupe-crosshair" />
                  </div>
                  <div className="loupe-hex">{loupe.hex}</div>
                </div>
              )}
            </div>

            <div className="card-floating-tools">
              <button
                type="button"
                className={`btn btn-sm btn-ghost ${showPins ? 'btn-active' : ''}`}
                onClick={() => setShowPins((v) => !v)}
                title="显示/隐藏色卡部位标记点"
              >
                {showPins ? <Eye size={12} /> : <EyeOff size={12} />}
                <span>标点</span>
              </button>
              <button
                type="button"
                className={`btn btn-sm btn-ghost ${showWaste ? 'btn-active' : ''}`}
                onClick={() => setShowWaste((v) => !v)}
                title="显示/隐藏被自动屏蔽的废色/文字区域"
              >
                <span>废色层 ({ignoredRegions.length})</span>
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() =>
                  onSetEyedropperIntent({ mode: 'create-part' })
                }
                title="手动补采新增部位"
              >
                <PlusCircle size={12} />
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
