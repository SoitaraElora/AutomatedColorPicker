import type { BlendMode } from 'ag-psd';
import type { CustomLayerSpec, PaintOperation } from '../paint/paintTypes.ts';
import type { PsdDocumentModel, PsdLayerNode } from '../types.ts';
import type { LayerPixelOverride, RenderLayerSpec } from '../../renderer/webglRenderer.ts';
import { normalizeBlendMode } from './blendModes.ts';

export interface LayerOverridesBundle {
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides: Record<string, BlendMode>;
  readonly opacityOverrides: Record<string, number>;
  readonly clippingOverrides: Record<string, boolean>;
  readonly customLayers: readonly CustomLayerSpec[];
  readonly layerOrderOverride: readonly string[] | null;
  readonly layerPaintOps: Record<string, readonly PaintOperation[]>;
}

export interface EffectiveLayerNode extends PsdLayerNode {
  readonly isCustom?: boolean;
  readonly hasPaintOps?: boolean;
}

export interface ResolvedLayerStack {
  /** Top-to-bottom list for UI layer tree, PalettePanel dropdowns, and Fullscreen selectors */
  readonly uiLayers: readonly EffectiveLayerNode[];
  /** Top-to-bottom list of non-group paintable/renderable layer IDs (used for drag-and-drop & hit-testing) */
  readonly leafOrderTopToBottom: readonly string[];
  /** Bottom-to-top render specs for WebGL2 / CPU compositor */
  readonly renderLayers: readonly RenderLayerSpec[];
}

