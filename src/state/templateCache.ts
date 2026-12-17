import type { LayerSemanticTag, PsdDocumentModel } from '../core/types.ts';

const TEMPLATE_CACHE_KEY = 'chromamap_psd_template_semantics_v1';
const MAX_CACHED_TEMPLATES = 32;

interface CachedTemplateEntry {
  readonly fingerprint: string;
  readonly updatedAt: number;
  readonly tags: Record<string, LayerSemanticTag>;
}

/**
 * Generates a stable structural fingerprint for a template PSD based on its dimensions
 * and layer tree geometry (ignoring the filename so renaming "赠图(1).psd" -> "单主A.psd" still hits cache!).
 */
export function computePsdFingerprint(doc: Pick<PsdDocumentModel, 'width' | 'height' | 'layers'>): string {
  const sig = doc.layers
    .filter((l) => !l.isGroup && l.hasPixels)
    .map((l) => `${l.id}:${l.name}:${l.left},${l.top},${l.right},${l.bottom}`)
    .join('|');
  // Fast deterministic FNV-1a 32-bit hash
  let hash = 0x811c9dc5;
  const full = `${doc.width}x${doc.height}#${sig}`;
  for (let i = 0; i < full.length; i++) {
    hash ^= full.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `tpl_${doc.width}x${doc.height}_${(hash >>> 0).toString(16)}`;
}

function readAllEntries(): CachedTemplateEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(TEMPLATE_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CachedTemplateEntry[]) : [];
  } catch {
    return [];
  }
}

export function loadCachedTemplateSemantics(
  fingerprint: string,
): Record<string, LayerSemanticTag> | null {
  const found = readAllEntries().find((e) => e.fingerprint === fingerprint);
  return found ? found.tags : null;
}

export function saveCachedTemplateSemantics(
  fingerprint: string,
  tags: Record<string, LayerSemanticTag>,
): void {
  if (typeof window === 'undefined') return;
  try {
    const others = readAllEntries().filter((e) => e.fingerprint !== fingerprint);
    const next: CachedTemplateEntry[] = [
      { fingerprint, updatedAt: Date.now(), tags },
      ...others,
    ].slice(0, MAX_CACHED_TEMPLATES);
    window.localStorage.setItem(TEMPLATE_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors gracefully
  }
}
