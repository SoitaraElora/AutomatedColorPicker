import type {
  GradientRampDirection,
  VisionProtocol,
  VisionProviderConfig,
} from '../core/types.ts';

const STORAGE_KEY = 'chromamap_vlm_config_v1';
const HELIUM_MIGRATED_KEY = 'chromamap_vlm_helium_migrated_v1';
const RAMP_DIR_STORAGE_KEY = 'chromamap_ramp_direction_v1';

export interface VisionProviderPreset {
  readonly id: string;
  readonly name: string;
  readonly badge: string;
  readonly protocol: VisionProtocol;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly hint: string;
  readonly needsPasscode?: boolean;
}

export const VISION_PROVIDER_PRESETS: readonly VisionProviderPreset[] = [
  {
    id: 'gemini-native',
    name: 'Google Gemini (原生)',
    badge: '默认 · Gemini 氦',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-helium',
    hint: '默认 gemini-helium（Gemini 氦，已自动启用低思考档位兼顾精准与省 Token）；极致省流也可切换 gemini-3.5-flash-lite。',
  },
  {
    id: 'qwen-dashscope',
    name: '通义千问 Qwen-VL (百炼)',
    badge: '国内直连',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-vl-max-latest',
    hint: '阿里云百炼 OpenAI 兼容接口，中文色卡手写/印刷备注识别极强。',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    badge: '国内直连',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    hint: '支持 Qwen2.5-VL 等多款高性价比开源视觉大模型。',
  },
  {
    id: 'doubao-ark',
    name: '火山方舟 · 豆包视觉',
    badge: '国内直连',
    protocol: 'openai-compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-vision-pro-32k-250115',
    hint: '填写你的火山方舟推理接入点或模型 ID。',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (聚合网关)',
    badge: '多模型通用',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-helium',
    hint: '一个 Key 自由切换 Gemini Helium / GPT-4o / Claude / Qwen-VL。',
  },
  {
    id: 'cf-proxy',
    name: '自建 Cloudflare 代理 (朋友免配 Key)',
    badge: '零成本共享',
    protocol: 'openai-compatible',
    baseUrl: 'https://your-worker.your-subdomain.workers.dev/v1',
    defaultModel: 'gemini-helium',
    hint: '部署仓库内附带的 cloudflare-worker/proxy.ts 后，朋友只需输入口令即可免填 API Key 使用。',
    needsPasscode: true,
  },
  {
    id: 'custom-openai',
    name: '自定义 OpenAI 兼容接口',
    badge: '通用',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    hint: '支持任意 OneAPI / NewAPI / 本地 Ollama / LM Studio 视觉接口。',
  },
];

export const DEFAULT_VISION_CONFIG: VisionProviderConfig = {
  presetId: 'gemini-native',
  protocol: 'gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  apiKey: '',
  model: 'gemini-helium',
  proxyPasscode: '',
};

const LEGACY_GEMINI_DEFAULTS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]);

export function loadVisionConfig(): VisionProviderConfig {
  if (typeof window === 'undefined') return DEFAULT_VISION_CONFIG;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_VISION_CONFIG;
    const parsed = JSON.parse(raw) as Partial<VisionProviderConfig>;
    const presetId = parsed.presetId ?? DEFAULT_VISION_CONFIG.presetId;
    const protocol = parsed.protocol === 'openai-compatible' ? 'openai-compatible' : 'gemini';
    let model = typeof parsed.model === 'string' && parsed.model.trim()
      ? parsed.model
      : DEFAULT_VISION_CONFIG.model;

    // One-time upgrade of untouched legacy Gemini default to gemini-helium (preserving API key)
    if (
      protocol === 'gemini' &&
      LEGACY_GEMINI_DEFAULTS.has(model.trim()) &&
      !window.localStorage.getItem(HELIUM_MIGRATED_KEY)
    ) {
      model = 'gemini-helium';
      const upgraded: VisionProviderConfig = {
        presetId,
        protocol,
        baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_VISION_CONFIG.baseUrl,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
        model,
        proxyPasscode: typeof parsed.proxyPasscode === 'string' ? parsed.proxyPasscode : '',
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(upgraded));
      window.localStorage.setItem(HELIUM_MIGRATED_KEY, '1');
      return upgraded;
    }

    return {
      presetId,
      protocol,
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_VISION_CONFIG.baseUrl,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model,
      proxyPasscode: typeof parsed.proxyPasscode === 'string' ? parsed.proxyPasscode : '',
    };
  } catch {
    return DEFAULT_VISION_CONFIG;
  }
}

export function saveVisionConfig(config: VisionProviderConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota / private browsing errors gracefully
  }
}

/**
 * Defaults to 'light-left' (Procreate convention: Highlight 100% on left -> Shadow 0% on right)
 * for iPad Procreate artists, while allowing 1-tap toggle to Photoshop 'dark-left'.
 */
export function loadRampDirection(): GradientRampDirection {
  if (typeof window === 'undefined') return 'light-left';
  try {
    const saved = window.localStorage.getItem(RAMP_DIR_STORAGE_KEY);
    return saved === 'dark-left' ? 'dark-left' : 'light-left';
  } catch {
    return 'light-left';
  }
}

export function saveRampDirection(direction: GradientRampDirection): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RAMP_DIR_STORAGE_KEY, direction);
  } catch {
    // Ignore storage errors
  }
}

const AUTO_RANGE_STORAGE_KEY = 'chromamap_auto_range_v1';

/**
 * Persists Auto-Range Luminance Anchoring preference (default ON):
 * Anchors synthesized gradient stops onto each PSD layer's real pixel luminance range [p5..p95].
 */
export function loadAutoRange(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = window.localStorage.getItem(AUTO_RANGE_STORAGE_KEY);
    return saved === '0' ? false : true;
  } catch {
    return true;
  }
}

export function saveAutoRange(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AUTO_RANGE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}