export function getEffectiveLeafOrderTopToBottom(
  doc: PsdDocumentModel | null,
  customLayers: readonly CustomLayerSpec[],
  layerOrderOverride: readonly string[] | null,
): string[] {
  if (!doc) return [];
  const validLeafIds = new Set<string>();
  const defaultTopToBottom: string[] = [];

  for (const l of doc.layers) {
    if (!l.isGroup) {
      validLeafIds.add(l.id);
      defaultTopToBottom.push(l.id);
    }
  }
  for (const c of customLayers) {
    validLeafIds.add(c.id);
  }

  if (!layerOrderOverride) {
    // Place any custom layers (if present without explicit override) at the top
    const customIds = customLayers.map((c) => c.id);
    return [...customIds, ...defaultTopToBottom];
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of layerOrderOverride) {
    if (validLeafIds.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  // Append any remaining valid leaves defensively so nothing is ever lost
  for (const id of defaultTopToBottom) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  for (const c of customLayers) {
    if (!seen.has(c.id)) {
      seen.add(c.id);
      result.push(c.id);
    }
  }
  return result;
}

export function insertLayerIdAbove(
  orderTopToBottom: readonly string[],
  newLayerId: string,
  anchorLayerId: string | null,
): string[] {
  const clean = orderTopToBottom.filter((id) => id !== newLayerId);
  if (!anchorLayerId) {
    return [newLayerId, ...clean];
  }
  const idx = clean.indexOf(anchorLayerId);
  if (idx === -1) {
    return [newLayerId, ...clean];
  }
  return [...clean.slice(0, idx), newLayerId, ...clean.slice(idx)];
}

export function moveLayerIdInOrder(
  orderTopToBottom: readonly string[],
  activeId: string,
  overId: string,
): string[] {
  if (activeId === overId) return [...orderTopToBottom];
  const from = orderTopToBottom.indexOf(activeId);
  const to = orderTopToBottom.indexOf(overId);
  if (from === -1 || to === -1) return [...orderTopToBottom];
  const next = [...orderTopToBottom];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/**
 * Resolves the active PSD document + user overrides (custom layers, drag reordering,
 * Procreate blend mode/opacity/clipping edits, paint ops) into unified UI & WebGL2 render structures.
 */
export function resolveEffectiveLayerStack(
  doc: PsdDocumentModel | null,
  overrides: LayerOverridesBundle,
): ResolvedLayerStack {
  if (!doc) {
    return { uiLayers: [], leafOrderTopToBottom: [], renderLayers: [] };
  }

  const baseById = new Map<string, PsdLayerNode>();
  for (const l of doc.layers) {
    baseById.set(l.id, l);
  }
  const customById = new Map<string, CustomLayerSpec>();
  for (const c of overrides.customLayers) {
    customById.set(c.id, c);
  }

  // Compute ancestor-aware effective visibility for original PSD nodes
  const ownVis = new Map<string, boolean>();
  for (const l of doc.layers) {
    const hasOv = Object.prototype.hasOwnProperty.call(overrides.visibilityOverrides, l.id);
    ownVis.set(l.id, hasOv ? overrides.visibilityOverrides[l.id] : !l.hidden);
  }
  for (const c of overrides.customLayers) {
    const hasOv = Object.prototype.hasOwnProperty.call(overrides.visibilityOverrides, c.id);
    ownVis.set(c.id, hasOv ? overrides.visibilityOverrides[c.id] : !c.hidden);
  }

  const computeEffectiveVis = (id: string, parentId: string | null): boolean => {
    let vis = ownVis.get(id) ?? true;
    let curParent = parentId;
    while (vis && curParent) {
      if (!(ownVis.get(curParent) ?? true)) {
        vis = false;
        break;
      }
      curParent = baseById.get(curParent)?.parentId ?? null;
    }
    return vis;
  };

  const toEffectiveNode = (id: string, flattened: boolean): EffectiveLayerNode | null => {
    const paintOps = overrides.layerPaintOps[id];
    const hasPaint = Boolean(paintOps && paintOps.length > 0);
    const custom = customById.get(id);
    if (custom) {
      const ownVisible = ownVis.get(id) ?? !custom.hidden;
      const effVisible = flattened ? ownVisible : computeEffectiveVis(id, custom.parentId);
      return {
        id: custom.id,
        name: custom.name,
        path: custom.name,
        depth: flattened ? 0 : custom.depth,
        isGroup: false,
        hidden: !ownVisible,
        effectiveVisible: effVisible,
        opacity: overrides.opacityOverrides[id] ?? custom.opacity,
        blendMode: normalizeBlendMode(overrides.blendModeOverrides[id] ?? custom.blendMode),
        clipping: overrides.clippingOverrides[id] ?? custom.clipping,
        parentId: flattened ? null : custom.parentId,
        childIds: [],
        left: 0,
        top: 0,
        right: doc.width,
        bottom: doc.height,
        hasPixels: true,
        previewWidth: doc.previewWidth,
        previewHeight: doc.previewHeight,
        previewLeft: 0,
        previewTop: 0,
        isCustom: true,
        hasPaintOps: hasPaint,
      };
    }

    const base = baseById.get(id);
    if (!base) return null;
    const ownVisible = ownVis.get(id) ?? !base.hidden;
    const effVisible = flattened ? ownVisible : computeEffectiveVis(id, base.parentId);
    return {
      ...base,
      depth: flattened ? 0 : base.depth,
      parentId: flattened ? null : base.parentId,
      hidden: !ownVisible,
      effectiveVisible: effVisible,
      opacity: overrides.opacityOverrides[id] ?? base.opacity,
      blendMode: normalizeBlendMode(overrides.blendModeOverrides[id] ?? base.blendMode),
      clipping: overrides.clippingOverrides[id] ?? base.clipping,
      hasPixels: base.hasPixels || hasPaint,
      isCustom: false,
      hasPaintOps: hasPaint,
    };
  };

  const isFlattened =
    overrides.layerOrderOverride !== null || overrides.customLayers.length > 0;
  const leafOrderTopToBottom = getEffectiveLeafOrderTopToBottom(
    doc,
    overrides.customLayers,
    overrides.layerOrderOverride,
  );

  let uiLayers: EffectiveLayerNode[];
  if (!isFlattened) {
    uiLayers = doc.layers
      .map((l) => toEffectiveNode(l.id, false))
      .filter((n): n is EffectiveLayerNode => n !== null);
  } else {
    uiLayers = leafOrderTopToBottom
      .map((id) => toEffectiveNode(id, true))
      .filter((n): n is EffectiveLayerNode => n !== null);
  }

  // Render order is bottom-to-top (reverse of top-to-bottom leaf UI order)
  const nodeById = new Map<string, EffectiveLayerNode>();
  for (const n of uiLayers) {
    nodeById.set(n.id, n);
  }

  const renderLayers: RenderLayerSpec[] = [];
  for (let i = leafOrderTopToBottom.length - 1; i >= 0; i--) {
    const id = leafOrderTopToBottom[i];
    const node = nodeById.get(id);
    if (!node || node.isGroup || !node.hasPixels) continue;
    renderLayers.push({
      id: node.id,
      visible: node.effectiveVisible,
      opacity: node.opacity,
      blendMode: node.blendMode,
      clipping: node.clipping,
    });
  }

  return {
    uiLayers,
    leafOrderTopToBottom,
    renderLayers,
  };
}

/**
 * Hit-tests the top-most visible non-transparent pixel at normalized (nx, ny)
 * across BOTH original PSD layers and live painted/custom layers in current Z-order.
 */
export function hitTestEffectiveLayers(
  doc: PsdDocumentModel,
  stack: ResolvedLayerStack,
  pixelOverrides: ReadonlyMap<string, LayerPixelOverride>,
  nx: number,
  ny: number,
): EffectiveLayerNode | null {
  const px = Math.floor(nx * doc.previewWidth);
  const py = Math.floor(ny * doc.previewHeight);
  if (px < 0 || py < 0 || px >= doc.previewWidth || py >= doc.previewHeight) return null;

  const nodeById = new Map<string, EffectiveLayerNode>();
  for (const n of stack.uiLayers) {
    nodeById.set(n.id, n);
  }

  for (const id of stack.leafOrderTopToBottom) {
    const layer = nodeById.get(id);
    if (!layer || layer.isGroup || !layer.effectiveVisible || layer.opacity <= 0) continue;

    const ov = pixelOverrides.get(id);
    const pixels = ov ? ov.pixels : layer.previewPixels;
    const lw = ov ? ov.width : layer.previewWidth;
    const lh = ov ? ov.height : layer.previewHeight;
    const left = ov ? ov.left : layer.previewLeft;
    const top = ov ? ov.top : layer.previewTop;
    if (!pixels || lw <= 0 || lh <= 0) continue;

    const lx = px - left;
    const ly = py - top;
    if (lx < 0 || ly < 0 || lx >= lw || ly >= lh) continue;

    const alpha = pixels[(ly * lw + lx) * 4 + 3];
    if (alpha > 18) {
      return layer;
    }
  }
  return null;
}
