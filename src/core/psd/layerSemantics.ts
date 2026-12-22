import {
  CATEGORY_METADATA,
  type ColorPart,
  type LayerSemanticRole,
  type LayerSemanticTag,
  type PartCategory,
  type PsdLayerNode,
} from '../types.ts';

const SHORT_CATEGORY_LABELS: Record<PartCategory, string> = {
  hair: '头发',
  body: '身体',
  clothing: '服饰',
  accessory: '装饰',
  other: '杂项',
};

/**
 * Formats a concise, human-readable semantic purpose string for a PSD layer tag
 * (e.g. "头发·前发", "服饰主体", "眼泪·保护", "背后投影·保护", "线稿·保护").
 */
export function formatLayerPurposeLabel(tag: LayerSemanticTag | undefined): string {
  if (!tag) return '未识别用途';
  if (tag.role === 'lineart') return '线稿·保护';
  if (tag.role === 'background') return '背景·保护';
  if (tag.role === 'effect') {
    if (tag.subPart === '眼泪/泪光') return '眼泪·保护';
    if (tag.subPart === '背后投影/阴影') return '背后投影·保护';
    if (tag.subPart === '阴影叠色') return '阴影·保护';
    return '特效·保护';
  }
  const catShort = SHORT_CATEGORY_LABELS[tag.category] ?? CATEGORY_METADATA[tag.category].label;
  const cleanLabel = tag.label.trim() || tag.subPart;
  if (
    cleanLabel.startsWith(catShort) ||
    (tag.category === 'clothing' && cleanLabel.startsWith('衣服')) ||
    (tag.category === 'accessory' && cleanLabel.startsWith('配饰'))
  ) {
    return cleanLabel;
  }
  return `${catShort}·${cleanLabel}`;
}

/**
 * Displays BOTH the PSD layer's raw name (or path) AND its recognized semantic purpose
 * consistently across Fullscreen callouts, Palette bindings, and dropdown selectors.
 */
export function formatLayerNameWithPurpose(
  layer: Pick<PsdLayerNode, 'name' | 'path'>,
  tag: LayerSemanticTag | undefined,
  options?: { readonly usePath?: boolean },
): string {
  const baseName = options?.usePath ? layer.path : layer.name;
  const purpose = formatLayerPurposeLabel(tag);
  return `${baseName} [${purpose}]`;
}

/**
 * Normalizes all hyphen/dash/separator variants so artists can freely write:
 * `头发-前`, `头发—前`, `头发——前`, `头发－前`, `头发_前`, `头发·前`, `配饰-1`, `配饰——2`, etc.
 */
const FUZZY_SEPARATOR_RE = /[\s\-–—―−﹣－_＿~～·•/\\|:：,，、()（）[\]【】]+/g;

export function tokenizeLayerName(raw: string): string[] {
  const normalized = raw
    .trim()
    .toLowerCase()
    // Normalize fullwidth ASCII digits ０-９ -> 0-9
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(FUZZY_SEPARATOR_RE, ' ')
    .trim();

  if (!normalized) return [];
  return normalized.split(' ').filter(Boolean);
}

/**
 * Detects generic/uninformative default Procreate/Photoshop layer names such as:
 * "照片 3 副本 5", "图层 12", "Layer 7 copy 2", "未命名", "合并图层".
 */
export function isGenericLayerName(name: string): boolean {
  const compact = name.trim().toLowerCase();
  if (!compact) return true;
  const genericRe =
    /^(?:照片|图片|图像|图层|新建图层|背景副本|副本|合并|草稿|未命名|layer|image|photo|img|copy|untitled|merged|group)(?:[\s\-–—―−﹣－_0-9０-９副本copy])*$/i;
  return genericRe.test(compact);
}

const CHINESE_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function extractSlotIndex(tokens: readonly string[], rawName: string): number | undefined {
  // Look for trailing/standalone digits or Chinese numerals like 配饰-1, 配饰——2, 饰品三
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = tokens[i];
    if (/^\d{1,2}$/.test(tok)) {
      const n = Number.parseInt(tok, 10);
      if (n >= 1 && n <= 20) return n;
    }
    const suffixDigit = tok.match(/(\d{1,2})$/);
    if (suffixDigit) {
      const n = Number.parseInt(suffixDigit[1], 10);
      if (n >= 1 && n <= 20) return n;
    }
    if (tok.length === 1 && tok in CHINESE_NUM_MAP) {
      return CHINESE_NUM_MAP[tok];
    }
  }
  const trailingChinese = rawName.trim().match(/([一二三四五六七八九十])$/);
  if (trailingChinese) {
    return CHINESE_NUM_MAP[trailingChinese[1]];
  }
  return undefined;
}

