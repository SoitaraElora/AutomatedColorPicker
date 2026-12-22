import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Maximize2,
  Pipette,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Tag,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  countLayersUsingPartColor,
  type PinColorAdjustmentInput,
  type PinColorDeletionInput,
} from '../../core/color/adjustColorSync.ts';
import { getContrastInk } from '../../core/color/oklab.ts';
import { samplePixelPatch } from '../../core/color/sampler.ts';
import { formatLayerNameWithPurpose } from '../../core/psd/layerSemantics.ts';
import {
  CATEGORY_METADATA,
  PART_CATEGORIES,
  type ColorCardImage,
  type ColorPart,
  type GradientMapConfig,
  type IgnoredRegion,
  type LayerSemanticTag,
  type MissingColorCluster,
  type NormalizedPoint,
  type PartCategory,
  type PsdLayerNode,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';
import { LayerPurposeEditor } from './LayerPurposeEditor.tsx';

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
  readonly psdLayers: readonly PsdLayerNode[];
  readonly layerTags: Record<string, LayerSemanticTag>;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly selectedPartId: string | null;
  readonly highlightedMissingId: string | null;
  readonly eyedropperIntent: EyedropperIntent;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onSetEyedropperIntent: (intent: EyedropperIntent) => void;
  readonly onSelectPart: (partId: string) => void;
  readonly onUpdatePart: (
    partId: string,
    patch: Partial<ColorPart>,
    label: string,
    options?: EditOptions,
  ) => void;
  readonly onUpdateLayerTag: (layerId: string, next: LayerSemanticTag | null) => void;
  readonly onCommitPinColorAdjustment: (adjustment: PinColorAdjustmentInput) => void;
  readonly onDeletePinColor: (deletion: PinColorDeletionInput) => void;
  readonly onPromoteMissingToPart?: (cluster: MissingColorCluster) => void;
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

interface ResolvedColorMarker {
  readonly key: string;
  readonly partId: string;
  readonly partIndex: number;
  readonly colorIndex: number;
  readonly label: string;
  readonly roleText: string | null;
  readonly targetLayerText: string | null;
  readonly hex: string;
  readonly point: NormalizedPoint;
}

interface PendingPinAdjustment {
  readonly partId: string;
  readonly partIndex: number;
  readonly partLabel: string;
  readonly colorIndex: number;
  readonly originalPoint: NormalizedPoint;
  readonly originalHex: string;
  readonly nextPoint: NormalizedPoint;
  readonly nextHex: string;
  readonly nextRgb: { readonly r: number; readonly g: number; readonly b: number };
  readonly nextLightness: number;
  readonly isDragging: boolean;
}

const LONG_PRESS_MS = 280;

function resolveMappedLayerText(
  part: ColorPart,
  psdLayers: readonly PsdLayerNode[],
  layerTags: Record<string, LayerSemanticTag>,
): string | null {
  if (part.mappedLayerIds.length === 0) return null;
  const names = part.mappedLayerIds.map((id) => {
    const layer = psdLayers.find((l) => l.id === id);
    if (!layer) return id;
    return formatLayerNameWithPurpose(layer, layerTags[id]);
  });
  const joined = names.join('、');
  return joined || null;
}

/**
 * Expands each recognized ColorPart into 1 or more spatially distinct color markers
 * (keeping each marker's exact `colorIndex` in `part.colors`) so multi-circle swatch parts
 * display a clear, long-press-draggable label on EVERY sampled color spot in fullscreen view.
 */
function buildColorMarkers(
  parts: readonly ColorPart[],
  psdLayers: readonly PsdLayerNode[],
  layerTags: Record<string, LayerSemanticTag>,
): ResolvedColorMarker[] {
  const markers: ResolvedColorMarker[] = [];

  parts.forEach((part, idx) => {
    const partIndex = idx + 1;
    const mappedText = resolveMappedLayerText(part, psdLayers, layerTags);
    const targetLayerText =
      mappedText && mappedText !== part.label ? mappedText : null;

    const distinctPoints: Array<{
      readonly colorIndex: number;
      readonly point: NormalizedPoint;
      readonly hex: string;
      readonly lightness: number;
    }> = [];

    part.colors.forEach((c, colorIndex) => {
      if (!c.point) return;
      const tooClose = distinctPoints.some(
        (existing) =>
          Math.hypot(existing.point.x - c.point!.x, existing.point.y - c.point!.y) < 0.036,
      );
      if (!tooClose) {
        distinctPoints.push({
          colorIndex,
          point: c.point,
          hex: c.hex,
          lightness: c.lightness,
        });
      }
    });

    if (distinctPoints.length === 0) {
      const midIdx = Math.floor(part.colors.length / 2);
      const mainHex = part.colors[midIdx]?.hex ?? '#888888';
      markers.push({
        key: `${part.id}_anchor`,
        partId: part.id,
        partIndex,
        colorIndex: midIdx,
        label: part.label,
        roleText: null,
        targetLayerText,
        hex: mainHex,
        point: part.anchor,
      });
      return;
    }

    if (distinctPoints.length === 1) {
      const only = distinctPoints[0];
      markers.push({
        key: `${part.id}_c${only.colorIndex}`,
        partId: part.id,
        partIndex,
        colorIndex: only.colorIndex,
        label: part.label,
        roleText: null,
        targetLayerText,
        hex: only.hex,
        point: only.point,
      });
      return;
    }

    // Multiple spatially distinct sampled colors for this part: label shade role on each spot
    const sorted = [...distinctPoints].sort((a, b) => a.lightness - b.lightness);
    sorted.forEach((item, cIdx) => {
      const roleText =
        sorted.length === 2
          ? cIdx === 0
            ? '暗部'
            : '主/亮色'
          : cIdx === 0
            ? '暗部'
            : cIdx === sorted.length - 1
              ? '亮部'
              : '主色';
      markers.push({
        key: `${part.id}_c${item.colorIndex}`,
        partId: part.id,
        partIndex,
        colorIndex: item.colorIndex,
        label: part.label,
        roleText,
        targetLayerText: cIdx === Math.floor(sorted.length / 2) ? targetLayerText : null,
        hex: item.hex,
        point: item.point,
      });
    });
  });

  return markers;
}

export function ColorCardPanel({
  card,
  parts,
  missingColors,
  ignoredRegions,
  psdLayers,
  layerTags,
  gradientMaps,
  selectedPartId,
  highlightedMissingId,
  eyedropperIntent,
  collapsed,
  onToggleCollapsed,
  onSetEyedropperIntent,
  onSelectPart,
  onUpdatePart,
  onUpdateLayerTag,
  onCommitPinColorAdjustment,
  onDeletePinColor,
  onPromoteMissingToPart,
  onSampleComplete,
  onImportCardFile,
}: ColorCardPanelProps) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showWaste, setShowWaste] = useState(true);
  const [loupe, setLoupe] = useState<LoupeState | null>(null);
  const [pendingAdjust, setPendingAdjust] = useState<PendingPinAdjustment | null>(null);
  const [isOverTrash, setIsOverTrash] = useState(false);
  const [editingFsLayerId, setEditingFsLayerId] = useState<string | null>(null);

  // Fullscreen zoom/pan viewport state
  const [fsZoom, setFsZoom] = useState(1);
  const [fsPan, setFsPan] = useState({ x: 0, y: 0 });
  const [isDraggingPan, setIsDraggingPan] = useState(false);

  const frameRef = useRef<HTMLDivElement>(null);
  const fsViewportRef = useRef<HTMLDivElement>(null);
  const fsFrameRef = useRef<HTMLDivElement>(null);
  const trashZoneRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Multi-touch pinch + drag pan trackers for fullscreen viewport (mouse + iPad Safari)
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const pinchStartRef = useRef<{
    dist: number;
    zoom: number;
    midX: number;
    midY: number;
    panX: number;
    panY: number;
  } | null>(null);

  // Active long-press drag cleanup & click-suppression refs
  const activeGestureCleanupRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);

  const isPicking = eyedropperIntent.mode !== 'idle';
  const markers = buildColorMarkers(parts, psdLayers, layerTags);
  const selectedPart = parts.find((p) => p.id === selectedPartId) ?? null;
  const paintablePsdLayers = psdLayers.filter((l) => !l.isGroup && l.hasPixels);
  const boundLayerId = selectedPart?.mappedLayerIds[0] ?? null;
  const boundLayer = boundLayerId ? psdLayers.find((l) => l.id === boundLayerId) ?? null : null;
  const editingFsLayer =
    editingFsLayerId && boundLayer && editingFsLayerId === boundLayer.id ? boundLayer : null;

  const affectedLayerCount = pendingAdjust
    ? countLayersUsingPartColor(gradientMaps, pendingAdjust.partId, pendingAdjust.originalHex)
    : 0;

  const cancelPendingAdjust = () => {
    activeGestureCleanupRef.current?.();
    activeGestureCleanupRef.current = null;
    setLoupe(null);
    setIsOverTrash(false);
    setPendingAdjust(null);
  };

  const confirmPendingAdjust = () => {
    if (!pendingAdjust) return;
    const adj = pendingAdjust;
    setPendingAdjust(null);
    setLoupe(null);
    onCommitPinColorAdjustment({
      partId: adj.partId,
      colorIndex: adj.colorIndex,
      oldHex: adj.originalHex,
      nextPoint: adj.nextPoint,
      nextHex: adj.nextHex,
      nextRgb: adj.nextRgb,
      nextLightness: adj.nextLightness,
    });
  };

  const openFullscreen = () => {
    if (!card) return;
    cancelPendingAdjust();
    setEditingFsLayerId(null);
    setFsZoom(1);
    setFsPan({ x: 0, y: 0 });
    if (!selectedPartId && parts.length > 0) {
      onSelectPart(parts[0].id);
    }
    setFullscreenOpen(true);
  };

  const closeFullscreen = () => {
    cancelPendingAdjust();
    setEditingFsLayerId(null);
    setIsDraggingPan(false);
    pointersRef.current.clear();
    panStartRef.current = null;
    pinchStartRef.current = null;
    setFullscreenOpen(false);
  };

  // Clean up any active long-press window listeners on unmount
  useEffect(() => {
    return () => {
      activeGestureCleanupRef.current?.();
      activeGestureCleanupRef.current = null;
    };
  }, []);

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
  }, [loupe, card, fullscreenOpen]);

  // Escape key closes pending adjust / purpose editor / eyedropper first, then fullscreen lightbox
  useEffect(() => {
    if (!fullscreenOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingAdjust) {
          activeGestureCleanupRef.current?.();
          activeGestureCleanupRef.current = null;
          setLoupe(null);
          setPendingAdjust(null);
        } else if (editingFsLayerId) {
          setEditingFsLayerId(null);
        } else if (isPicking) {
          onSetEyedropperIntent({ mode: 'idle' });
        } else {
          setLoupe(null);
          setFullscreenOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreenOpen, isPicking, pendingAdjust, editingFsLayerId, onSetEyedropperIntent]);

  // Non-passive mouse wheel zoom on fullscreen viewport
  useEffect(() => {
    if (!fullscreenOpen) return;
    const vp = fsViewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.14 : 0.88;
      setFsZoom((z) => Number(Math.max(0.5, Math.min(5, z * factor)).toFixed(2)));
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [fullscreenOpen]);

  const sampleClientCoord = (
    clientX: number,
    clientY: number,
    imageFrameEl: HTMLDivElement | null,
    loupeHostEl: HTMLDivElement | null,
  ) => {
    if (!imageFrameEl || !loupeHostEl || !card) return null;
    const imgRect = imageFrameEl.getBoundingClientRect();
    const hostRect = loupeHostEl.getBoundingClientRect();
    if (imgRect.width <= 0 || imgRect.height <= 0) return null;
    const clampedX = Math.max(imgRect.left, Math.min(imgRect.right, clientX));
    const clampedY = Math.max(imgRect.top, Math.min(imgRect.bottom, clientY));
    const nx = (clampedX - imgRect.left) / imgRect.width;
    const ny = (clampedY - imgRect.top) / imgRect.height;
    const localX = clampedX - hostRect.left;
    const localY = clampedY - hostRect.top;
    const sample = samplePixelPatch(card.imageData, { x: nx, y: ny }, 1);
    return { localX, localY, nx, ny, sample };
  };

  /**
   * Long-press (280ms) on any color pin activates live pixel-loupe dragging to reposition
   * that color circle and pick a new color. On release, parks the preview and waits for
   * the user to click 「确定应用」 (or drag again to fine-tune, or 「取消」).
   */
  const startPinLongPress = (
    e: ReactPointerEvent<HTMLButtonElement>,
    target: {
      readonly partId: string;
      readonly partIndex: number;
      readonly partLabel: string;
      readonly colorIndex: number;
      readonly originalPoint: NormalizedPoint;
      readonly originalHex: string;
    },
    inFullscreen: boolean,
  ) => {
    if (!card || isPicking) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.stopPropagation();
    activeGestureCleanupRef.current?.();
    activeGestureCleanupRef.current = null;

    const imageFrameEl = inFullscreen ? fsFrameRef.current : frameRef.current;
    const loupeHostEl = inFullscreen ? fsViewportRef.current : frameRef.current;
    if (!imageFrameEl || !loupeHostEl) return;

    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let latestX = startX;
    let latestY = startY;
    let activated = false;
    let overTrash = false;

    const checkHitTrash = (cx: number, cy: number): boolean => {
      if (!inFullscreen || !trashZoneRef.current) return false;
      const r = trashZoneRef.current.getBoundingClientRect();
      return cx >= r.left - 14 && cx <= r.right + 14 && cy >= r.top - 14 && cy <= r.bottom + 14;
    };

    // If this exact pin already has an unconfirmed adjustment, allow immediate fine-tune dragging!
    const isRefiningSamePin =
      pendingAdjust !== null &&
      pendingAdjust.partId === target.partId &&
      pendingAdjust.colorIndex === target.colorIndex;
    const baselineOriginalHex = isRefiningSamePin
      ? pendingAdjust.originalHex
      : target.originalHex;
    const baselineOriginalPoint = isRefiningSamePin
      ? pendingAdjust.originalPoint
      : target.originalPoint;

    const updateLiveSample = (cx: number, cy: number) => {
      const info = sampleClientCoord(cx, cy, imageFrameEl, loupeHostEl);
      if (!info) return;
      setLoupe({
        localX: info.localX,
        localY: info.localY,
        nx: info.nx,
        ny: info.ny,
        hex: info.sample.hex,
      });
      setPendingAdjust({
        partId: target.partId,
        partIndex: target.partIndex,
        partLabel: target.partLabel,
        colorIndex: target.colorIndex,
        originalPoint: baselineOriginalPoint,
        originalHex: baselineOriginalHex,
        nextPoint: { x: info.nx, y: info.ny },
        nextHex: info.sample.hex,
        nextRgb: info.sample.rgb,
        nextLightness: info.sample.lightness,
        isDragging: true,
      });
    };

    const activateDrag = () => {
      if (activated) return;
      activated = true;
      suppressNextClickRef.current = true;
      onSelectPart(target.partId);
      updateLiveSample(latestX, latestY);
    };

    let timerId: number | null = null;
    if (isRefiningSamePin) {
      activateDrag();
    } else {
      timerId = window.setTimeout(() => {
        timerId = null;
        activateDrag();
      }, LONG_PRESS_MS);
    }

    const cleanup = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      if (activeGestureCleanupRef.current === cleanup) {
        activeGestureCleanupRef.current = null;
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      latestX = ev.clientX;
      latestY = ev.clientY;
      if (!activated) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 8) {
          cleanup();
        }
        return;
      }
      ev.preventDefault();
      const hitTrash = checkHitTrash(ev.clientX, ev.clientY);
      if (hitTrash !== overTrash) {
        overTrash = hitTrash;
        setIsOverTrash(hitTrash);
      }
      if (hitTrash) {
        setLoupe(null);
        return;
      }
      updateLiveSample(ev.clientX, ev.clientY);
    };

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (activated) {
        const droppedOnTrash = overTrash || checkHitTrash(ev.clientX, ev.clientY);
        setLoupe(null);
        setIsOverTrash(false);
        if (droppedOnTrash) {
          setPendingAdjust(null);
          onDeletePinColor({ partId: target.partId, colorIndex: target.colorIndex });
        } else {
          setPendingAdjust((cur) => (cur ? { ...cur, isDragging: false } : null));
        }
        // Clear click suppression right after the browser dispatches the synthetic click
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 60);
      }
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    activeGestureCleanupRef.current = cleanup;
  };

  // Sidebar compact card eyedropper pointer handlers
  const handleCompactPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const info = sampleClientCoord(e.clientX, e.clientY, frameRef.current, frameRef.current);
    if (!info) return;
    setLoupe({
      localX: info.localX,
      localY: info.localY,
      nx: info.nx,
      ny: info.ny,
      hex: info.sample.hex,
    });
  };

  const handleCompactPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    if (e.buttons === 0 && e.pointerType === 'mouse' && !loupe) return;
    const info = sampleClientCoord(e.clientX, e.clientY, frameRef.current, frameRef.current);
    if (!info) return;
    setLoupe({
      localX: info.localX,
      localY: info.localY,
      nx: info.nx,
      ny: info.ny,
      hex: info.sample.hex,
    });
  };

  const handleCompactPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isPicking || !card) return;
    const info = sampleClientCoord(e.clientX, e.clientY, frameRef.current, frameRef.current);
    setLoupe(null);
    if (!info) return;
    onSampleComplete(
      { x: info.nx, y: info.ny },
      info.sample.hex,
      info.sample.rgb,
      info.sample.lightness,
    );
  };

  // Fullscreen viewport pointer handlers (eyedropper + 1-finger/mouse pan + 2-finger pinch zoom)
  const handleFsPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!card) return;

    if (isPicking) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const info = sampleClientCoord(e.clientX, e.clientY, fsFrameRef.current, fsViewportRef.current);
      if (!info) return;
      setLoupe({
        localX: info.localX,
        localY: info.localY,
        nx: info.nx,
        ny: info.ny,
        hex: info.sample.hex,
      });
      return;
    }

    // Do not start panning when pressing an interactive pin/button
    if ((e.target as HTMLElement).closest('button')) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      pinchStartRef.current = {
        dist,
        zoom: fsZoom,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        panX: fsPan.x,
        panY: fsPan.y,
      };
      panStartRef.current = null;
      setIsDraggingPan(true);
    } else if (pointersRef.current.size === 1) {
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: fsPan.x,
        panY: fsPan.y,
      };
      pinchStartRef.current = null;
      setIsDraggingPan(true);
    }
  };

  const handleFsPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!card) return;

    if (isPicking) {
      if (e.buttons === 0 && e.pointerType === 'mouse' && !loupe) return;
      const info = sampleClientCoord(e.clientX, e.clientY, fsFrameRef.current, fsViewportRef.current);
      if (!info) return;
      setLoupe({
        localX: info.localX,
        localY: info.localY,
        nx: info.nx,
        ny: info.ny,
        hex: info.sample.hex,
      });
      return;
    }

    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = [...pointersRef.current.values()];
      const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextZoom = Number(
        Math.max(
          0.5,
          Math.min(5, pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist)),
        ).toFixed(2),
      );
      setFsZoom(nextZoom);
      setFsPan({
        x: pinchStartRef.current.panX + (midX - pinchStartRef.current.midX),
        y: pinchStartRef.current.panY + (midY - pinchStartRef.current.midY),
      });
    } else if (pointersRef.current.size === 1 && panStartRef.current) {
      setFsPan({
        x: panStartRef.current.panX + (e.clientX - panStartRef.current.x),
        y: panStartRef.current.panY + (e.clientY - panStartRef.current.y),
      });
    }
  };

  const handleFsPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (isPicking && card) {
      const info = sampleClientCoord(e.clientX, e.clientY, fsFrameRef.current, fsViewportRef.current);
      setLoupe(null);
      if (!info) return;
      onSampleComplete(
        { x: info.nx, y: info.ny },
        info.sample.hex,
        info.sample.rgb,
        info.sample.lightness,
      );
      return;
    }

    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      panStartRef.current = null;
      setIsDraggingPan(false);
    }
  };

  const eyedropperBannerText =
    eyedropperIntent.mode === 'pick-gradient-stop'
      ? '吸色模式：按住拖动取色，松手设为当前渐变节点颜色'
      : eyedropperIntent.mode === 'add-to-part'
        ? `补采模式：点选色卡添加颜色到「${eyedropperIntent.label}」`
        : '新建部位模式：按住色卡取色，松手新增部位';

  const renderAdjustConfirmBar = (floating: boolean) => {
    if (!pendingAdjust || pendingAdjust.isDragging) return null;
    return (
      <div className={`card-adjust-bar ${floating ? 'floating' : ''}`}>
        <div className="card-adjust-compare">
          <strong style={{ fontSize: 12 }}>
            微调「{pendingAdjust.partLabel}」：
          </strong>
          <span className="card-adjust-chip">
            <span
              className="swatch-dot"
              style={{ backgroundColor: pendingAdjust.originalHex, width: 12, height: 12 }}
            />
            <span>{pendingAdjust.originalHex}</span>
          </span>
          <span style={{ color: 'var(--ink-muted)' }}>→</span>
          <span className="card-adjust-chip" style={{ borderColor: 'var(--warn)' }}>
            <span
              className="swatch-dot"
              style={{ backgroundColor: pendingAdjust.nextHex, width: 12, height: 12 }}
            />
            <span>{pendingAdjust.nextHex}</span>
          </span>
          {affectedLayerCount > 0 && (
            <span className="layer-tag-pill role-paint">
              将同步更新 {affectedLayerCount} 个已用图层
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            id="btn-delete-pin-color"
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ color: '#f4a1a5' }}
            onClick={() => {
              const targetPartId = pendingAdjust.partId;
              const targetColorIdx = pendingAdjust.colorIndex;
              cancelPendingAdjust();
              onDeletePinColor({ partId: targetPartId, colorIndex: targetColorIdx });
            }}
            title="删除这个识别颜色（可撤回）"
          >
            <Trash2 size={12} />
            <span>删除此色</span>
          </button>
          <button
            id="btn-cancel-pin-adjust"
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={cancelPendingAdjust}
          >
            <X size={12} />
            <span>取消</span>
          </button>
          <button
            id="btn-confirm-pin-adjust"
            type="button"
            className="btn btn-sm btn-accent"
            onClick={confirmPendingAdjust}
          >
            <Check size={12} />
            <span>确定应用</span>
          </button>
        </div>
      </div>
    );
  };

  const fullscreenModal =
    fullscreenOpen && card && typeof document !== 'undefined'
      ? createPortal(
          <div
            id="card-fullscreen-overlay"
            className="card-fullscreen-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="色卡全屏检视与标点识别"
          >
            {/* Fullscreen Top Toolbar */}
            <header className="card-fs-header">
              <div className="card-fs-group">
                <strong style={{ fontSize: 13.5, color: 'var(--ink-primary)' }}>
                  色卡全屏检视
                </strong>
                <span className="pane-meta">
                  {card.fileName} · {card.width}×{card.height}
                </span>
              </div>

              <div className="card-fs-group">
                <button
                  id="btn-card-zoom-out"
                  type="button"
                  className="btn btn-icon-sm btn-surface"
                  onClick={() =>
                    setFsZoom((z) => Number(Math.max(0.5, z / 1.25).toFixed(2)))
                  }
                  title="缩小色卡"
                >
                  <ZoomOut size={14} />
                </button>
                <span
                  id="card-fs-zoom-readout"
                  className="pane-meta"
                  style={{ minWidth: 44, textAlign: 'center', color: 'var(--ink-primary)' }}
                >
                  {Math.round(fsZoom * 100)}%
                </span>
                <button
                  id="btn-card-zoom-in"
                  type="button"
                  className="btn btn-icon-sm btn-surface"
                  onClick={() =>
                    setFsZoom((z) => Number(Math.min(5, z * 1.25).toFixed(2)))
                  }
                  title="放大色卡"
                >
                  <ZoomIn size={14} />
                </button>
                <button
                  id="btn-card-zoom-reset"
                  type="button"
                  className="btn btn-sm btn-surface"
                  onClick={() => {
                    setFsZoom(1);
                    setFsPan({ x: 0, y: 0 });
                  }}
                  title="重置缩放与位置"
                >
                  <RotateCcw size={12} />
                  <span>适应</span>
                </button>

                <span className="toolbar-divider" />

                <button
                  id="btn-fs-toggle-labels"
                  type="button"
                  className={`btn btn-sm ${showLabels && showPins ? 'btn-active' : 'btn-surface'}`}
                  onClick={() => {
                    if (!showPins) {
                      setShowPins(true);
                      setShowLabels(true);
                    } else {
                      setShowLabels((v) => !v);
                    }
                  }}
                  title="在标点上直接显示该颜色被选作的部位与绑定图层"
                >
                  <Tag size={12} />
                  <span>用途标签</span>
                </button>

                <button
                  id="btn-fs-toggle-pins"
                  type="button"
                  className={`btn btn-sm ${showPins ? 'btn-active' : 'btn-surface'}`}
                  onClick={() => setShowPins((v) => !v)}
                  title="显示/隐藏全部颜色标点"
                >
                  {showPins ? <Eye size={12} /> : <EyeOff size={12} />}
                  <span>标点</span>
                </button>

                <button
                  id="btn-fs-toggle-waste"
                  type="button"
                  className={`btn btn-sm ${showWaste ? 'btn-active' : 'btn-surface'}`}
                  onClick={() => setShowWaste((v) => !v)}
                  title="显示/隐藏已屏蔽的废色/文字/水印区"
                >
                  <span>废色层 ({ignoredRegions.length})</span>
                </button>

                <span className="toolbar-divider" />

                <button
                  id="btn-fs-eyedropper"
                  type="button"
                  className={`btn btn-sm ${eyedropperIntent.mode === 'create-part' ? 'btn-accent' : 'btn-surface'}`}
                  onClick={() => {
                    cancelPendingAdjust();
                    onSetEyedropperIntent(
                      eyedropperIntent.mode === 'create-part'
                        ? { mode: 'idle' }
                        : { mode: 'create-part' },
                    );
                  }}
                  title="在全屏放大状态下用吸管新建自定义部位"
                >
                  <Pipette size={12} />
                  <span>吸色新建</span>
                </button>
              </div>

              <div className="card-fs-group">
                <button
                  id="btn-close-card-fullscreen"
                  type="button"
                  className="btn btn-sm btn-surface"
                  onClick={closeFullscreen}
                  title="关闭全屏检视 (Esc)"
                >
                  <X size={14} />
                  <span>关闭</span>
                </button>
              </div>
            </header>

            {/* Fullscreen Zoom & Pan Canvas Stage */}
            <div
              ref={fsViewportRef}
              className={`card-fs-viewport ${isPicking ? 'picking' : isDraggingPan ? 'dragging' : ''}`}
              onPointerDown={handleFsPointerDown}
              onPointerMove={handleFsPointerMove}
              onPointerUp={handleFsPointerUp}
              onPointerCancel={handleFsPointerUp}
            >
              {isPicking && (
                <div className="card-mode-banner" style={{ maxWidth: 680, margin: '0 auto' }}>
                  <span>{eyedropperBannerText}</span>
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
                ref={fsFrameRef}
                className="card-fs-canvas-wrap"
                style={
                  {
                    transform: `translate3d(${fsPan.x}px, ${fsPan.y}px, 0) scale(${fsZoom})`,
                    '--card-zoom': fsZoom,
                  } as CSSProperties
                }
              >
                <img src={card.objectUrl} alt="色卡全屏参考图" draggable={false} />

                {/* Ignored Waste / Text / Watermark Overlays */}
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
                      <span className="card-waste-tag">
                        已屏蔽 ·{' '}
                        {ig.reason ||
                          (ig.kind === 'text' ? '字样' : ig.kind === 'border' ? '边框' : '废色')}
                      </span>
                    </div>
                  ))}

                {/* Fullscreen Long-Press-Draggable Labeled Color Markers */}
                {showPins &&
                  !isPicking &&
                  markers.map((m) => {
                    const isAdjustingThis =
                      pendingAdjust !== null &&
                      pendingAdjust.partId === m.partId &&
                      pendingAdjust.colorIndex === m.colorIndex;
                    const displayPoint = isAdjustingThis ? pendingAdjust.nextPoint : m.point;
                    const displayHex = isAdjustingThis ? pendingAdjust.nextHex : m.hex;
                    const isSel = m.partId === selectedPartId;

                    const pinTarget = {
                      partId: m.partId,
                      partIndex: m.partIndex,
                      partLabel: m.label,
                      colorIndex: m.colorIndex,
                      originalPoint: m.point,
                      originalHex: m.hex,
                    };

                    if (!showLabels) {
                      return (
                        <button
                          key={m.key}
                          type="button"
                          className={`card-pin ${isSel ? 'selected' : ''} ${isAdjustingThis ? 'adjusting' : ''}`}
                          style={{
                            left: `${displayPoint.x * 100}%`,
                            top: `${displayPoint.y * 100}%`,
                            backgroundColor: displayHex,
                            color: getContrastInk(displayHex),
                          }}
                          onContextMenu={(e) => e.preventDefault()}
                          onPointerDown={(e) => startPinLongPress(e, pinTarget, true)}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (suppressNextClickRef.current) return;
                            onSelectPart(m.partId);
                          }}
                          title={`${m.partIndex}. ${m.label}${m.roleText ? ` · ${m.roleText}` : ''} (${displayHex}) — 长按拖动调整取色`}
                        >
                          {m.partIndex}
                        </button>
                      );
                    }

                    return (
                      <button
                        key={m.key}
                        type="button"
                        className={`card-label-pin ${isSel ? 'selected' : ''} ${displayPoint.x > 0.72 ? 'flip-left' : ''} ${isAdjustingThis ? 'adjusting' : ''}`}
                        style={{
                          left: `${displayPoint.x * 100}%`,
                          top: `${displayPoint.y * 100}%`,
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                        onPointerDown={(e) => startPinLongPress(e, pinTarget, true)}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (suppressNextClickRef.current) return;
                          onSelectPart(m.partId);
                        }}
                        title={`${m.partIndex}. ${m.label}${m.roleText ? `（${m.roleText}）` : ''} · ${displayHex}（长按拖动圆圈调整颜色）`}
                      >
                        <span
                          className="card-label-pin-dot"
                          style={{
                            backgroundColor: displayHex,
                            color: getContrastInk(displayHex),
                          }}
                        >
                          {m.partIndex}
                        </span>
                        <span className="card-label-pin-text">{m.label}</span>
                        {m.roleText && (
                          <span className="card-label-pin-role">{m.roleText}</span>
                        )}
                        {m.targetLayerText && (
                          <span className="card-label-pin-target">→ {m.targetLayerText}</span>
                        )}
                      </button>
                    );
                  })}

                {/* Fullscreen Missing Color Callout Pills */}
                {showPins &&
                  !isPicking &&
                  missingColors.map((mc) => {
                    const isHi = mc.id === highlightedMissingId;
                    return (
                      <button
                        key={mc.id}
                        type="button"
                        className={`card-label-pin missing ${isHi ? 'selected' : ''} ${mc.anchor.x > 0.72 ? 'flip-left' : ''}`}
                        style={{
                          left: `${mc.anchor.x * 100}%`,
                          top: `${mc.anchor.y * 100}%`,
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPromoteMissingToPart?.(mc);
                        }}
                        title={`疑似遗漏色：${mc.suggestedLabel} (${mc.hex}) — 点击直接收录为正式部位`}
                      >
                        <span
                          className="card-label-pin-dot"
                          style={{
                            backgroundColor: mc.hex,
                            color: getContrastInk(mc.hex),
                          }}
                        >
                          !
                        </span>
                        <span className="card-label-pin-text">
                          疑似遗漏 · {mc.suggestedLabel}
                        </span>
                      </button>
                    );
                  })}
              </div>

              {/* Crisp Untransformed Magnified Eyedropper Loupe inside Fullscreen */}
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

              {/* Floating Trash Drop Zone visible while dragging a color pin in fullscreen */}
              {pendingAdjust?.isDragging && (
                <div
                  ref={trashZoneRef}
                  id="card-fs-trash-zone"
                  className={`card-fs-trash-zone ${isOverTrash ? 'armed' : ''}`}
                  aria-label="拖到此处删除该识别颜色"
                >
                  <Trash2 size={18} />
                  <span>{isOverTrash ? '松手删除这个识别颜色' : '拖到此处删除这个识别颜色'}</span>
                </div>
              )}
            </div>

            {/* Fullscreen Bottom Quick Inspector Bar OR Pending Pin Confirmation Bar */}
            <footer className="card-fs-footer">
              {pendingAdjust && !pendingAdjust.isDragging ? (
                <div style={{ width: '100%' }}>{renderAdjustConfirmBar(false)}</div>
              ) : pendingAdjust && pendingAdjust.isDragging ? (
                <div className="card-fs-inspector-main">
                  <span className="layer-tag-pill role-untagged">正在拖动取色</span>
                  <strong style={{ fontSize: 13 }}>{pendingAdjust.partLabel}</strong>
                  <span className="card-adjust-chip">
                    <span
                      className="swatch-dot"
                      style={{ backgroundColor: pendingAdjust.originalHex, width: 12, height: 12 }}
                    />
                    <span>{pendingAdjust.originalHex}</span>
                  </span>
                  <span style={{ color: 'var(--ink-muted)' }}>→</span>
                  <span className="card-adjust-chip" style={{ borderColor: 'var(--warn)' }}>
                    <span
                      className="swatch-dot"
                      style={{ backgroundColor: pendingAdjust.nextHex, width: 12, height: 12 }}
                    />
                    <span>{pendingAdjust.nextHex}</span>
                  </span>
                  <span style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                    {isOverTrash
                      ? '松手即可删除该识别颜色（支持撤回）'
                      : '松手后点「确定应用」生效，或拖到下方垃圾桶删除'}
                  </span>
                </div>
              ) : selectedPart ? (
                <>
                  {editingFsLayer && (
                    <LayerPurposeEditor
                      key={editingFsLayer.id}
                      layer={editingFsLayer}
                      existingTag={layerTags[editingFsLayer.id]}
                      className="card-fs-purpose-popover"
                      onSave={(nextTag) => {
                        onUpdateLayerTag(editingFsLayer.id, nextTag);
                        setEditingFsLayerId(null);
                      }}
                      onClear={() => {
                        onUpdateLayerTag(editingFsLayer.id, null);
                        setEditingFsLayerId(null);
                      }}
                      onCancel={() => setEditingFsLayerId(null)}
                    />
                  )}

                  <div className="card-fs-inspector-main">
                    <span
                      className="part-index"
                      style={{
                        backgroundColor:
                          selectedPart.colors[Math.floor(selectedPart.colors.length / 2)]?.hex ??
                          '#666666',
                        color: getContrastInk(
                          selectedPart.colors[Math.floor(selectedPart.colors.length / 2)]?.hex ??
                            '#666666',
                        ),
                      }}
                    >
                      {parts.findIndex((p) => p.id === selectedPart.id) + 1}
                    </span>

                    <input
                      id="input-fs-part-label"
                      type="text"
                      className="card-fs-edit-input"
                      value={selectedPart.label}
                      aria-label="颜色/部位名称"
                      placeholder="输入颜色/部位名…"
                      title="修改颜色/部位名称（支持撤回）"
                      onChange={(e) =>
                        onUpdatePart(selectedPart.id, { label: e.target.value }, '修改部位名称', {
                          coalesceKey: `part-label:${selectedPart.id}`,
                          coalesceMs: 900,
                        })
                      }
                    />

                    <select
                      id="select-fs-part-category"
                      className="card-fs-edit-select"
                      aria-label="部位功能大类"
                      title="修改功能大类（头发/身体/服饰/装饰/其他）"
                      value={selectedPart.category}
                      onChange={(e) => {
                        const nextCat = e.target.value as PartCategory;
                        const nextSub = CATEGORY_METADATA[nextCat].subParts[0];
                        onUpdatePart(
                          selectedPart.id,
                          { category: nextCat, subPart: nextSub },
                          '修改部位功能分类',
                        );
                      }}
                    >
                      {PART_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {CATEGORY_METADATA[cat].label}
                        </option>
                      ))}
                    </select>

                    <select
                      id="select-fs-part-subpart"
                      className="card-fs-edit-select"
                      aria-label="细分功能部位"
                      title="修改细分部位"
                      value={selectedPart.subPart}
                      onChange={(e) =>
                        onUpdatePart(selectedPart.id, { subPart: e.target.value }, '修改细分部位')
                      }
                    >
                      {!CATEGORY_METADATA[selectedPart.category].subParts.includes(
                        selectedPart.subPart,
                      ) && <option value={selectedPart.subPart}>{selectedPart.subPart}</option>}
                      {CATEGORY_METADATA[selectedPart.category].subParts.map((sp) => (
                        <option key={sp} value={sp}>
                          {sp}
                        </option>
                      ))}
                    </select>

                    <select
                      id="select-fs-part-layer"
                      className="card-fs-edit-select"
                      aria-label="绑定 PSD 图层"
                      title="选择或更换绑定的 PSD 图层（同时显示图层名与识别用途）"
                      value={selectedPart.mappedLayerIds[0] ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditingFsLayerId(null);
                        onUpdatePart(
                          selectedPart.id,
                          { mappedLayerIds: val ? [val] : [] },
                          '更改 PSD 图层绑定',
                        );
                      }}
                    >
                      <option value="">
                        {paintablePsdLayers.length === 0 ? '未导入 PSD 图层' : '未绑定 PSD 图层…'}
                      </option>
                      {paintablePsdLayers.map((layer) => (
                        <option key={layer.id} value={layer.id}>
                          {formatLayerNameWithPurpose(layer, layerTags[layer.id], { usePath: true })}
                        </option>
                      ))}
                    </select>

                    {boundLayer && (
                      <button
                        id="btn-fs-edit-layer-purpose"
                        type="button"
                        className={`btn btn-sm ${editingFsLayer?.id === boundLayer.id ? 'btn-accent' : 'btn-surface'}`}
                        onClick={() =>
                          setEditingFsLayerId((cur) =>
                            cur === boundLayer.id ? null : boundLayer.id,
                          )
                        }
                        title={`手动修改 PSD 图层「${boundLayer.name}」的识别用途（如果识别有误）`}
                      >
                        <SlidersHorizontal size={12} />
                        <span>改图层用途</span>
                      </button>
                    )}

                    <div className="swatch-row">
                      {selectedPart.colors.map((c, idx) => (
                        <span key={`${c.hex}_${idx}`} className="swatch-chip">
                          <span className="swatch-dot" style={{ backgroundColor: c.hex }} />
                          <span>{c.hex}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-accent"
                    onClick={() => {
                      cancelPendingAdjust();
                      setEditingFsLayerId(null);
                      onSetEyedropperIntent({
                        mode: 'add-to-part',
                        partId: selectedPart.id,
                        label: selectedPart.label,
                      });
                    }}
                    title="在当前放大视图中为该部位补采一个颜色"
                  >
                    <Plus size={12} />
                    <span>补采到此部位</span>
                  </button>
                </>
              ) : (
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  长按任意色卡标点拖动即可微调颜色 · 滚轮/双指缩放（50%–500%），拖动平移。
                </span>
              )}
            </footer>
          </div>,
          document.body,
        )
      : null;

  // Fully collapsed state: single clean expand button leaving maximum space for PalettePanel!
  if (collapsed && !fullscreenOpen) {
    return (
      <>
        <div className="card-collapsed-bar">
          <button
            id="btn-card-expand"
            type="button"
            className="card-expand-btn"
            onClick={onToggleCollapsed}
            title="展开色卡参考图"
          >
            <ChevronDown size={13} />
            <span>展开色卡参考图</span>
          </button>
        </div>
        {fullscreenModal}
      </>
    );
  }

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
            onClick={() => {
              cancelPendingAdjust();
              onSetEyedropperIntent(
                eyedropperIntent.mode === 'create-part'
                  ? { mode: 'idle' }
                  : { mode: 'create-part' },
              );
            }}
            title="吸管点选色卡新建自定义部位（支持 Apple Pencil / 手指拖动放大镜）"
          >
            <Pipette size={12} />
            <span>吸色</span>
          </button>
          <button
            id="btn-card-fullscreen"
            type="button"
            className="btn btn-sm btn-surface"
            style={{ height: 24, padding: '0 7px', fontSize: 11 }}
            disabled={!card}
            onClick={openFullscreen}
            title="全屏放大色卡，支持缩放、标点用途标签与长按拖动调色"
          >
            <Maximize2 size={12} />
            <span>全屏</span>
          </button>
          <button
            id="btn-card-collapse"
            type="button"
            className="btn btn-icon-sm btn-ghost"
            onClick={() => {
              cancelPendingAdjust();
              onToggleCollapsed();
            }}
            title="完全收起色卡，留出空间给下方调色盘"
          >
            <ChevronUp size={14} />
          </button>
        </div>
      </div>

      <div
        className="color-card-stage"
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
              支持简笔画小人色卡与带边框标注色块表，自动屏蔽备注字样与边框废色
            </span>
          </button>
        ) : (
          <>
            {isPicking && !fullscreenOpen && (
              <div className="card-mode-banner">
                <span>{eyedropperBannerText}</span>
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

            {!fullscreenOpen && renderAdjustConfirmBar(true)}

            <div
              ref={frameRef}
              className="card-image-frame"
              style={{ cursor: isPicking ? 'crosshair' : 'zoom-in' }}
              onDoubleClick={() => {
                if (!isPicking && !pendingAdjust) openFullscreen();
              }}
              onPointerDown={handleCompactPointerDown}
              onPointerMove={handleCompactPointerMove}
              onPointerUp={handleCompactPointerUp}
              onPointerCancel={() => setLoupe(null)}
              title={isPicking ? undefined : '双击全屏放大查看色卡 · 长按数字圆点拖动可调色'}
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
                    <span className="card-waste-tag">
                      已屏蔽 · {ig.kind === 'text' ? '字样' : ig.kind === 'border' ? '边框' : '废色'}
                    </span>
                  </div>
                ))}

              {/* Compact Numbered Pins (supports long-press drag adjustment!) */}
              {showPins &&
                !isPicking &&
                parts.map((part, idx) => {
                  const midIdx = Math.floor(part.colors.length / 2);
                  const mainHex = part.colors[midIdx]?.hex ?? '#888888';
                  const isAdjustingThis =
                    pendingAdjust !== null && pendingAdjust.partId === part.id;
                  const displayPoint = isAdjustingThis ? pendingAdjust.nextPoint : part.anchor;
                  const displayHex = isAdjustingThis ? pendingAdjust.nextHex : mainHex;
                  const isSel = part.id === selectedPartId;

                  return (
                    <button
                      key={part.id}
                      type="button"
                      className={`card-pin ${isSel ? 'selected' : ''} ${isAdjustingThis ? 'adjusting' : ''}`}
                      style={{
                        left: `${displayPoint.x * 100}%`,
                        top: `${displayPoint.y * 100}%`,
                        backgroundColor: displayHex,
                        color: getContrastInk(displayHex),
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                      onPointerDown={(e) =>
                        startPinLongPress(
                          e,
                          {
                            partId: part.id,
                            partIndex: idx + 1,
                            partLabel: part.label,
                            colorIndex: midIdx,
                            originalPoint: part.anchor,
                            originalHex: mainHex,
                          },
                          false,
                        )
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (suppressNextClickRef.current) return;
                        onSelectPart(part.id);
                      }}
                      title={`${idx + 1}. ${part.label} (${displayHex}) — 长按拖动圆圈调整颜色`}
                    >
                      <span>{idx + 1}</span>
                      {isSel && <span className="card-pin-mini-caption">{part.label}</span>}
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

              {/* Magnified Pixel Eyedropper Loupe (sidebar preview) */}
              {!fullscreenOpen && loupe && (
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
            </div>
          </>
        )}
      </div>

      {fullscreenModal}
    </>
  );
}
