import type { PsdDocumentModel, PsdLayerNode } from '../types.ts';
import { compositeLayersCpu, type CompositorLayerInput } from '../../renderer/compositorCpu.ts';

export interface ContactSheetItem {
  readonly cellNumber: number;
  readonly layerId: string;
  readonly name: string;
  readonly path: string;
  readonly blendMode: string;
  readonly opacity: number;
  readonly stackPosition: string;
  readonly coverageRatio: number;
  readonly clipping: boolean;
  readonly dominantHex?: string;
}

export interface PsdContactSheet {
  readonly base64: string;
  readonly mimeType: 'image/jpeg';
  readonly items: readonly ContactSheetItem[];
}

const SHEET_SIZE = 1024;
const GRID_COLS = 4;
const GRID_ROWS = 4;
const MAX_LAYERS_PER_SHEET = GRID_COLS * GRID_ROWS - 1; // Cell 0 = full PSD overview, Cells 1..15 = layers

function describeStackPosition(layerId: string, renderOrderIds: readonly string[]): string {
  const total = renderOrderIds.length;
  if (total === 0) return '中层';
  const idx = renderOrderIds.indexOf(layerId);
  if (idx === -1) return '中层';
  const rank = idx + 1; // 1 = bottom-most, total = top-most
  const ratio = total <= 1 ? 0.5 : idx / (total - 1);
  const zone = ratio <= 0.25 ? '靠底' : ratio >= 0.75 ? '靠顶' : '中层';
  return `第${rank}/${total}层·${zone}`;
}

/**
 * Renders 1 (or more if >15 layers) 1024×1024 numbered Contact Sheet JPEG(s):
 * - Cell 0: Full composited PSD image so the VLM understands the whole character pose.
 * - Cells 1..15: Faint 18% silhouette of the full PSD underneath + 100% vibrant pixels of the
 *   target layer + an accent bounding box + crisp `#1..#15` badge.
 * Allows identifying 15 unnamed Procreate layers (like "照片 3 副本 5") in ONE cheap VLM call (~1,100 tokens)!
 */
