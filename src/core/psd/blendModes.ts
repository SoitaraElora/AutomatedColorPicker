import type { BlendMode } from 'ag-psd';

export interface ProcreateBlendModeOption {
  readonly id: BlendMode;
  readonly label: string;
  readonly group: '变暗' | '正常' | '变亮' | '对比' | '差值' | '色彩';
  readonly shortCode: string;
}

/**
 * Complete 26 Procreate blend modes in exact Procreate order, mapped 1:1 to PSD / ag-psd BlendMode values.
 */
export const PROCREATE_BLEND_MODES: readonly ProcreateBlendModeOption[] = [
  // 变暗组
  { id: 'multiply', label: '正片叠底', group: '变暗', shortCode: 'M' },
  { id: 'darken', label: '变暗', group: '变暗', shortCode: 'Da' },
  { id: 'color burn', label: '颜色加深', group: '变暗', shortCode: 'CB' },
  { id: 'linear burn', label: '线性加深', group: '变暗', shortCode: 'LB' },
  { id: 'darker color', label: '深色', group: '变暗', shortCode: 'DC' },
  // 正常
  { id: 'normal', label: '正常', group: '正常', shortCode: 'N' },
  // 变亮组
  { id: 'lighten', label: '变亮', group: '变亮', shortCode: 'Li' },
  { id: 'screen', label: '滤色', group: '变亮', shortCode: 'S' },
  { id: 'color dodge', label: '颜色减淡', group: '变亮', shortCode: 'CD' },
  { id: 'linear dodge', label: '添加', group: '变亮', shortCode: 'Ad' },
  { id: 'lighter color', label: '浅色', group: '变亮', shortCode: 'LC' },
  // 对比组
  { id: 'overlay', label: '覆盖', group: '对比', shortCode: 'O' },
  { id: 'soft light', label: '柔光', group: '对比', shortCode: 'SL' },
  { id: 'hard light', label: '强光', group: '对比', shortCode: 'HL' },
  { id: 'vivid light', label: '亮光', group: '对比', shortCode: 'VL' },
  { id: 'linear light', label: '线性光', group: '对比', shortCode: 'LL' },
  { id: 'pin light', label: '点光', group: '对比', shortCode: 'PL' },
  { id: 'hard mix', label: '实色混合', group: '对比', shortCode: 'HM' },
  // 差值组
  { id: 'difference', label: '差值', group: '差值', shortCode: 'Di' },
  { id: 'exclusion', label: '排除', group: '差值', shortCode: 'Ex' },
  { id: 'subtract', label: '减去', group: '差值', shortCode: 'Su' },
  { id: 'divide', label: '划分', group: '差值', shortCode: 'Dv' },
  // 色彩组
  { id: 'hue', label: '色相', group: '色彩', shortCode: 'H' },
  { id: 'saturation', label: '饱和度', group: '色彩', shortCode: 'Sa' },
  { id: 'color', label: '颜色', group: '色彩', shortCode: 'C' },
  { id: 'luminosity', label: '明度', group: '色彩', shortCode: 'Lu' },
];

export const PROCREATE_BLEND_GROUPS = ['变暗', '正常', '变亮', '对比', '差值', '色彩'] as const;

const LABEL_MAP = new Map<BlendMode, string>(
  PROCREATE_BLEND_MODES.map((m) => [m.id, m.label]),
);

const CODE_MAP = new Map<BlendMode, string>(
  PROCREATE_BLEND_MODES.map((m) => [m.id, m.shortCode]),
);

export function normalizeBlendMode(mode: BlendMode | undefined): BlendMode {
  if (!mode) return 'normal';
  if (mode === 'subtraction') return 'subtract';
  if (mode === 'pass through') return 'normal';
  return mode;
}

export function getProcreateBlendModeLabel(mode: BlendMode | undefined): string {
  const norm = normalizeBlendMode(mode);
  return LABEL_MAP.get(norm) ?? norm;
}

export function getProcreateBlendModeShortCode(mode: BlendMode | undefined): string {
  const norm = normalizeBlendMode(mode);
  return CODE_MAP.get(norm) ?? 'N';
}

/**
 * Maps every PSD / Procreate BlendMode to a stable integer index matching WebGL2 shader `blendRgb()`.
 */
export function blendModeToShaderInt(mode: BlendMode | undefined): number {
  switch (normalizeBlendMode(mode)) {
    case 'multiply': return 1;
    case 'darken': return 2;
    case 'color burn': return 3;
    case 'linear burn': return 4;
    case 'darker color': return 5;
    case 'lighten': return 6;
    case 'screen': return 7;
    case 'color dodge': return 8;
    case 'linear dodge': return 9;
    case 'lighter color': return 10;
    case 'overlay': return 11;
    case 'soft light': return 12;
    case 'hard light': return 13;
    case 'vivid light': return 14;
    case 'linear light': return 15;
    case 'pin light': return 16;
    case 'hard mix': return 17;
    case 'difference': return 18;
    case 'exclusion': return 19;
    case 'subtract': return 20;
    case 'divide': return 21;
    case 'hue': return 22;
    case 'saturation': return 23;
    case 'color': return 24;
    case 'luminosity': return 25;
    default: return 0;
  }
}
