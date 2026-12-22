import {
  Columns2,
  Eraser,
  Eye,
  FolderInput,
  Maximize,
  MousePointerClick,
  PaintBucket,
  Paintbrush,
  Pipette,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { rgbToHex } from '../../core/color/oklab.ts';
import { applyFloodFillToRgba } from '../../core/paint/floodFill.ts';
import { drawStrokeOpOnContext, replayLayerPaintOps } from '../../core/paint/paintEngine.ts';
import {
  createPaintOpId,
  type CanvasToolId,
  type FillPaintOp,
  type PaintOperation,
  type PaintStrokePoint,
  type PaintToolSettings,
  type StrokePaintOp,
} from '../../core/paint/paintTypes.ts';
import {
  hitTestEffectiveLayers,
  type ResolvedLayerStack,
} from '../../core/psd/layerStack.ts';
import type { GradientMapConfig, PsdDocumentModel } from '../../core/types.ts';
import {
  PsdPreviewRenderer,
  type LayerPixelOverride,
} from '../../renderer/webglRenderer.ts';

type MatBackdrop = 'checker' | 'dark' | 'mid' | 'light';

interface PsdCanvasPanelProps {
  readonly doc: PsdDocumentModel | null;
  readonly layerStack: ResolvedLayerStack;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly layerPaintOps: Record<string, readonly PaintOperation[]>;
  readonly selectedLayerId: string | null;
  readonly paintSettings: PaintToolSettings;
  readonly isParsingPsd: boolean;
  readonly onChangePaintSettings: (patch: Partial<PaintToolSettings>) => void;
  readonly onCommitPaintOp: (layerId: string, op: PaintOperation, label: string) => void;
  readonly onPickCanvasColor: (hex: string) => void;
  readonly onNotify: (text: string) => void;
  readonly onSelectLayer: (layerId: string) => void;
  readonly onImportPsdFile: (file: File) => void;
  readonly onLoadDemo: () => void;
}

interface CachedLayerPixels {
  readonly opsRef: readonly PaintOperation[];
  readonly override: LayerPixelOverride;
}

function buildBasePreviewPixels(
  doc: PsdDocumentModel,
  layerId: string,
  cachedOverrides: ReadonlyMap<string, LayerPixelOverride>,
): Uint8ClampedArray {
  const existing = cachedOverrides.get(layerId);
  if (existing && existing.width === doc.previewWidth && existing.height === doc.previewHeight && existing.left === 0 && existing.top === 0) {
    return new Uint8ClampedArray(existing.pixels);
  }
  const out = new Uint8ClampedArray(doc.previewWidth * doc.previewHeight * 4);
  const base = doc.layers.find((l) => l.id === layerId);
  if (!base || !base.previewPixels || base.previewWidth <= 0 || base.previewHeight <= 0) {
    return out;
  }
  const bw = base.previewWidth;
  const bh = base.previewHeight;
  const bl = base.previewLeft;
  const bt = base.previewTop;
  const startX = Math.max(0, bl);
  const startY = Math.max(0, bt);
  const endX = Math.min(doc.previewWidth, bl + bw);
  const endY = Math.min(doc.previewHeight, bt + bh);
  for (let y = startY; y < endY; y++) {
    const sy = y - bt;
    const srcOff = (sy * bw + (startX - bl)) * 4;
    const dstOff = (y * doc.previewWidth + startX) * 4;
    out.set(base.previewPixels.subarray(srcOff, srcOff + (endX - startX) * 4), dstOff);
  }
  return out;
}

export function PsdCanvasPanel({
  doc,
  layerStack,
  gradientMaps,
  visibilityOverrides,
  layerPaintOps,
  selectedLayerId,
  paintSettings,
  isParsingPsd,
  onChangePaintSettings,
  onCommitPaintOp,
  onPickCanvasColor,
  onNotify,
  onSelectLayer,
  onImportPsdFile,
  onLoadDemo,
}: PsdCanvasPanelProps) {
  const stageSectionRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const mainRendererRef = useRef<PsdPreviewRenderer | null>(null);
  const origRendererRef = useRef<PsdPreviewRenderer | null>(null);
  const psdInputRef = useRef<HTMLInputElement>(null);

  // Per-layer memoized painted preview pixel buffers (re-replays ONLY when a layer's ops array changes!)
  const pixelCacheRef = useRef<Map<string, CachedLayerPixels>>(new Map());
  const activeOverridesMapRef = useRef<Map<string, LayerPixelOverride>>(new Map());

  // Reusable scratch canvases for buttery-smooth 60fps live brush/eraser drawing
  const strokeBaseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokeLiveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokeScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [mat, setMat] = useState<MatBackdrop>('checker');
  const [splitCompare, setSplitCompare] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [peekingOriginal, setPeekingOriginal] = useState(false);
  const [rendererMode, setRendererMode] = useState<'WebGL2' | 'Canvas2D'>('WebGL2');
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);

  // Multi-touch pinch + drag pan state
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    midX: number;
    midY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const panDragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, originX: 0, originY: 0 });

  // Active live brush/eraser stroke state
  const activeStrokeRef = useRef<{
    readonly pointerId: number;
    readonly layerId: string;
    readonly tool: 'brush' | 'eraser';
    readonly brushPreset: PaintToolSettings['brushPreset'];
    readonly color: string;
    readonly sizeRatio: number;
    readonly opacity: number;
    readonly simulatePressure: boolean;
    readonly points: PaintStrokePoint[];
    rafId: number | null;
    dirty: boolean;
  } | null>(null);

  const fitToViewport = useCallback((targetDoc: PsdDocumentModel | null) => {
    if (!targetDoc || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const availW = Math.max(200, rect.width - 40);
    const availH = Math.max(200, rect.height - 40);
    const scale = Math.min(availW / targetDoc.previewWidth, availH / targetDoc.previewHeight, 1.4);
    setZoom(Number(Math.max(0.2, scale).toFixed(2)));
    setPan({ x: 0, y: 0 });
  }, []);

  const hasDoc = doc !== null;

  // Spacebar temporary pan on desktop while using brush/eraser/bucket
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        setSpacePanning(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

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

  // Load document base textures into main renderer & reset paint pixel cache
  useEffect(() => {
    pixelCacheRef.current.clear();
    activeOverridesMapRef.current.clear();
    mainRendererRef.current?.loadDocument(doc);
    if (doc) {
      fitToViewport(doc);
    }
  }, [doc, fitToViewport]);

  // Sync committed layerPaintOps (including Undo/Redo!) into preview pixel cache + WebGL2 + render
  useEffect(() => {
    if (!doc || !mainRendererRef.current) return;

    const renderer = mainRendererRef.current;
    const cache = pixelCacheRef.current;
    const nextOverrides = new Map<string, LayerPixelOverride>();
    const docLayerById = new Map(doc.layers.map((l) => [l.id, l]));

    // Prune layers that no longer have paint ops (e.g. after Undo or Clear Paint)
    for (const id of [...cache.keys()]) {
      const ops = layerPaintOps[id];
      if (!ops || ops.length === 0) {
        cache.delete(id);
      }
    }

    let cachedRefForReplay: Uint8ClampedArray | null = null;
    const getRefForReplay = () => {
      if (!cachedRefForReplay) {
        cachedRefForReplay = renderer.readCompositePixels();
      }
      return cachedRefForReplay;
    };

    for (const [layerId, ops] of Object.entries(layerPaintOps)) {
      if (!ops || ops.length === 0) continue;
      const existing = cache.get(layerId);
      if (existing && existing.opsRef === ops) {
        nextOverrides.set(layerId, existing.override);
        continue;
      }
      const base = docLayerById.get(layerId);
      const pixels = replayLayerPaintOps({
        basePixels: base?.previewPixels,
        baseWidth: base?.previewWidth,
        baseHeight: base?.previewHeight,
        baseLeft: base?.previewLeft,
        baseTop: base?.previewTop,
        canvasWidth: doc.previewWidth,
        canvasHeight: doc.previewHeight,
        ops,
        expandScale: 1,
        getReferenceCompositeRgba: getRefForReplay,
      });
      const override: LayerPixelOverride = {
        pixels,
        width: doc.previewWidth,
        height: doc.previewHeight,
        left: 0,
        top: 0,
      };
      cache.set(layerId, { opsRef: ops, override });
      nextOverrides.set(layerId, override);
    }

    activeOverridesMapRef.current = nextOverrides;
    renderer.syncLayerPixelOverrides(nextOverrides);
    renderer.render({
      gradientMaps,
      visibilityOverrides,
      renderLayers: layerStack.renderLayers,
      bypassGradientMaps: peekingOriginal,
    });
  }, [doc, layerStack, gradientMaps, visibilityOverrides, layerPaintOps, peekingOriginal]);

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

  const selectedLayer = layerStack.uiLayers.find((l) => l.id === selectedLayerId) ?? null;

  const clientToNormalizedDoc = (clientX: number, clientY: number): { nx: number; ny: number } | null => {
    const canvas = mainCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      nx: (clientX - rect.left) / rect.width,
      ny: (clientY - rect.top) / rect.height,
    };
  };

  const ensureScratchCanvases = (w: number, h: number) => {
    const ensure = (ref: { current: HTMLCanvasElement | null }) => {
      if (!ref.current) ref.current = document.createElement('canvas');
      if (ref.current.width !== w) ref.current.width = w;
      if (ref.current.height !== h) ref.current.height = h;
      return ref.current;
    };
    return {
      base: ensure(strokeBaseCanvasRef),
      live: ensure(strokeLiveCanvasRef),
      scratch: ensure(strokeScratchCanvasRef),
    };
  };

  const flushActiveStrokePreview = () => {
    const st = activeStrokeRef.current;
    if (!st || !doc || !mainRendererRef.current) return;
    st.rafId = null;
    if (!st.dirty) return;
    st.dirty = false;

    const w = doc.previewWidth;
    const h = doc.previewHeight;
    const { base, live, scratch } = ensureScratchCanvases(w, h);
    const liveCtx = live.getContext('2d', { willReadFrequently: true });
    const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });
    if (!liveCtx || !scratchCtx) return;

    liveCtx.clearRect(0, 0, w, h);
    liveCtx.drawImage(base, 0, 0);

    const previewOp: StrokePaintOp = {
      kind: 'stroke',
      id: 'live',
      tool: st.tool,
      brushPreset: st.brushPreset,
      color: st.color,
      sizeRatio: st.sizeRatio,
      opacity: st.opacity,
      simulatePressure: st.simulatePressure,
      points: st.points,
    };
    drawStrokeOpOnContext(liveCtx, previewOp, w, h, { canvas: scratch, ctx: scratchCtx });
    const pixels = liveCtx.getImageData(0, 0, w, h).data;

    mainRendererRef.current.setLayerPixelOverride(st.layerId, {
      pixels,
      width: w,
      height: h,
      left: 0,
      top: 0,
    });
    mainRendererRef.current.render({
      gradientMaps,
      visibilityOverrides,
      renderLayers: layerStack.renderLayers,
      bypassGradientMaps: peekingOriginal,
    });
  };

  const cancelActiveStroke = () => {
    const st = activeStrokeRef.current;
    if (!st || !mainRendererRef.current) return;
    if (st.rafId !== null) cancelAnimationFrame(st.rafId);
    activeStrokeRef.current = null;
    // Restore committed texture
    const committed = activeOverridesMapRef.current.get(st.layerId) ?? null;
    mainRendererRef.current.setLayerPixelOverride(st.layerId, committed);
    mainRendererRef.current.render({
      gradientMaps,
      visibilityOverrides,
      renderLayers: layerStack.renderLayers,
      bypassGradientMaps: peekingOriginal,
    });
  };

  const resolvePaintTargetLayer = () => {
    if (selectedLayer && !selectedLayer.isGroup) {
      if (!selectedLayer.effectiveVisible) {
        onNotify(`当前图层「${selectedLayer.name}」处于隐藏状态，请先点亮眼睛再绘制`);
        return null;
      }
      return selectedLayer;
    }
    const firstVisible = layerStack.uiLayers.find((l) => !l.isGroup && l.effectiveVisible);
    if (firstVisible) {
      onSelectLayer(firstVisible.id);
      return firstVisible;
    }
    onNotify('请先在右侧选中一个可见图层或点击「新建」图层');
    return null;
  };

  const handleViewportPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!doc) return;
    if ((e.target as HTMLElement).closest('.compare-handle')) return;

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger pinch zoom & pan on iPad works in ANY tool mode (just like Procreate!)
    if (pointersRef.current.size === 2) {
      if (activeStrokeRef.current) {
        cancelActiveStroke();
      }
      panDragRef.current.active = false;
      const pts = [...pointersRef.current.values()];
      pinchStartRef.current = {
        dist: Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)),
        zoom,
        midX: (pts[0].x + pts[1].x) * 0.5,
        midY: (pts[0].y + pts[1].y) * 0.5,
        panX: pan.x,
        panY: pan.y,
      };
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);

    const effectiveTool: CanvasToolId =
      spacePanning || e.button === 1 ? 'select' : paintSettings.activeTool;

    if (effectiveTool === 'select') {
      panDragRef.current = {
        active: true,
        moved: false,
        startX: e.clientX,
        startY: e.clientY,
        originX: pan.x,
        originY: pan.y,
      };
      return;
    }

    const norm = clientToNormalizedDoc(e.clientX, e.clientY);
    if (!norm || norm.nx < 0 || norm.nx > 1 || norm.ny < 0 || norm.ny > 1) {
      // Dragging outside canvas area pans conveniently
      panDragRef.current = {
        active: true,
        moved: false,
        startX: e.clientX,
        startY: e.clientY,
        originX: pan.x,
        originY: pan.y,
      };
      return;
    }

    if (effectiveTool === 'eyedropper') {
      const composite = mainRendererRef.current?.readCompositePixels();
      if (!composite) return;
      const px = Math.min(doc.previewWidth - 1, Math.max(0, Math.floor(norm.nx * doc.previewWidth)));
      const py = Math.min(doc.previewHeight - 1, Math.max(0, Math.floor(norm.ny * doc.previewHeight)));
      const off = (py * doc.previewWidth + px) * 4;
      const hex = rgbToHex(composite[off], composite[off + 1], composite[off + 2]);
      onPickCanvasColor(hex);
      return;
    }

    const target = resolvePaintTargetLayer();
    if (!target) return;

    if (effectiveTool === 'bucket') {
      const w = doc.previewWidth;
      const h = doc.previewHeight;
      const targetRgba = buildBasePreviewPixels(doc, target.id, activeOverridesMapRef.current);
      const refRgba =
        paintSettings.bucketReference === 'all-visible'
          ? (mainRendererRef.current?.readCompositePixels() ?? targetRgba)
          : targetRgba;

      const filled = applyFloodFillToRgba({
        referenceRgba: refRgba,
        targetRgba,
        width: w,
        height: h,
        seedX: norm.nx * (w - 1),
        seedY: norm.ny * (h - 1),
        colorHex: paintSettings.color,
        opacity: paintSettings.bucketOpacity,
        tolerance: paintSettings.bucketTolerance,
        expandPx: paintSettings.bucketExpandPx,
      });

      if (filled <= 0) {
        onNotify('当前区域无可填充像素（可尝试调大容差或切换参考模式）');
        return;
      }

      const fillOp: FillPaintOp = {
        kind: 'fill',
        id: createPaintOpId('fill'),
        x: Number(norm.nx.toFixed(5)),
        y: Number(norm.ny.toFixed(5)),
        color: paintSettings.color,
        opacity: paintSettings.bucketOpacity,
        tolerance: paintSettings.bucketTolerance,
        referenceMode: paintSettings.bucketReference,
        expandPx: paintSettings.bucketExpandPx,
      };

      // Pre-seed cache with the exact rendered bucket pixels so all-visible reference matches 1:1
      const nextOps = [...(layerPaintOps[target.id] ?? []), fillOp];
      const ov: LayerPixelOverride = { pixels: targetRgba, width: w, height: h, left: 0, top: 0 };
      pixelCacheRef.current.set(target.id, { opsRef: nextOps, override: ov });
      activeOverridesMapRef.current.set(target.id, ov);
      mainRendererRef.current?.setLayerPixelOverride(target.id, ov);
      mainRendererRef.current?.render({
        gradientMaps,
        visibilityOverrides,
        renderLayers: layerStack.renderLayers,
        bypassGradientMaps: peekingOriginal,
      });
      onCommitPaintOp(target.id, fillOp, `油漆桶填色「${target.name}」`);
      return;
    }

    // Brush or Eraser live stroke start
    const isEraser = effectiveTool === 'eraser';
    const w = doc.previewWidth;
    const h = doc.previewHeight;
    const basePixels = buildBasePreviewPixels(doc, target.id, activeOverridesMapRef.current);
    const { base } = ensureScratchCanvases(w, h);
    const baseCtx = base.getContext('2d', { willReadFrequently: true });
    if (!baseCtx) return;
    baseCtx.putImageData(new ImageData(new Uint8ClampedArray(basePixels), w, h), 0, 0);

    const maxDocDim = Math.max(doc.width, doc.height);
    const pxSize = isEraser ? paintSettings.eraserSizePx : paintSettings.brushSizePx;
    const isRealStylus = e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5;
    const pressure = isRealStylus ? Math.max(0.05, Math.min(1, e.pressure)) : 0.5;

    activeStrokeRef.current = {
      pointerId: e.pointerId,
      layerId: target.id,
      tool: isEraser ? 'eraser' : 'brush',
      brushPreset: isEraser ? paintSettings.eraserPreset : paintSettings.brushPreset,
      color: paintSettings.color,
      sizeRatio: Math.max(0.001, pxSize / Math.max(1, maxDocDim)),
      opacity: isEraser ? paintSettings.eraserOpacity : paintSettings.brushOpacity,
      simulatePressure: !isRealStylus,
      points: [{ x: norm.nx, y: norm.ny, pressure }],
      rafId: null,
      dirty: true,
    };
    flushActiveStrokePreview();
  };

  const handleViewportPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (viewportRef.current) {
      const vpRect = viewportRef.current.getBoundingClientRect();
      setCursorPos({ x: e.clientX - vpRect.left, y: e.clientY - vpRect.top });
    }

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // Active 2-finger pinch/pan
    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = [...pointersRef.current.values()];
      const curDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const curMidX = (pts[0].x + pts[1].x) * 0.5;
      const curMidY = (pts[0].y + pts[1].y) * 0.5;
      const start = pinchStartRef.current;
      const nextZoom = Math.max(0.2, Math.min(4.5, Number((start.zoom * (curDist / start.dist)).toFixed(2))));
      setZoom(nextZoom);
      setPan({
        x: start.panX + (curMidX - start.midX),
        y: start.panY + (curMidY - start.midY),
      });
      return;
    }

    // Active live brush/eraser stroke
    const st = activeStrokeRef.current;
    if (st && st.pointerId === e.pointerId && doc) {
      const norm = clientToNormalizedDoc(e.clientX, e.clientY);
      if (norm) {
        const last = st.points[st.points.length - 1];
        const minDelta = 0.0008;
        if (!last || Math.hypot(norm.nx - last.x, norm.ny - last.y) >= minDelta) {
          const pressure = !st.simulatePressure
            ? Math.max(0.05, Math.min(1, e.pressure || 0.5))
            : 0.5;
          st.points.push({ x: norm.nx, y: norm.ny, pressure });
          st.dirty = true;
          if (st.rafId === null) {
            st.rafId = requestAnimationFrame(flushActiveStrokePreview);
          }
        }
      }
      return;
    }

    if (!panDragRef.current.active) return;
    const dx = e.clientX - panDragRef.current.startX;
    const dy = e.clientY - panDragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      panDragRef.current.moved = true;
    }
    setPan({
      x: panDragRef.current.originX + dx,
      y: panDragRef.current.originY + dy,
    });
  };

  const handleViewportPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }

    // Commit live brush/eraser stroke into Undoable history!
    const st = activeStrokeRef.current;
    if (st && st.pointerId === e.pointerId && doc) {
      if (st.rafId !== null) {
        cancelAnimationFrame(st.rafId);
        st.rafId = null;
      }
      if (st.dirty) {
        flushActiveStrokePreview();
      }
      activeStrokeRef.current = null;

      const committedOp: StrokePaintOp = {
        kind: 'stroke',
        id: createPaintOpId('stroke'),
        tool: st.tool,
        brushPreset: st.brushPreset,
        color: st.color,
        sizeRatio: st.sizeRatio,
        opacity: st.opacity,
        simulatePressure: st.simulatePressure,
        points: st.points.map((p) => ({
          x: Number(p.x.toFixed(5)),
          y: Number(p.y.toFixed(5)),
          pressure: Number(p.pressure.toFixed(3)),
        })),
      };

      const targetName =
        layerStack.uiLayers.find((l) => l.id === st.layerId)?.name ?? '图层';
      onCommitPaintOp(
        st.layerId,
        committedOp,
        st.tool === 'eraser' ? `橡皮擦擦除「${targetName}」` : `画笔绘制「${targetName}」`,
      );
      return;
    }

    const wasTap = panDragRef.current.active && !panDragRef.current.moved;
    panDragRef.current.active = false;
    if (!wasTap || paintSettings.activeTool !== 'select' || !doc || !mainCanvasRef.current) return;

    const norm = clientToNormalizedDoc(e.clientX, e.clientY);
    if (norm && norm.nx >= 0 && norm.nx <= 1 && norm.ny >= 0 && norm.ny <= 1) {
      const hit = hitTestEffectiveLayers(
        doc,
        layerStack,
        activeOverridesMapRef.current,
        norm.nx,
        norm.ny,
      );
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

  const activeTool = paintSettings.activeTool;
  const showPaintSubBar =
    doc !== null && (activeTool === 'brush' || activeTool === 'eraser' || activeTool === 'bucket');

  // Visual brush cursor diameter in CSS pixels
  const brushCursorDiameter = (() => {
    if (!doc || (activeTool !== 'brush' && activeTool !== 'eraser')) return 0;
    const rawPx = activeTool === 'eraser' ? paintSettings.eraserSizePx : paintSettings.brushSizePx;
    return Math.max(6, rawPx * doc.previewScale * zoom);
  })();

  return (
    <section ref={stageSectionRef} className="pane pane-center" aria-label="PSD 实时填色与绘制画布">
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

      {/* Cleanly Embedded Docked Toolbar (never floats over Color Card's Fullscreen/Collapse controls!) */}
      {doc && (
        <div className="psd-dock-header">
          <div className="psd-dock-bar" role="toolbar" aria-label="画布绘制与视图工具栏">
            <div className="psd-dock-group">
              {(
                [
                  ['select', '点选', MousePointerClick, '点选画布图层 / 拖动画布平移'],
                  ['brush', '笔刷', Paintbrush, 'Procreate 压感笔刷（支持硬圆笔/柔喷枪、粗细与不透明度）'],
                  ['eraser', '橡皮', Eraser, '橡皮擦工具（支持硬/柔擦、粗细与不透明度）'],
                  ['bucket', '油漆桶', PaintBucket, '油漆桶填色（支持参考全部可见层/仅当前层 + 容差与防白边扩边）'],
                  ['eyedropper', '吸色', Pipette, '从 PSD 画布吸取颜色到笔刷/油漆桶'],
                ] as const
              ).map(([id, label, Icon, title]) => (
                <button
                  key={id}
                  id={`btn-tool-${id}`}
                  type="button"
                  className={`btn btn-sm btn-ghost ${activeTool === id ? 'btn-active' : ''}`}
                  style={{ height: 27, padding: '0 7px', fontSize: 11.5 }}
                  onClick={() => onChangePaintSettings({ activeTool: id })}
                  title={title}
                >
                  <Icon size={13} />
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="psd-dock-group">
              <button
                type="button"
                className="btn btn-icon-sm btn-ghost"
                onClick={() => setZoom((z) => Math.max(0.2, Number((z - 0.15).toFixed(2))))}
                title="缩小画布"
              >
                <ZoomOut size={13} />
              </button>
              <span className="pane-meta" style={{ minWidth: 38, textAlign: 'center' }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="btn btn-icon-sm btn-ghost"
                onClick={() => setZoom((z) => Math.min(4.5, Number((z + 0.15).toFixed(2))))}
                title="放大画布"
              >
                <ZoomIn size={13} />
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
                id="btn-split-compare"
                type="button"
                className={`btn btn-sm btn-ghost ${splitCompare ? 'btn-active' : ''}`}
                style={{ height: 27, padding: '0 7px', fontSize: 11.5 }}
                onClick={() => setSplitCompare((v) => !v)}
                title="开启原图 / 渐变映射后左右分屏滑杆对比"
              >
                <Columns2 size={13} />
                <span className="hide-compact">分屏</span>
              </button>

              <button
                type="button"
                className={`btn btn-sm btn-ghost ${peekingOriginal ? 'btn-active' : ''}`}
                style={{ height: 27, padding: '0 7px', fontSize: 11.5 }}
                onPointerDown={() => setPeekingOriginal(true)}
                onPointerUp={() => setPeekingOriginal(false)}
                onPointerLeave={() => setPeekingOriginal(false)}
                title="按住临时查看原始未变色 PSD"
              >
                <Eye size={13} />
                <span className="hide-compact">原图</span>
              </button>

              <div className="hide-compact" style={{ display: 'flex', gap: 2, marginLeft: 2 }}>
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
                    style={{ width: 24, height: 24 }}
                    onClick={() => setMat(id)}
                    title={`画布背景底色：${label}`}
                  >
                    <span
                      style={{
                        width: 11,
                        height: 11,
                        borderRadius: 3,
                        background: swatch,
                        border: '1px solid rgba(255,255,255,0.28)',
                      }}
                    />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Contextual Paint Options Sub-Bar (visible only for Brush / Eraser / Paint Bucket) */}
          {showPaintSubBar && (
            <div className="psd-paint-subbar" aria-label="当前绘制工具参数">
              {(activeTool === 'brush' || activeTool === 'bucket') && (
                <label className="paint-color-picker" title="点击选择绘制颜色（点击左侧色卡色块也会自动同步此颜色）">
                  <input
                    id="input-paint-color"
                    type="color"
                    value={paintSettings.color}
                    onChange={(e) =>
                      onChangePaintSettings({ color: e.target.value.toUpperCase() })
                    }
                  />
                  <span
                    className="paint-color-swatch"
                    style={{ backgroundColor: paintSettings.color }}
                  />
                  <span className="paint-color-hex">{paintSettings.color}</span>
                </label>
              )}

              {activeTool === 'brush' && (
                <>
                  <div className="paint-preset-toggle">
                    <button
                      id="btn-brush-hard"
                      type="button"
                      className={`btn btn-sm ${paintSettings.brushPreset === 'hard-round' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ brushPreset: 'hard-round' })}
                    >
                      硬圆笔
                    </button>
                    <button
                      id="btn-brush-soft"
                      type="button"
                      className={`btn btn-sm ${paintSettings.brushPreset === 'soft-airbrush' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ brushPreset: 'soft-airbrush' })}
                    >
                      柔喷枪
                    </button>
                  </div>

                  <label className="paint-slider-field">
                    <span>粗细</span>
                    <input
                      id="range-brush-size"
                      type="range"
                      min={2}
                      max={220}
                      step={1}
                      value={paintSettings.brushSizePx}
                      onChange={(e) =>
                        onChangePaintSettings({ brushSizePx: Number(e.target.value) })
                      }
                    />
                    <span className="pane-meta">{paintSettings.brushSizePx}px</span>
                  </label>

                  <label className="paint-slider-field">
                    <span>不透明度</span>
                    <input
                      id="range-brush-opacity"
                      type="range"
                      min={5}
                      max={100}
                      step={1}
                      value={Math.round(paintSettings.brushOpacity * 100)}
                      onChange={(e) =>
                        onChangePaintSettings({ brushOpacity: Number(e.target.value) / 100 })
                      }
                    />
                    <span className="pane-meta">{Math.round(paintSettings.brushOpacity * 100)}%</span>
                  </label>
                </>
              )}

              {activeTool === 'eraser' && (
                <>
                  <div className="paint-preset-toggle">
                    <button
                      id="btn-eraser-hard"
                      type="button"
                      className={`btn btn-sm ${paintSettings.eraserPreset === 'hard-round' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ eraserPreset: 'hard-round' })}
                    >
                      硬橡皮
                    </button>
                    <button
                      id="btn-eraser-soft"
                      type="button"
                      className={`btn btn-sm ${paintSettings.eraserPreset === 'soft-airbrush' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ eraserPreset: 'soft-airbrush' })}
                    >
                      柔橡皮
                    </button>
                  </div>

                  <label className="paint-slider-field">
                    <span>粗细</span>
                    <input
                      id="range-eraser-size"
                      type="range"
                      min={4}
                      max={240}
                      step={1}
                      value={paintSettings.eraserSizePx}
                      onChange={(e) =>
                        onChangePaintSettings({ eraserSizePx: Number(e.target.value) })
                      }
                    />
                    <span className="pane-meta">{paintSettings.eraserSizePx}px</span>
                  </label>

                  <label className="paint-slider-field">
                    <span>不透明度</span>
                    <input
                      id="range-eraser-opacity"
                      type="range"
                      min={5}
                      max={100}
                      step={1}
                      value={Math.round(paintSettings.eraserOpacity * 100)}
                      onChange={(e) =>
                        onChangePaintSettings({ eraserOpacity: Number(e.target.value) / 100 })
                      }
                    />
                    <span className="pane-meta">{Math.round(paintSettings.eraserOpacity * 100)}%</span>
                  </label>
                </>
              )}

              {activeTool === 'bucket' && (
                <>
                  <div className="paint-preset-toggle">
                    <button
                      id="btn-bucket-ref-all"
                      type="button"
                      className={`btn btn-sm ${paintSettings.bucketReference === 'all-visible' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ bucketReference: 'all-visible' })}
                      title="参考全部可见层边界（如线稿层），把颜色填充到当前选中图层"
                    >
                      参考全部层
                    </button>
                    <button
                      id="btn-bucket-ref-cur"
                      type="button"
                      className={`btn btn-sm ${paintSettings.bucketReference === 'current-layer' ? 'btn-accent' : 'btn-surface'}`}
                      style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                      onClick={() => onChangePaintSettings({ bucketReference: 'current-layer' })}
                      title="仅参考当前选中图层自身像素边界进行油漆桶填充"
                    >
                      仅当前层
                    </button>
                  </div>

                  <label className="paint-slider-field">
                    <span>容差</span>
                    <input
                      id="range-bucket-tolerance"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={paintSettings.bucketTolerance}
                      onChange={(e) =>
                        onChangePaintSettings({ bucketTolerance: Number(e.target.value) })
                      }
                    />
                    <span className="pane-meta">{paintSettings.bucketTolerance}</span>
                  </label>

                  <label className="paint-slider-field">
                    <span>不透明度</span>
                    <input
                      id="range-bucket-opacity"
                      type="range"
                      min={5}
                      max={100}
                      step={1}
                      value={Math.round(paintSettings.bucketOpacity * 100)}
                      onChange={(e) =>
                        onChangePaintSettings({ bucketOpacity: Number(e.target.value) / 100 })
                      }
                    />
                    <span className="pane-meta">{Math.round(paintSettings.bucketOpacity * 100)}%</span>
                  </label>

                  <button
                    id="btn-bucket-expand"
                    type="button"
                    className={`btn btn-sm ${paintSettings.bucketExpandPx > 0 ? 'btn-accent' : 'btn-surface'}`}
                    style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                    onClick={() =>
                      onChangePaintSettings({
                        bucketExpandPx: (paintSettings.bucketExpandPx + 1) % 3,
                      })
                    }
                    title="填充边界扩展像素，防止抗锯齿线稿边缘出现白边"
                  >
                    防白边 +{paintSettings.bucketExpandPx}px
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      <div
        ref={viewportRef}
        className={`psd-viewport mat-${mat} ${
          !doc
            ? ''
            : spacePanning
              ? 'dragging'
              : activeTool === 'brush' || activeTool === 'eraser'
                ? 'paint-mode'
                : 'pick-layer'
        }`}
        onWheel={(e) => {
          if (!doc) return;
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.1 : -0.1;
          setZoom((z) => Math.max(0.2, Math.min(4.5, Number((z + delta).toFixed(2)))));
        }}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onPointerCancel={handleViewportPointerUp}
        onPointerLeave={() => setCursorPos(null)}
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
              所有 PSD 解析、WebGL2 实时渐变映射、Procreate 混合模式与笔刷/油漆桶绘制均在您的设备本地完成，不上传原图至第三方服务器，完美适配 iPad Safari 与 Apple Pencil。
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
                <span className="compare-label-right">当前效果</span>
              </>
            )}
          </div>
        )}

        {/* Crisp brush / eraser live size ring cursor */}
        {doc && cursorPos && brushCursorDiameter > 0 && !spacePanning && (
          <div
            className="brush-cursor-ring"
            style={{
              left: cursorPos.x,
              top: cursorPos.y,
              width: brushCursorDiameter,
              height: brushCursorDiameter,
              borderColor:
                activeTool === 'eraser' ? 'rgba(255, 255, 255, 0.9)' : paintSettings.color,
            }}
          />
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