export function buildPsdContactSheets(
  doc: PsdDocumentModel,
  targetLayers: readonly PsdLayerNode[],
): PsdContactSheet[] {
  if (targetLayers.length === 0) return [];

  const layerById = new Map<string, PsdLayerNode>();
  for (const l of doc.layers) layerById.set(l.id, l);

  // Build full composite overview once at preview resolution
  const compInputs: CompositorLayerInput[] = [];
  for (const id of doc.renderOrderIds) {
    const l = layerById.get(id);
    if (!l || !l.previewPixels) continue;
    compInputs.push({
      id: l.id,
      visible: l.effectiveVisible,
      opacity: l.opacity,
      blendMode: l.blendMode,
      clipping: l.clipping,
      left: l.previewLeft,
      top: l.previewTop,
      width: l.previewWidth,
      height: l.previewHeight,
      pixels: l.previewPixels,
    });
  }
  const overviewRgba = compositeLayersCpu(doc.previewWidth, doc.previewHeight, compInputs, '#ECEAEF');
  const overviewCanvas = document.createElement('canvas');
  overviewCanvas.width = doc.previewWidth;
  overviewCanvas.height = doc.previewHeight;
  const ovCtx = overviewCanvas.getContext('2d');
  if (ovCtx) {
    ovCtx.putImageData(
      new ImageData(new Uint8ClampedArray(overviewRgba), doc.previewWidth, doc.previewHeight),
      0,
      0,
    );
  }

  const sheets: PsdContactSheet[] = [];
  const cellW = SHEET_SIZE / GRID_COLS;
  const cellH = SHEET_SIZE / GRID_ROWS;
  const pad = 10;
  const drawAvailW = cellW - pad * 2;
  const drawAvailH = cellH - pad * 2;
  const fitScale = Math.min(drawAvailW / doc.previewWidth, drawAvailH / doc.previewHeight);
  const drawW = doc.previewWidth * fitScale;
  const drawH = doc.previewHeight * fitScale;
  const innerOffX = (cellW - drawW) / 2;
  const innerOffY = (cellH - drawH) / 2;
  const totalPreviewArea = Math.max(1, doc.previewWidth * doc.previewHeight);

  for (let chunkStart = 0; chunkStart < targetLayers.length; chunkStart += MAX_LAYERS_PER_SHEET) {
    const chunk = targetLayers.slice(chunkStart, chunkStart + MAX_LAYERS_PER_SHEET);
    const sheetCanvas = document.createElement('canvas');
    sheetCanvas.width = SHEET_SIZE;
    sheetCanvas.height = SHEET_SIZE;
    const ctx = sheetCanvas.getContext('2d');
    if (!ctx) continue;

    // Neutral light-gray sheet canvas for high contrast against both dark lineart & light hair
    ctx.fillStyle = '#2B2B30';
    ctx.fillRect(0, 0, SHEET_SIZE, SHEET_SIZE);

    const drawBadge = (cx: number, cy: number, text: string, bg: string) => {
      ctx.save();
      ctx.font = 'bold 18px sans-serif';
      const tw = ctx.measureText(text).width;
      const bw = tw + 16;
      const bh = 26;
      ctx.fillStyle = bg;
      ctx.fillRect(cx + 6, cy + 6, bw, bh);
      ctx.fillStyle = '#FFFFFF';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cx + 14, cy + 6 + bh / 2);
      ctx.restore();
    };

    // Cell 0: Full PSD Overview
    ctx.fillStyle = '#E8E6EC';
    ctx.fillRect(2, 2, cellW - 4, cellH - 4);
    ctx.drawImage(overviewCanvas, innerOffX, innerOffY, drawW, drawH);
    drawBadge(0, 0, '整图原貌', '#18181B');

    const items: ContactSheetItem[] = [];

    for (let idx = 0; idx < chunk.length; idx++) {
      const layer = chunk[idx];
      const cellIdx = idx + 1;
      const col = cellIdx % GRID_COLS;
      const row = Math.floor(cellIdx / GRID_COLS);
      const cellX = col * cellW;
      const cellY = row * cellH;
      const cellNumber = chunkStart + idx + 1;

      // Subtle neutral cell backdrop
      ctx.fillStyle = '#DFDDE3';
      ctx.fillRect(cellX + 2, cellY + 2, cellW - 4, cellH - 4);

      // Ghosted 18% full character silhouette so VLM sees exact spatial anatomy (bangs vs back hair vs chest bow!)
      ctx.save();
      ctx.globalAlpha = 0.18;
      ctx.drawImage(overviewCanvas, cellX + innerOffX, cellY + innerOffY, drawW, drawH);
      ctx.restore();

      // Render target layer's exact pixels at 100% opacity in its true canvas coordinates
      if (layer.previewPixels && layer.previewWidth > 0 && layer.previewHeight > 0) {
        const tmp = document.createElement('canvas');
        tmp.width = layer.previewWidth;
        tmp.height = layer.previewHeight;
        const tCtx = tmp.getContext('2d');
        if (tCtx) {
          tCtx.putImageData(
            new ImageData(
              new Uint8ClampedArray(layer.previewPixels),
              layer.previewWidth,
              layer.previewHeight,
            ),
            0,
            0,
          );
          const lx = cellX + innerOffX + layer.previewLeft * fitScale;
          const ly = cellY + innerOffY + layer.previewTop * fitScale;
          const lw = Math.max(2, layer.previewWidth * fitScale);
          const lh = Math.max(2, layer.previewHeight * fitScale);
          ctx.drawImage(tmp, lx, ly, lw, lh);

          // Crisp highlight bounding rectangle so even tiny eyes/gems/tears pop immediately
          ctx.strokeStyle = '#E05A2B';
          ctx.lineWidth = 2;
          ctx.strokeRect(lx - 1, ly - 1, lw + 2, lh + 2);
        }
        tmp.width = 0;
        tmp.height = 0;
      }

      drawBadge(cellX, cellY, `#${cellNumber}`, '#C94D24');

      const coverageRatio = Math.min(
        1,
        (layer.previewWidth * layer.previewHeight) / totalPreviewArea,
      );

      items.push({
        cellNumber,
        layerId: layer.id,
        name: layer.name,
        path: layer.path,
        blendMode: layer.blendMode,
        opacity: layer.opacity,
        stackPosition: describeStackPosition(layer.id, doc.renderOrderIds),
        coverageRatio,
        clipping: layer.clipping,
        dominantHex: layer.dominantHex,
      });
    }

    const dataUrl = sheetCanvas.toDataURL('image/jpeg', 0.86);
    sheetCanvas.width = 0;
    sheetCanvas.height = 0;
    sheets.push({
      base64: dataUrl.replace(/^data:image\/jpeg;base64,/, ''),
      mimeType: 'image/jpeg',
      items,
    });
  }

  overviewCanvas.width = 0;
  overviewCanvas.height = 0;
  return sheets;
}
