import {
  Columns2,
  Eye,
  FolderInput,
  GripVertical,
  Maximize,
  MousePointerClick,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { hitTestPsdLayer } from '../../core/fileHelpers.ts';
import type { GradientMapConfig, PsdDocumentModel } from '../../core/types.ts';
import { PsdPreviewRenderer } from '../../renderer/webglRenderer.ts';

type MatBackdrop = 'checker' | 'dark' | 'mid' | 'light';

interface PsdCanvasPanelProps {
  readonly doc: PsdDocumentModel | null;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly selectedLayerId: string | null;
  readonly isParsingPsd: boolean;
  readonly onSelectLayer: (layerId: string) => void;
  readonly onImportPsdFile: (file: File) => void;
  readonly onLoadDemo: () => void;
}

export function PsdCanvasPanel({
  doc,
  gradientMaps,
  visibilityOverrides,
  selectedLayerId,
  isParsingPsd,
  onSelectLayer,
  onImportPsdFile,
  onLoadDemo,
}: PsdCanvasPanelProps) {
  const stageSectionRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const mainRendererRef = useRef<PsdPreviewRenderer | null>(null);
  const origRendererRef = useRef<PsdPreviewRenderer | null>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [toolbarOffset, setToolbarOffset] = useState({ x: 0, y: 0 });
  const [draggingToolbar, setDraggingToolbar] = useState(false);
  const [mat, setMat] = useState<MatBackdrop>('checker');
  const [pickLayerMode, setPickLayerMode] = useState(true);
  const [splitCompare, setSplitCompare] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [peekingOriginal, setPeekingOriginal] = useState(false);
  const [rendererMode, setRendererMode] = useState<'WebGL2' | 'Canvas2D'>('WebGL2');

  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, originX: 0, originY: 0 });

  // Fit zoom helper when a new PSD loads
  const fitToViewport = (targetDoc: PsdDocumentModel | null) => {
    if (!targetDoc || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const availW = Math.max(200, rect.width - 48);
    const availH = Math.max(200, rect.height - 96);
    const scale = Math.min(availW / targetDoc.previewWidth, availH / targetDoc.previewHeight, 1.4);
    setZoom(Number(Math.max(0.2, scale).toFixed(2)));
    setPan({ x: 0, y: 0 });
  };

  const hasDoc = doc !== null;

  // Initialize main WebGL2 renderer
  useEffect(() => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return;
    const renderer = new PsdPreviewRenderer(canvas);
    mainRendererRef.current = renderer;
    setRendererMode(renderer.isWebGL2Active() ? 'WebGL2' : 'Canvas2D');
    return () => {
      renderer.dispose();
      mainRendererRef.current = null;
    };
  }, [hasDoc]);

  // Load document textures into main renderer
  useEffect(() => {
    mainRendererRef.current?.loadDocument(doc);
    if (doc) {
      fitToViewport(doc);
    }
  }, [doc]);

  // Render live recolored composition whenever gradientMaps, visibility, or peek state changes
  useEffect(() => {
    if (!doc || !mainRendererRef.current) return;
    mainRendererRef.current.render({
      gradientMaps,
      visibilityOverrides,
      bypassGradientMaps: peekingOriginal,
    });
  }, [doc, gradientMaps, visibilityOverrides, peekingOriginal]);

  // Lazily mount & render the unmodified original PSD canvas only when Split Compare is active
  useEffect(() => {
    if (!splitCompare || !doc) {
      origRendererRef.current?.dispose();
      origRendererRef.current = null;
      return;
    }
    const canvas = origCanvasRef.current;
    if (!canvas) return;
    const renderer = new PsdPreviewRenderer(canvas);
    origRendererRef.current = renderer;
    renderer.loadDocument(doc);
    renderer.render({
      gradientMaps: {},
      visibilityOverrides,
      bypassGradientMaps: true,
    });
    return () => {
      renderer.dispose();
      origRendererRef.current = null;
    };
  }, [splitCompare, doc, visibilityOverrides]);

  const selectedLayer = doc?.layers.find((l) => l.id === selectedLayerId) ?? null;

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!doc) return;
    if ((e.target as HTMLElement).closest('.compare-handle')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      dragStateRef.current.moved = true;
    }
    setPan({
      x: dragStateRef.current.originX + dx,
      y: dragStateRef.current.originY + dy,
    });
  };

  const handleViewportPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const wasTap = dragStateRef.current.active && !dragStateRef.current.moved;
    dragStateRef.current.active = false;
    if (!wasTap || !pickLayerMode || !doc || !mainCanvasRef.current) return;

    const rect = mainCanvasRef.current.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const hit = hitTestPsdLayer(doc, visibilityOverrides, nx, ny);
      if (hit) {
        onSelectLayer(hit.id);
      }
    }
  };

  const handleSplitDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const holder = mainCanvasRef.current?.getBoundingClientRect();
    if (!holder) return;

    const updateSplit = (clientX: number) => {
      const pct = ((clientX - holder.left) / holder.width) * 100;
      setSplitPct(Math.max(4, Math.min(96, pct)));
    };

    updateSplit(e.clientX);

    const onMove = (ev: PointerEvent) => updateSplit(ev.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleToolbarDragStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    const sectionEl = stageSectionRef.current;
    const barEl = toolbarRef.current;
    if (!sectionEl || !barEl) return;

    const stageRect = sectionEl.getBoundingClientRect();
    const barRect = barEl.getBoundingClientRect();
    const halfSlackX = Math.max(0, (stageRect.width - barRect.width) / 2 - 8);
    const minX = -halfSlackX;
    const maxX = halfSlackX;
    const minY = -4;
    const maxY = Math.max(0, stageRect.height - barRect.height - 46);

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const originX = toolbarOffset.x;
    const originY = toolbarOffset.y;
    const pointerId = e.pointerId;
    setDraggingToolbar(true);

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const nextX = Math.max(minX, Math.min(maxX, originX + (ev.clientX - startClientX)));
      const nextY = Math.max(minY, Math.min(maxY, originY + (ev.clientY - startClientY)));
      setToolbarOffset({ x: Math.round(nextX), y: Math.round(nextY) });
    };

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      setDraggingToolbar(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  return (
    <section ref={stageSectionRef} className="pane pane-center" aria-label="PSD 实时填色预览画布">
      <input
        ref={psdInputRef}
        type="file"
        accept=".psd,.psb,image/vnd.adobe.photoshop"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportPsdFile(f);
          e.target.value = '';
        }}
      />

      {doc && (
        <div
          ref={toolbarRef}
          className={`psd-stage-toolbar ${draggingToolbar ? 'dragging' : ''}`}
          style={{
            transform: `translate3d(calc(-50% + ${toolbarOffset.x}px), ${toolbarOffset.y}px, 0)`,
          }}
        >
          <div
            id="psd-toolbar-drag-handle"
            className={`toolbar-drag-handle ${draggingToolbar ? 'dragging' : ''}`}
            onPointerDown={handleToolbarDragStart}
            onDoubleClick={() => setToolbarOffset({ x: 0, y: 0 })}
            title="按住拖动悬浮栏位置 · 双击回到顶部居中"
            role="button"
            aria-label="拖动悬浮工具栏"
          >
            <GripVertical size={13} />
          </div>
          <span className="toolbar-divider" />
          <button
            type="button"
            className="btn btn-icon-sm btn-ghost"
            onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
            title="缩小画布"
          >
            <ZoomOut size={14} />
          </button>
          <span className="pane-meta" style={{ minWidth: 42, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-icon-sm btn-ghost"
            onClick={() => setZoom((z) => Math.min(3.5, Number((z + 0.15).toFixed(2))))}
            title="放大画布"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="btn btn-icon-sm btn-ghost"
            onClick={() => fitToViewport(doc)}
            title="自适应居中"
          >
            <Maximize size={13} />
          </button>

          <span className="toolbar-divider" />

          <button
            id="btn-pick-layer-mode"
            type="button"
            className={`btn btn-sm btn-ghost ${pickLayerMode ? 'btn-active' : ''}`}
            onClick={() => setPickLayerMode((v) => !v)}
            title="轻点画布部位直接选中对应 PSD 图层"
          >
            <MousePointerClick size={13} />
            <span className="hide-compact">点选图层</span>
          </button>

          <button
            id="btn-split-compare"
            type="button"
            className={`btn btn-sm btn-ghost ${splitCompare ? 'btn-active' : ''}`}
            onClick={() => setSplitCompare((v) => !v)}
            title="开启原图 / 渐变映射后左右分屏滑杆对比"
          >
            <Columns2 size={13} />
            <span>分屏对比</span>
          </button>

          <button
            type="button"
            className={`btn btn-sm btn-ghost ${peekingOriginal ? 'btn-active' : ''}`}
            onPointerDown={() => setPeekingOriginal(true)}
            onPointerUp={() => setPeekingOriginal(false)}
            onPointerLeave={() => setPeekingOriginal(false)}
            title="按住临时查看原始未变色 PSD"
          >
            <Eye size={13} />
            <span className="hide-compact">按住看原图</span>
          </button>

          <span className="toolbar-divider hide-compact" />

          <div className="hide-compact" style={{ display: 'flex', gap: 3 }}>
            {(
              [
                ['checker', '棋盘', '#34343c'],
                ['dark', '深灰', '#121214'],
                ['mid', '中灰', '#48484c'],
                ['light', '浅灰', '#dcdce0'],
              ] as const
            ).map(([id, label, swatch]) => (
              <button
                key={id}
                type="button"
                className={`btn btn-icon-sm ${mat === id ? 'btn-active' : 'btn-ghost'}`}
                onClick={() => setMat(id)}
                title={`画布背景底色：${label}`}
              >
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: 3,
                    background: swatch,
                    border: '1px solid rgba(255,255,255,0.28)',
                  }}
                />
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        ref={viewportRef}
        className={`psd-viewport mat-${mat} ${pickLayerMode && doc ? 'pick-layer' : ''}`}
        onWheel={(e) => {
          if (!doc) return;
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.1 : -0.1;
          setZoom((z) => Math.max(0.2, Math.min(3.5, Number((z + delta).toFixed(2)))));
        }}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files?.[0];
          if (file && /\.(psd|psb)$/i.test(file.name)) {
            onImportPsdFile(file);
          }
        }}
      >
        {!doc ? (
          <div className="psd-empty-stage">
            <h2>导入分层 PSD 与色卡，开始一键渐变映射换色</h2>
            <p>
              所有 PSD 解析、WebGL2 实时渐变映射与原分辨率导出均在您的设备本地完成，不上传原图至第三方服务器，完美适配 iPad Safari 与 Apple Pencil。
            </p>
            <div className="empty-actions">
              <button
                type="button"
                className="btn btn-primary-ivory"
                disabled={isParsingPsd}
                onClick={() => psdInputRef.current?.click()}
              >
                <FolderInput size={14} />
                <span>导入分层 PSD</span>
              </button>
              <button
                id="btn-empty-load-demo"
                type="button"
                className="btn btn-accent"
                disabled={isParsingPsd}
                onClick={onLoadDemo}
              >
                <Wand2 size={14} />
                <span>载入内置示例（PSD + 色卡）</span>
              </button>
            </div>
          </div>
        ) : (
          <div
            className="psd-canvas-holder"
            style={{
              width: doc.previewWidth,
              height: doc.previewHeight,
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            }}
          >
            <canvas
              ref={mainCanvasRef}
              width={doc.previewWidth}
              height={doc.previewHeight}
              style={{ width: doc.previewWidth, height: doc.previewHeight }}
            />

            {splitCompare && (
              <>
                <div
                  className="psd-canvas-compare-overlay"
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                >
                  <canvas
                    ref={origCanvasRef}
                    width={doc.previewWidth}
                    height={doc.previewHeight}
                    style={{ width: doc.previewWidth, height: doc.previewHeight }}
                  />
                </div>
                <div
                  className="compare-handle"
                  style={{ left: `${splitPct}%` }}
                  onPointerDown={handleSplitDrag}
                >
                  <div className="compare-knob">↔</div>
                </div>
                <span className="compare-label-left">原图 PSD</span>
                <span className="compare-label-right">渐变映射后</span>
              </>
            )}
          </div>
        )}
      </div>

      <footer className="psd-stage-footer">
        <span>
          {doc
            ? `${doc.fileName} · ${doc.width}×${doc.height}px (${Math.round(doc.previewScale * 100)}% 实时预览)`
            : '等待导入 PSD 源文件'}
        </span>
        <span>
          {selectedLayer
            ? `当前图层：${selectedLayer.path} · ${rendererMode}`
            : `${rendererMode} GPU 引擎就绪`}
        </span>
      </footer>
    </section>
  );
}