interface SemanticRule {
  readonly category: PartCategory;
  readonly subPart: string;
  readonly role: LayerSemanticRole;
  readonly label: string;
  /** Matches when ANY exact pattern hits in normalized token-joined text */
  readonly patterns: readonly RegExp[];
  readonly priority: number;
}

const STRUCTURED_SEMANTIC_RULES: readonly SemanticRule[] = [
  // Lineart, Special Protected Effects (Tears, Cast Shadows, Glow), & Background
  {
    category: 'other',
    subPart: '线稿',
    role: 'lineart',
    label: '线稿',
    patterns: [/(?:线稿|勾线|描线|线层|lineart|line\s*art|outline|線画|\bink\b|\bline\b)/i],
    priority: 100,
  },
  {
    category: 'other',
    subPart: '眼泪/泪光',
    role: 'effect',
    label: '眼泪/泪光',
    patterns: [/(?:眼泪|泪光|泪滴|泪水|含泪|眼角泪|眼高光|瞳孔高光|tears?|teardrop|eye\s*highlight)/i],
    priority: 96,
  },
  {
    category: 'other',
    subPart: '背后投影/阴影',
    role: 'effect',
    label: '背后投影/阴影',
    patterns: [
      /(?:背后阴影|后背阴影|整体阴影|背景阴影|人物阴影|身体阴影|人物投影|身体投影|头发投影|背后投影|投影|落影|环境阴影|阴影叠层|正片叠底阴影|drop\s*shadow|cast\s*shadow|back\s*shadow|bg\s*shadow)/i,
    ],
    priority: 95,
  },
  {
    category: 'other',
    subPart: '高光',
    role: 'effect',
    label: '发光/高光',
    patterns: [/(?:高光|发光|光效|辉光|光晕|特效|氛围光|粒子|星光|glow|sparkle|bloom|fx|effect)/i],
    priority: 94,
  },
  {
    category: 'other',
    subPart: '阴影叠色',
    role: 'effect',
    label: '阴影叠色',
    patterns: [/^(?:阴影|影层|暗部叠色|shadow)(?:\s*\d+)?$/i],
    priority: 93,
  },
  {
    category: 'accessory',
    subPart: '背景/特效',
    role: 'background',
    label: '背景底色',
    patterns: [/(?:背景|底色|背景层|background|\bbg\b|画纸|纸纹)/i],
    priority: 92,
  },

  // Hair sub-parts (handles 头发-前, 头发——前, 前发, 刘海, 头发-后, 头发-挑染, etc.)
  {
    category: 'hair',
    subPart: '挑染',
    role: 'paint',
    label: '挑染',
    patterns: [/(?:挑染|内染|挂耳染|渐变发|发尾|streak|mesh|highlight\s*hair|メッシュ)/i],
    priority: 90,
  },
  {
    category: 'hair',
    subPart: '前发',
    role: 'paint',
    label: '前发',
    patterns: [
      /(?:头发|发|hair|髪)\s*(?:前|刘海|瀏海|front|bang)/i,
      /(?:前|front|bangs?)\s*(?:头发|发|hair|髪)/i,
      /(?:前发|前髪|刘海|瀏海|鬓角|侧发|front\s*hair|bangs?)/i,
    ],
    priority: 88,
  },
  {
    category: 'hair',
    subPart: '后发',
    role: 'paint',
    label: '后发',
    patterns: [
      /(?:头发|发|hair|髪)\s*(?:后|後|背|back|rear)/i,
      /(?:后|後|back|rear)\s*(?:头发|发|hair|髪)/i,
      /(?:后发|後髪|後ろ髪|长发|披发|马尾|双马尾|辫子|back\s*hair|rear\s*hair|ponytail)/i,
    ],
    priority: 88,
  },
  {
    category: 'hair',
    subPart: '其他发部',
    role: 'paint',
    label: '头发',
    patterns: [/(?:头发|頭髪|发色|毛发|\bhair\b|髪)/i],
    priority: 72,
  },

  // Body & Face
  {
    category: 'body',
    subPart: '眼睛',
    role: 'paint',
    label: '眼睛',
    patterns: [/(?:眼睛|眼瞳|瞳孔|虹膜|眼球|眼珠|美瞳|eyes?|iris|pupil|目)/i],
    priority: 88,
  },
  {
    category: 'body',
    subPart: '腮红/唇色',
    role: 'paint',
    label: '腮红/唇色',
    patterns: [/(?:腮红|脸红|唇|嘴唇|口红|blush|cheek|lips?|mouth)/i],
    priority: 86,
  },
  {
    category: 'body',
    subPart: '眉毛/睫毛',
    role: 'paint',
    label: '眉睫',
    patterns: [/(?:眉毛|睫毛|眼睫|brow|eyebrow|lash|eyelash)/i],
    priority: 85,
  },
  {
    category: 'body',
    subPart: '皮肤',
    role: 'paint',
    label: '皮肤',
    patterns: [/(?:皮肤|肤色|肌肤|身体|脸部|脸蛋|素体|手部|skin|face|body|肌)/i],
    priority: 82,
  },

  // Accessories (头饰/蝴蝶结/宝石/配饰-1/配饰-2)
  {
    category: 'accessory',
    subPart: '头饰/发饰',
    role: 'paint',
    label: '头饰/发饰',
    patterns: [/(?:头饰|发饰|发卡|发夹|发箍|皇冠|帽子|耳饰|耳环|兽耳|猫耳|兔耳|headpiece|hairpin|crown|hat|earring)/i],
    priority: 87,
  },
  {
    category: 'accessory',
    subPart: '蝴蝶结/丝带',
    role: 'paint',
    label: '蝴蝶结/丝带',
    patterns: [/(?:蝴蝶结|丝带|缎带|领结|飘带|ribbon|bow|tie)/i],
    priority: 87,
  },
  {
    category: 'accessory',
    subPart: '宝石/金属',
    role: 'paint',
    label: '宝石/金属',
    patterns: [/(?:宝石|水晶|胸针|项链|吊坠|金属|珍珠|星星|挂饰|gem|jewel|crystal|brooch|necklace|metal|gold|star)/i],
    priority: 86,
  },
  {
    category: 'accessory',
    subPart: '配饰/装饰',
    role: 'paint',
    label: '配饰/装饰',
    patterns: [/(?:配饰|装饰|饰品|道具|翅膀|尾巴|武器|花朵|acc|accessory|ornament|prop|wing|tail|flower)/i],
    priority: 76,
  },

  // Clothing
  {
    category: 'clothing',
    subPart: '内衬/辅色',
    role: 'paint',
    label: '内衬/花边',
    patterns: [/(?:内衬|衬衫|衬衣|领口|衣领|蕾丝|花边|荷叶边|辅色|袖口|lining|collar|lace|frill|trim|shirt)/i],
    priority: 85,
  },
  {
    category: 'clothing',
    subPart: '裙摆/下装',
    role: 'paint',
    label: '裙摆/下装',
    patterns: [/(?:裙摆|半裙|短裙|长裙|下装|裤子|袜子|丝袜|鞋|skirt|bottom|pants|sock|stocking|shoe)/i],
    priority: 84,
  },
  {
    category: 'clothing',
    subPart: '上衣/主体',
    role: 'paint',
    label: '服饰主体',
    patterns: [/(?:衣服|服饰|上衣|外套|连衣裙|礼服|裙子|披风|斗篷|袖子|袖套|服装|cloth|dress|outfit|coat|jacket|sleeve|服)/i],
    priority: 78,
  },
];

