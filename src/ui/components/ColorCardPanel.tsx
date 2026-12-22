import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Focus,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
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
import { getColorDotKey, resolveDotDisplayLabel } from '../../core/color/dotLabels.ts';
import { getContrastInk } from '../../core/color/oklab.ts';
import { samplePixelPatch } from '../../core/color/sampler.ts';
import { collectDynamicSubPartSuggestions } from '../../core/psd/dynamicPurposes.ts';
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
  type SampledColor,
} from '../../core/types.ts';
import type { EditOptions } from '../../state/useStudioHistory.ts';
import { LayerPurposeEditor, type LayerPurposeSaveMeta } from './LayerPurposeEditor.tsx';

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
  readonly globalNotes?: string;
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
  readonly onChangeGlobalNotes?: (notes: string) => void;
  readonly onDeletePart?: (partId: string) => void;
  readonly onUpdateLayerTag: (
    layerId: string,
    next: LayerSemanticTag | null,
    meta?: LayerPurposeSaveMeta,
  ) => void;
  readonly onCommitPinColorAdjustment: (adjustment: PinColorAdjustmentInput) => void;
  readonly onDeletePinColor: (deletion: PinColorDeletionInput) => void;
  readonly onPromoteMissingToPart?: (cluster: MissingColorCluster) => void;
  readonly onRescueWasteRegion?: (region: IgnoredRegion) => void;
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
  readonly dotKey: string;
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
 * Expands each recognized ColorPart into spatially distinct color markers
 * (keeping each marker's exact `colorIndex` and free-text `c.label`) so multi-swatch parts
 * display accurate labels and can be toggled individually via the fullscreen eye inspector.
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
      readonly color: SampledColor;
      readonly point: NormalizedPoint;
      readonly hex: string;
    }> = [];

    part.colors.forEach((c, colorIndex) => {
      if (!c.point) return;
      const tooClose = distinctPoints.some(
        (existing) =>
          Math.hypot(existing.point.x - c.point!.x, existing.point.y - c.point!.y) < 0.015,
      );
      if (!tooClose) {
        distinctPoints.push({
          colorIndex,
          color: c,
          point: c.point,
          hex: c.hex,
        });
      }
    });

    if (distinctPoints.length === 0) {
      const midIdx = Math.floor(part.colors.length / 2);
      const mainColor = part.colors[midIdx];
      const mainHex = mainColor?.hex ?? '#888888';
      markers.push({
        key: `${part.id}_anchor`,
        dotKey: getColorDotKey(part.id, midIdx),
        partId: part.id,
        partIndex,
        colorIndex: midIdx,
        label: part.label,
        roleText: mainColor?.label?.trim() || null,
        targetLayerText,
        hex: mainHex,
        point: part.anchor,
      });
      return;
    }

    if (distinctPoints.length === 1) {
      const only = distinctPoints[0];
      const explicitLabel = only.color.label?.trim();
      markers.push({
        key: `${part.id}_c${only.colorIndex}`,
        dotKey: getColorDotKey(part.id, only.colorIndex),
        partId: part.id,
        partIndex,
        colorIndex: only.colorIndex,
        label: part.label,
        roleText: explicitLabel && explicitLabel !== part.label ? explicitLabel : null,
        targetLayerText,
        hex: only.hex,
        point: only.point,
      });
      return;
    }

    // Multiple spatially distinct sampled colors: keep natural/spatial order (left-to-right if unlabeled)
    const hasAnyExplicitLabel = distinctPoints.some((item) => Boolean(item.color.label?.trim()));
    const ordered = hasAnyExplicitLabel
      ? distinctPoints
      : [...distinctPoints].sort((a, b) =>
          Math.abs(a.point.y - b.point.y) > 0.04
            ? a.point.y - b.point.y
            : a.point.x - b.point.x,
        );

    ordered.forEach((item, slotIdx) => {
      const roleText = resolveDotDisplayLabel(part, item.color, slotIdx, ordered.length);
      markers.push({
        key: `${part.id}_c${item.colorIndex}`,
        dotKey: getColorDotKey(part.id, item.colorIndex),
        partId: part.id,
        partIndex,
        colorIndex: item.colorIndex,
        label: part.label,
        roleText,
        targetLayerText: slotIdx === 0 ? targetLayerText : null,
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
  globalNotes = '',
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
  onChangeGlobalNotes,
  onDeletePart,
  onUpdateLayerTag,
  onCommitPinColorAdjustment,
  onDeletePinColor,
  onPromoteMissingToPart,
  onRescueWasteRegion,
  onSampleComplete,
  onImportCardFile,
}: ColorCardPanelProps) {
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [fsSidebarOpen, setFsSidebarOpen] = useState(true);
  const [showPins, setShowPins] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showWaste, setShowWaste] = useState(true);
  const [hiddenDotKeys, setHiddenDotKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [hiddenMissingIds, setHiddenMissingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [hiddenWasteIds, setHiddenWasteIds] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedDotKey, setFocusedDotKey] = useState<string | null>(null);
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

  // Per-dot, per-part, per-missing, and per-waste visibility helpers
  const isDotVisible = (dotKey: string): boolean => showPins && !hiddenDotKeys.has(dotKey);

  const getPartDotKeys = (part: ColorPart): string[] => {
    if (part.colors.length === 0) return [getColorDotKey(part.id, 0)];
    return part.colors.map((_, idx) => getColorDotKey(part.id, idx));
  };

  const isPartAnyDotVisible = (part: ColorPart): boolean =>
    showPins && getPartDotKeys(part).some((k) => !hiddenDotKeys.has(k));

  const visibleMarkersCount = showPins
    ? markers.filter((m) => !hiddenDotKeys.has(m.dotKey)).length
    : 0;

  const isAllDotsVisible =
    showPins &&
    markers.every((m) => !hiddenDotKeys.has(m.dotKey)) &&
    missingColors.every((mc) => !hiddenMissingIds.has(mc.id));

  const handleShowAllPins = () => {
    setShowPins(true);
    setHiddenDotKeys(new Set());
    setHiddenMissingIds(new Set());
  };

  const handleHideAllPins = () => {
    setShowPins(false);
  };

  const toggleDotVisibility = (partId: string, colorIndex: number) => {
    const targetKey = getColorDotKey(partId, colorIndex);
    if (!showPins) {
      // Coming from "全部隐藏": reveal just this single dot cleanly!
      const nextHidden = new Set<string>();
      for (const m of markers) {
        if (m.dotKey !== targetKey) nextHidden.add(m.dotKey);
      }
      setShowPins(true);
      setHiddenDotKeys(nextHidden);
      return;
    }
    setHiddenDotKeys((prev) => {
      const next = new Set(prev);
      if (next.has(targetKey)) {
        next.delete(targetKey);
      } else {
        next.add(targetKey);
      }
      return next;
    });
  };

  const togglePartVisibility = (part: ColorPart) => {
    const keys = getPartDotKeys(part);
    const currentlyVisible = isPartAnyDotVisible(part);
    if (!showPins) {
      // Coming from "全部隐藏": reveal just this part!
      const partKeySet = new Set(keys);
      const nextHidden = new Set<string>();
      for (const m of markers) {
        if (!partKeySet.has(m.dotKey)) nextHidden.add(m.dotKey);
      }
      setShowPins(true);
      setHiddenDotKeys(nextHidden);
      return;
    }
    setHiddenDotKeys((prev) => {
      const next = new Set(prev);
      if (currentlyVisible) {
        for (const k of keys) next.add(k);
      } else {
        for (const k of keys) next.delete(k);
      }
      return next;
    });
  };

  const soloPartVisibility = (part: ColorPart) => {
    const partKeySet = new Set(getPartDotKeys(part));
    const otherKeys = markers
      .map((m) => m.dotKey)
      .filter((k) => !partKeySet.has(k));
    const alreadySoloed =
      showPins &&
      otherKeys.length > 0 &&
      otherKeys.every((k) => hiddenDotKeys.has(k)) &&
      [...partKeySet].some((k) => !hiddenDotKeys.has(k));

    if (alreadySoloed) {
      handleShowAllPins();
      return;
    }
    setShowPins(true);
    setHiddenDotKeys(new Set(otherKeys));
    setHiddenMissingIds(new Set(missingColors.map((mc) => mc.id)));
    onSelectPart(part.id);
  };

  const toggleMissingVisibility = (missingId: string) => {
    if (!showPins) {
      setShowPins(true);
      setHiddenDotKeys(new Set(markers.map((m) => m.dotKey)));
      setHiddenMissingIds(new Set(missingColors.filter((m) => m.id !== missingId).map((m) => m.id)));
      return;
    }
    setHiddenMissingIds((prev) => {
      const next = new Set(prev);
      if (next.has(missingId)) next.delete(missingId);
      else next.add(missingId);
      return next;
    });
  };

  const toggleWasteItemVisibility = (wasteId: string) => {
    if (!showWaste) {
      setShowWaste(true);
      setHiddenWasteIds(new Set(ignoredRegions.filter((ig) => ig.id !== wasteId).map((ig) => ig.id)));
      return;
    }
    setHiddenWasteIds((prev) => {
      const next = new Set(prev);
      if (next.has(wasteId)) next.delete(wasteId);
      else next.add(wasteId);
      return next;
    });
  };

  const handleUpdateDotLabel = (part: ColorPart, colorIndex: number, nextLabel: string) => {
    const trimmed = nextLabel;
    const nextColors = part.colors.map((c, idx) =>
      idx === colorIndex
        ? {
            ...c,
            label: trimmed.length > 0 ? trimmed : undefined,
          }
        : c,
    );
    onUpdatePart(part.id, { colors: nextColors }, `修改「${part.label}」色点标签`, {
      coalesceKey: `dot-label:${part.id}:${colorIndex}`,
      coalesceMs: 900,
    });
  };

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
            {/* Fullscreen Top Toolbar (Clean: Zoom + Eyedropper + Sidebar Toggle + Close) */}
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
                  id="btn-fs-toggle-sidebar"
                  type="button"
                  className={`btn btn-sm ${fsSidebarOpen ? 'btn-active' : 'btn-surface'}`}
                  onClick={() => setFsSidebarOpen((v) => !v)}
                  title={fsSidebarOpen ? '收起右侧色点与用途栏' : '展开右侧色点与用途栏'}
                >
                  {fsSidebarOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
                  <span>色点栏</span>
                </button>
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

            {/* Fullscreen 2-Column Body: Zoomable Card Stage (Left) + Layer-Style Swatch Inspector (Right) */}
            <div className="card-fs-body">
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

                  {/* Ignored Waste / Text / Watermark Overlays (respects both global & per-item eye toggles) */}
                  {showWaste &&
                    ignoredRegions
                      .filter((ig) => !hiddenWasteIds.has(ig.id))
                      .map((ig) => (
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

                  {/* Fullscreen Long-Press-Draggable Labeled Color Markers (filtered by per-dot eye toggles) */}
                  {showPins &&
                    !isPicking &&
                    markers
                      .filter((m) => !hiddenDotKeys.has(m.dotKey))
                      .map((m) => {
                        const isAdjustingThis =
                          pendingAdjust !== null &&
                          pendingAdjust.partId === m.partId &&
                          pendingAdjust.colorIndex === m.colorIndex;
                        const displayPoint = isAdjustingThis ? pendingAdjust.nextPoint : m.point;
                        const displayHex = isAdjustingThis ? pendingAdjust.nextHex : m.hex;
                        const isSel = m.partId === selectedPartId;
                        const isFocusedDot = m.dotKey === focusedDotKey;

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
                              data-fs-marker-key={m.dotKey}
                              className={`card-pin ${isSel ? 'selected' : ''} ${isFocusedDot ? 'focused-dot' : ''} ${isAdjustingThis ? 'adjusting' : ''}`}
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
                                setFocusedDotKey(m.dotKey);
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
                            data-fs-marker-key={m.dotKey}
                            className={`card-label-pin ${isSel ? 'selected' : ''} ${isFocusedDot ? 'focused-dot' : ''} ${displayPoint.x > 0.72 ? 'flip-left' : ''} ${isAdjustingThis ? 'adjusting' : ''}`}
                            style={{
                              left: `${displayPoint.x * 100}%`,
                              top: `${displayPoint.y * 100}%`,
                            }}
                            onContextMenu={(e) => e.preventDefault()}
                            onPointerDown={(e) => startPinLongPress(e, pinTarget, true)}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (suppressNextClickRef.current) return;
                              setFocusedDotKey(m.dotKey);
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

                  {/* Fullscreen Missing Color Callout Pills (respects individual eye toggle) */}
                  {showPins &&
                    !isPicking &&
                    missingColors
                      .filter((mc) => !hiddenMissingIds.has(mc.id))
                      .map((mc) => {
                        const isHi = mc.id === highlightedMissingId;
                        return (
                          <button
                            key={mc.id}
                            type="button"
                            data-fs-missing-id={mc.id}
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

                {/* Floating Drag-Adjust Status / Confirmation Dock inside Canvas Viewport */}
                {pendingAdjust && (
                  <div className="card-fs-adjust-dock">
                    {!pendingAdjust.isDragging ? (
                      renderAdjustConfirmBar(false)
                    ) : (
                      <div className="card-adjust-bar">
                        <div className="card-adjust-compare">
                          <span className="layer-tag-pill role-untagged">正在拖动取色</span>
                          <strong style={{ fontSize: 12.5 }}>{pendingAdjust.partLabel}</strong>
                          <span className="card-adjust-chip">
                            <span
                              className="swatch-dot"
                              style={{
                                backgroundColor: pendingAdjust.originalHex,
                                width: 12,
                                height: 12,
                              }}
                            />
                            <span>{pendingAdjust.originalHex}</span>
                          </span>
                          <span style={{ color: 'var(--ink-muted)' }}>→</span>
                          <span className="card-adjust-chip" style={{ borderColor: 'var(--warn)' }}>
                            <span
                              className="swatch-dot"
                              style={{
                                backgroundColor: pendingAdjust.nextHex,
                                width: 12,
                                height: 12,
                              }}
                            />
                            <span>{pendingAdjust.nextHex}</span>
                          </span>
                          <span style={{ fontSize: 11, color: 'var(--ink-secondary)' }}>
                            {isOverTrash
                              ? '松手删除该识别颜色'
                              : '松手后点「确定应用」，或拖到下方垃圾桶删除'}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Subtle bottom-left gesture hint when idle */}
                {!pendingAdjust && !isPicking && (
                  <div className="card-fs-hint-pill">
                    长按色点拖动调色 · 滚轮/双指缩放 · 右侧可逐点开关小眼睛
                  </div>
                )}
              </div>

              {/* Right-Side Layer-Style Swatch, Visibility & Purpose Inspector Panel */}
              {fsSidebarOpen && (
                <aside
                  id="card-fs-sidebar"
                  className="card-fs-sidebar"
                  aria-label="全屏色点、可见性与用途管理栏"
                >
                  {/* Sidebar Master Header with Moved Visibility Controls */}
                  <div className="card-fs-sidebar-header">
                    <div className="card-fs-sidebar-title-row">
                      <strong style={{ fontSize: 12.5, color: 'var(--ink-primary)' }}>
                        色点与用途列表
                      </strong>
                      <span className="pane-meta">
                        显示 {visibleMarkersCount}/{markers.length} 点
                      </span>
                    </div>

                    <div className="card-fs-sidebar-controls">
                      <button
                        id="btn-fs-show-all"
                        type="button"
                        className={`btn btn-sm ${isAllDotsVisible ? 'btn-active' : 'btn-surface'}`}
                        onClick={handleShowAllPins}
                        title="在色卡图上显示全部颜色标点"
                      >
                        <Eye size={12} />
                        <span>全部显示</span>
                      </button>

                      <button
                        id="btn-fs-hide-all"
                        type="button"
                        className={`btn btn-sm ${!showPins ? 'btn-active' : 'btn-surface'}`}
                        onClick={handleHideAllPins}
                        title="暂时隐藏色卡图上所有颜色标点，方便查看原图"
                      >
                        <EyeOff size={12} />
                        <span>全部隐藏</span>
                      </button>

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
                        title="切换画布标点显示模式：完整用途胶囊 / 简洁数字圆点"
                      >
                        <Tag size={12} />
                        <span>标签</span>
                      </button>

                      <button
                        id="btn-fs-toggle-waste"
                        type="button"
                        className={`btn btn-sm ${showWaste ? 'btn-active' : 'btn-surface'}`}
                        onClick={() => setShowWaste((v) => !v)}
                        title="显示/隐藏已屏蔽的废色/文字/水印区"
                      >
                        <span>废色 ({ignoredRegions.length})</span>
                      </button>
                    </div>
                  </div>

                  {/* Scrollable Inspector List */}
                  <div className="card-fs-sidebar-list">
                    {/* Global Notes from Color Card (e.g. 衣服和配饰可互通 / 右边为阴影部分) */}
                    {(globalNotes || onChangeGlobalNotes) && (
                      <div className="card-fs-notes-box">
                        <div className="card-fs-section-label">
                          <span>色卡整体备注</span>
                        </div>
                        <textarea
                          rows={2}
                          className="card-fs-notes-textarea"
                          value={globalNotes}
                          placeholder="自动提取或手动补充整张色卡备注（如：衣服和配饰可互通）…"
                          onChange={(e) => onChangeGlobalNotes?.(e.target.value)}
                        />
                      </div>
                    )}

                    {/* Recognized Parts & Per-Color Dots (Layer-Panel Style) */}
                    {parts.length === 0 ? (
                      <div className="callout" style={{ textAlign: 'center', margin: '4px 0' }}>
                        尚无识别部位；点上方「吸色新建」或先运行「智能识色配对」。
                      </div>
                    ) : (
                      <div className="card-fs-part-list">
                        {parts.map((part, idx) => {
                          const partNo = idx + 1;
                          const isSel = part.id === selectedPartId;
                          const partVisible = isPartAnyDotVisible(part);
                          const mainHex =
                            part.colors[Math.floor(part.colors.length / 2)]?.hex ?? '#666666';
                          const mappedText = resolveMappedLayerText(part, psdLayers, layerTags);
                          const datalistId = `fs-subpart-list-${part.category}`;

                          return (
                            <div
                              key={part.id}
                              data-fs-part-id={part.id}
                              className={`card-fs-part-card ${isSel ? 'selected' : ''} ${!partVisible ? 'dimmed' : ''}`}
                              onClick={() => {
                                onSelectPart(part.id);
                                setEditingFsLayerId(null);
                              }}
                            >
                              {/* Part Header Row */}
                              <div className="card-fs-part-head">
                                <button
                                  type="button"
                                  data-part-eye={part.id}
                                  className="layer-vis-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    togglePartVisibility(part);
                                  }}
                                  aria-label={
                                    partVisible
                                      ? `隐藏「${part.label}」全部标点`
                                      : `显示「${part.label}」全部标点`
                                  }
                                  title={
                                    partVisible
                                      ? `隐藏「${part.label}」在色卡上的全部色点`
                                      : `显示「${part.label}」在色卡上的全部色点`
                                  }
                                >
                                  {partVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                                </button>

                                <span
                                  className="part-index"
                                  style={{
                                    backgroundColor: mainHex,
                                    color: getContrastInk(mainHex),
                                    width: 18,
                                    height: 18,
                                    fontSize: 10,
                                  }}
                                >
                                  {partNo}
                                </span>

                                <div className="card-fs-part-meta">
                                  <div className="card-fs-part-title-line">
                                    <span className="card-fs-part-name">{part.label}</span>
                                    <span className="card-fs-subpart-badge">
                                      {CATEGORY_METADATA[part.category].label} · {part.subPart}
                                    </span>
                                  </div>
                                  {mappedText && (
                                    <div className="card-fs-bound-hint" title={mappedText}>
                                      → {mappedText}
                                    </div>
                                  )}
                                  {part.notes && !isSel && (
                                    <div className="card-fs-note-preview">{part.notes}</div>
                                  )}
                                </div>

                                <button
                                  type="button"
                                  data-part-solo={part.id}
                                  className="card-fs-mini-btn"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    soloPartVisibility(part);
                                  }}
                                  title="只看此部位标点（再次点击恢复全部显示）"
                                >
                                  <Focus size={11} />
                                </button>

                                {onDeletePart && (
                                  <button
                                    type="button"
                                    className="card-fs-mini-btn danger"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onDeletePart(part.id);
                                    }}
                                    title={`删除部位「${part.label}」（可撤回）`}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                )}
                              </div>

                              {/* Nested Individual Color Dot Rows (each has its own Eye + Free-Text Label + Hex) */}
                              <div className="card-fs-dots-list">
                                {part.colors.map((c, colorIndex) => {
                                  const dotKey = getColorDotKey(part.id, colorIndex);
                                  const dotVisible = isDotVisible(dotKey);
                                  const isFocused = focusedDotKey === dotKey;
                                  const fallbackLabel =
                                    resolveDotDisplayLabel(
                                      part,
                                      c,
                                      colorIndex,
                                      part.colors.length,
                                    ) ?? `色${colorIndex + 1}`;

                                  return (
                                    <div
                                      key={`${dotKey}_${c.hex}`}
                                      className={`card-fs-dot-row ${isFocused ? 'focused' : ''} ${!dotVisible ? 'dimmed' : ''}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setFocusedDotKey(dotKey);
                                        onSelectPart(part.id);
                                      }}
                                    >
                                      <button
                                        type="button"
                                        data-dot-eye={dotKey}
                                        className="layer-vis-btn card-fs-dot-eye"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleDotVisibility(part.id, colorIndex);
                                        }}
                                        aria-label={
                                          dotVisible
                                            ? `隐藏色点 ${c.label || fallbackLabel}`
                                            : `显示色点 ${c.label || fallbackLabel}`
                                        }
                                        title={
                                          dotVisible
                                            ? '隐藏此单个色点'
                                            : '显示此单个色点'
                                        }
                                      >
                                        {dotVisible ? <Eye size={12} /> : <EyeOff size={12} />}
                                      </button>

                                      <span
                                        className="swatch-dot"
                                        style={{
                                          backgroundColor: c.hex,
                                          width: 14,
                                          height: 14,
                                        }}
                                      />

                                      <input
                                        type="text"
                                        className="card-fs-dot-label-input"
                                        aria-label={`${part.label}第${colorIndex + 1}个色点用途`}
                                        value={c.label ?? ''}
                                        placeholder={fallbackLabel}
                                        title="自由输入该色点说明（如：底色 / 阴影1 / 上 / 中 / 下 / 眼尾 / 眼角），不写死分类"
                                        onClick={(e) => e.stopPropagation()}
                                        onChange={(e) =>
                                          handleUpdateDotLabel(part, colorIndex, e.target.value)
                                        }
                                      />

                                      <span className="card-fs-dot-hex">{c.hex}</span>

                                      <button
                                        type="button"
                                        className="card-fs-mini-btn danger"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onDeletePinColor({ partId: part.id, colorIndex });
                                        }}
                                        title={`删除色点 ${c.hex}（可撤回）`}
                                      >
                                        <X size={11} />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>

                              {/* Inline Selected Part Full Editor (Name, Category, Free-Text SubPart, Notes, PSD Layer) */}
                              {isSel && (
                                <div
                                  className="card-fs-part-editor"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="card-fs-editor-row">
                                    <label className="card-fs-editor-field" style={{ flex: 1.2 }}>
                                      <span>部位名称</span>
                                      <input
                                        id="input-fs-part-label"
                                        type="text"
                                        className="card-fs-edit-input"
                                        style={{ width: '100%' }}
                                        value={part.label}
                                        placeholder="输入颜色/部位名…"
                                        onChange={(e) =>
                                          onUpdatePart(
                                            part.id,
                                            { label: e.target.value },
                                            '修改部位名称',
                                            {
                                              coalesceKey: `part-label:${part.id}`,
                                              coalesceMs: 900,
                                            },
                                          )
                                        }
                                      />
                                    </label>

                                    <label className="card-fs-editor-field" style={{ flex: 0.9 }}>
                                      <span>功能大类</span>
                                      <select
                                        id="select-fs-part-category"
                                        className="card-fs-edit-select"
                                        style={{ width: '100%' }}
                                        value={part.category}
                                        onChange={(e) => {
                                          const nextCat = e.target.value as PartCategory;
                                          onUpdatePart(
                                            part.id,
                                            { category: nextCat },
                                            '修改部位功能大类',
                                          );
                                        }}
                                      >
                                        {PART_CATEGORIES.map((cat) => (
                                          <option key={cat} value={cat}>
                                            {CATEGORY_METADATA[cat].label}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  </div>

                                  <div className="card-fs-editor-row">
                                    <label className="card-fs-editor-field" style={{ flex: 1 }}>
                                      <span>细分用途（可自由输入，不限固定选项）</span>
                                      <input
                                        id="input-fs-part-subpart"
                                        type="text"
                                        list={datalistId}
                                        className="card-fs-edit-input"
                                        style={{ width: '100%', fontWeight: 500 }}
                                        value={part.subPart}
                                        placeholder="例如：从上到下 / 眼尾与眼角 / 睫毛 / 底色与阴影…"
                                        onChange={(e) =>
                                          onUpdatePart(
                                            part.id,
                                            { subPart: e.target.value },
                                            '修改细分部位',
                                            {
                                              coalesceKey: `part-subpart:${part.id}`,
                                              coalesceMs: 900,
                                            },
                                          )
                                        }
                                      />
                                      <datalist id={datalistId}>
                                        {collectDynamicSubPartSuggestions(parts, part.category).map(
                                          (sp) => (
                                            <option key={sp} value={sp} />
                                          ),
                                        )}
                                      </datalist>
                                    </label>
                                  </div>

                                  <div className="card-fs-editor-row">
                                    <label className="card-fs-editor-field" style={{ flex: 1 }}>
                                      <span>部位备注</span>
                                      <input
                                        id="input-fs-part-notes"
                                        type="text"
                                        className="part-note-input"
                                        value={part.notes}
                                        placeholder="如：从上到下、底色+阴影1+阴影2、左眼尾右眼角…"
                                        onChange={(e) =>
                                          onUpdatePart(
                                            part.id,
                                            { notes: e.target.value },
                                            '编辑部位备注',
                                            {
                                              coalesceKey: `part-note:${part.id}`,
                                              coalesceMs: 900,
                                            },
                                          )
                                        }
                                      />
                                    </label>
                                  </div>

                                  <div className="card-fs-editor-row">
                                    <label className="card-fs-editor-field" style={{ flex: 1 }}>
                                      <span>绑定 PSD 图层</span>
                                      <select
                                        id="select-fs-part-layer"
                                        className="card-fs-edit-select"
                                        style={{ width: '100%' }}
                                        value={part.mappedLayerIds[0] ?? ''}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setEditingFsLayerId(null);
                                          onUpdatePart(
                                            part.id,
                                            { mappedLayerIds: val ? [val] : [] },
                                            '更改 PSD 图层绑定',
                                          );
                                        }}
                                      >
                                        <option value="">
                                          {paintablePsdLayers.length === 0
                                            ? '未导入 PSD 图层'
                                            : '未绑定 PSD 图层…'}
                                        </option>
                                        {paintablePsdLayers.map((layer) => (
                                          <option key={layer.id} value={layer.id}>
                                            {formatLayerNameWithPurpose(layer, layerTags[layer.id], {
                                              usePath: true,
                                            })}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  </div>

                                  <div className="card-fs-editor-actions">
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-accent"
                                      onClick={() => {
                                        cancelPendingAdjust();
                                        setEditingFsLayerId(null);
                                        onSetEyedropperIntent({
                                          mode: 'add-to-part',
                                          partId: part.id,
                                          label: part.label,
                                        });
                                      }}
                                      title="在色卡图上为该部位补采一个颜色"
                                    >
                                      <Plus size={12} />
                                      <span>补采到此部位</span>
                                    </button>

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
                                        title={`手动修改 PSD 图层「${boundLayer.name}」的识别用途`}
                                      >
                                        <SlidersHorizontal size={12} />
                                        <span>改图层用途</span>
                                      </button>
                                    )}
                                  </div>

                                  {editingFsLayer && (
                                    <LayerPurposeEditor
                                      key={editingFsLayer.id}
                                      layer={editingFsLayer}
                                      existingTag={layerTags[editingFsLayer.id]}
                                      colorParts={parts}
                                      onSave={(nextTag, meta) => {
                                        onUpdateLayerTag(editingFsLayer.id, nextTag, meta);
                                        setEditingFsLayerId(null);
                                      }}
                                      onClear={() => {
                                        onUpdateLayerTag(editingFsLayer.id, null);
                                        setEditingFsLayerId(null);
                                      }}
                                      onCancel={() => setEditingFsLayerId(null)}
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Missing Colors Guard Section (with individual Eye toggle + Promote) */}
                    {missingColors.length > 0 && (
                      <div className="card-fs-sub-section">
                        <div className="card-fs-section-label warn">
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <AlertTriangle size={12} />
                            疑似遗漏色 ({missingColors.length})
                          </span>
                        </div>
                        {missingColors.map((mc) => {
                          const vis = showPins && !hiddenMissingIds.has(mc.id);
                          return (
                            <div
                              key={mc.id}
                              className={`card-fs-dot-row ${!vis ? 'dimmed' : ''}`}
                            >
                              <button
                                type="button"
                                data-missing-eye={mc.id}
                                className="layer-vis-btn card-fs-dot-eye"
                                onClick={() => toggleMissingVisibility(mc.id)}
                                title={vis ? '隐藏该遗漏色提示' : '显示该遗漏色提示'}
                              >
                                {vis ? <Eye size={12} /> : <EyeOff size={12} />}
                              </button>
                              <span
                                className="swatch-dot"
                                style={{ backgroundColor: mc.hex, width: 14, height: 14 }}
                              />
                              <span className="card-fs-aux-name">{mc.suggestedLabel}</span>
                              <span className="card-fs-dot-hex">{mc.hex}</span>
                              {onPromoteMissingToPart && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-surface"
                                  style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                                  onClick={() => onPromoteMissingToPart(mc)}
                                >
                                  收录
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Ignored / Waste Regions Section (with individual Eye toggle + Rescue) */}
                    {ignoredRegions.length > 0 && (
                      <div className="card-fs-sub-section">
                        <div className="card-fs-section-label">
                          <span>已屏蔽废色/文字区 ({ignoredRegions.length})</span>
                        </div>
                        {ignoredRegions.map((ig) => {
                          const vis = showWaste && !hiddenWasteIds.has(ig.id);
                          return (
                            <div
                              key={ig.id}
                              className={`card-fs-dot-row ${!vis ? 'dimmed' : ''}`}
                            >
                              <button
                                type="button"
                                data-waste-eye={ig.id}
                                className="layer-vis-btn card-fs-dot-eye"
                                onClick={() => toggleWasteItemVisibility(ig.id)}
                                title={vis ? '隐藏该屏蔽框' : '显示该屏蔽框'}
                              >
                                {vis ? <Eye size={12} /> : <EyeOff size={12} />}
                              </button>
                              <span className="card-fs-aux-name" title={ig.reason}>
                                {ig.reason || ig.kind}
                              </span>
                              {onRescueWasteRegion && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  style={{ height: 22, padding: '0 6px', fontSize: 10.5 }}
                                  onClick={() => onRescueWasteRegion(ig)}
                                  title="解除屏蔽并提取该区域颜色"
                                >
                                  恢复
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </aside>
              )}
            </div>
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
