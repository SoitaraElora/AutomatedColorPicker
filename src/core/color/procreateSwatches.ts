import { strToU8, zipSync } from 'fflate';
import type { ColorPart } from '../types.ts';
import { rgbToHsb } from './oklab.ts';

interface ProcreateSwatchEntry {
  hue: number;
  saturation: number;
  brightness: number;
  alpha: number;
  colorSpace: number;
}

interface ProcreatePaletteFile {
  name: string;
  swatches: Array<ProcreateSwatchEntry | null>;
}

/**
 * Exports recognized color parts as an authentic Procreate `.swatches` archive
 * (ZIP containing `Swatches.json` with 30-slot HSB swatches).
 * Artists on iPad can AirDrop / tap-open directly in Procreate!
 */
export function buildProcreateSwatchesFile(
  paletteName: string,
  parts: readonly ColorPart[],
): Uint8Array {
  const entries: Array<ProcreateSwatchEntry | null> = [];
  const seen = new Set<string>();

  for (const part of parts) {
    for (const color of part.colors) {
      if (entries.length >= 30) break;
      if (seen.has(color.hex)) continue;
      seen.add(color.hex);
      const hsb = rgbToHsb(color.r, color.g, color.b);
      entries.push({
        hue: Number(hsb.h.toFixed(6)),
        saturation: Number(hsb.s.toFixed(6)),
        brightness: Number(hsb.b.toFixed(6)),
        alpha: 1,
        colorSpace: 0,
      });
    }
    if (entries.length >= 30) break;
  }

  while (entries.length < 30) {
    entries.push(null);
  }

  const payload: ProcreatePaletteFile[] = [
    {
      name: paletteName.trim() || 'ChromaMap 色卡',
      swatches: entries,
    },
  ];

  const jsonBytes = strToU8(JSON.stringify(payload));
  return zipSync({
    'Swatches.json': [jsonBytes, { level: 6 }],
  });
}