/**
 * Deterministic 0-Token layer semantic parser supporting fuzzy hyphens/dashes/delimiters
 * (e.g. `头发-前`, `头发——后`, `配饰－1`, `服饰_2`, `线稿`, etc.) and blend-mode effect guards.
 * Returns `null` for generic unnamed layers (`照片 3 副本 5`) so auto-apply never guesses blindly!
 */
export function parseLayerSemanticsFromName(layer: PsdLayerNode): LayerSemanticTag | null {
  if (layer.isGroup || !layer.hasPixels) return null;

  // Blend-mode protection: screen / linear dodge / color dodge layers are almost always lighting/glow effects
  if (
    layer.blendMode === 'screen' ||
    layer.blendMode === 'linear dodge' ||
    layer.blendMode === 'color dodge'
  ) {
    return {
      category: 'other',
      subPart: '高光',
      label: isGenericLayerName(layer.name) ? '发光特效层' : layer.name,
      role: 'effect',
      source: 'naming',
      confidence: 0.9,
    };
  }

  // If the leaf layer name itself is generic (e.g. "照片 3 副本 5"), only inherit from parent group if group is very specific,
  // otherwise return null so the user / AI Contact Sheet identifies it accurately!
  const ownIsGeneric = isGenericLayerName(layer.name);
  const nameTokens = tokenizeLayerName(layer.name);
  const pathTokens = tokenizeLayerName(layer.path);
  const nameJoined = nameTokens.join(' ');
  const pathJoined = pathTokens.join(' ');

  if (ownIsGeneric) {
    // Check if parent folder explicitly states a very specific leaf part like "前发" or "线稿"
    const parentPath = layer.path.includes(' / ')
      ? layer.path.slice(0, layer.path.lastIndexOf(' / '))
      : '';
    if (!parentPath || isGenericLayerName(parentPath)) {
      return null;
    }
    const parentJoined = tokenizeLayerName(parentPath).join(' ');
    for (const rule of STRUCTURED_SEMANTIC_RULES) {
      if (rule.priority >= 88 && rule.patterns.some((re) => re.test(parentJoined))) {
        return {
          category: rule.category,
          subPart: rule.subPart,
          label: rule.label,
          role: rule.role,
          source: 'naming',
          confidence: 0.78,
        };
      }
    }
    return null;
  }

  // Try matching leaf name first (highest precision), then full path (e.g. "头发 / 前")
  let bestRule: SemanticRule | null = null;
  let bestScore = -1;

  for (const rule of STRUCTURED_SEMANTIC_RULES) {
    if (rule.patterns.some((re) => re.test(nameJoined))) {
      const score = rule.priority + 20;
      if (score > bestScore) {
        bestScore = score;
        bestRule = rule;
      }
    } else if (rule.patterns.some((re) => re.test(pathJoined))) {
      const score = rule.priority;
      if (score > bestScore) {
        bestScore = score;
        bestRule = rule;
      }
    }
  }

  if (!bestRule) return null;

  const slotIndex = extractSlotIndex(nameTokens, layer.name);
  return {
    category: bestRule.category,
    subPart: bestRule.subPart,
    slotIndex,
    label: slotIndex ? `${bestRule.label}-${slotIndex}` : bestRule.label,
    role: bestRule.role,
    source: 'naming',
    confidence: bestScore >= 100 ? 0.98 : 0.92,
  };
}

/**
 * Extracts default 0-Token semantic tags for every paintable layer in a PSD document.
 */
export function extractInitialLayerSemantics(
  layers: readonly PsdLayerNode[],
): Record<string, LayerSemanticTag> {
  const tags: Record<string, LayerSemanticTag> = {};
  for (const layer of layers) {
    const parsed = parseLayerSemanticsFromName(layer);
    if (parsed) {
      tags[layer.id] = parsed;
    }
  }
  return tags;
}

function extractPartSlotIndex(part: Pick<ColorPart, 'label' | 'subPart'>): number | undefined {
  const tokens = tokenizeLayerName(`${part.label} ${part.subPart}`);
  return extractSlotIndex(tokens, part.label);
}

/**
 * Smart Semantic Pairing Engine:
 * Matches recognized ColorParts against PSD layers using structured/AI/manual semantic tags.
 * - Strictly protects `lineart`, `effect`, `background`, and untagged generic layers (`照片 3 副本 X`).
 * - Honors numbered slots (`配饰-1` <-> `配饰1`, `服饰-2` <-> `服饰2`).
 * - Distributes multiple parts within the same category cleanly across distinct layers without clobbering.
 */
export function matchPartsToSemanticLayers(
  parts: readonly ColorPart[],
  layers: readonly PsdLayerNode[],
  layerTags: Record<string, LayerSemanticTag>,
): Map<string, string[]> {
  const paintableLayers = layers.filter((l) => {
    if (l.isGroup || !l.hasPixels) return false;
    const tag = layerTags[l.id];
    if (!tag) return false;
    // Protect lineart, glow effects, and background layers from automatic paint recoloring
    if (tag.role !== 'paint') return false;
    return true;
  });

  const assignments = new Map<string, string[]>();
  const claimedLayerIds = new Set<string>();

  if (paintableLayers.length === 0) {
    return assignments;
  }

  // Pass 1: High-precision exact (category + subPart + custom label + named dot + optional slotIndex) matches
  for (const part of parts) {
    const partSlot = extractPartSlotIndex(part);
    const dotLabelsJoined = part.colors
      .map((c) => c.label?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    const partTokens = tokenizeLayerName(`${part.subPart} ${part.label} ${dotLabelsJoined}`).join(' ');
    const pLabelNorm = part.label.trim().toLowerCase();
    const pSubNorm = part.subPart.trim().toLowerCase();

    const candidates: { layerId: string; score: number }[] = [];
    for (const layer of paintableLayers) {
      const tag = layerTags[layer.id];
      if (!tag) continue;

      let score = 0;
      const tagLabelNorm = tag.label.trim().toLowerCase();
      const tagSubNorm = tag.subPart.trim().toLowerCase();

      // Exact category match
      if (tag.category === part.category) {
        score += 10;
      }

      // Direct match to live color-card label or named dot (e.g. "眼睛1", "眼睛1·上", "眼尾与眼角·眼尾")
      if (
        pLabelNorm &&
        (tagLabelNorm === pLabelNorm || tagLabelNorm.startsWith(`${pLabelNorm}·`))
      ) {
        score += 30;
      } else if (tagSubNorm && pSubNorm && tagSubNorm === pSubNorm) {
        score += 22;
      } else if (
        part.colors.some((c) => {
          const dl = c.label?.trim().toLowerCase();
          return Boolean(dl) && (dl === tagSubNorm || dl === tagLabelNorm);
        })
      ) {
        score += 22;
      } else {
        // Fuzzy token intersection between tag label/subPart and part label/subPart/dot-labels
        const tagTokens = tokenizeLayerName(`${tag.subPart} ${tag.label}`);
        for (const t of tagTokens) {
          if (t.length >= 1 && !/^\d+$/.test(t) && partTokens.includes(t)) {
            score += 8;
          }
        }
      }

      // Slot number alignment (e.g. 配饰-1 <-> 配饰1 / 装饰1)
      if (partSlot !== undefined && tag.slotIndex !== undefined) {
        if (partSlot === tag.slotIndex) {
          score += 18;
        } else {
          score -= 12; // Explicit slot mismatch penalty!
        }
      }

      // Avoid pairing a claimed layer when unclaimed layers exist
      if (claimedLayerIds.has(layer.id)) {
        score -= 9;
      }

      if (score >= 16) {
        candidates.push({ layerId: layer.id, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length > 0) {
      const top = candidates[0];
      const chosen = candidates
        .filter((c) => c.score >= Math.max(18, top.score - 4) && !claimedLayerIds.has(c.layerId))
        .slice(0, 2)
        .map((c) => c.layerId);

      const finalIds = chosen.length > 0 ? chosen : [top.layerId];
      assignments.set(part.id, finalIds);
      for (const id of finalIds) claimedLayerIds.add(id);
    }
  }

  // Pass 2: Same-category sequential slot pairing for remaining unmatched parts & unclaimed tagged layers
  // (e.g. color card has 3 accessory colors and PSD has 配饰-1, 配饰-2, 配饰-3)
  for (const part of parts) {
    if (assignments.has(part.id)) continue;
    const unclaimedSameCat = paintableLayers
      .filter((l) => !claimedLayerIds.has(l.id) && layerTags[l.id]?.category === part.category)
      .sort((a, b) => (layerTags[a.id]?.slotIndex ?? 99) - (layerTags[b.id]?.slotIndex ?? 99));

    if (unclaimedSameCat.length > 0) {
      const picked = unclaimedSameCat[0];
      assignments.set(part.id, [picked.id]);
      claimedLayerIds.add(picked.id);
    }
  }

  return assignments;
}
