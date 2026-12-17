import type { VisionProtocol, VisionProviderConfig } from '../core/types.ts';

const STORAGE_KEY = 'chromamap_vlm_config_v1';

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
    badge: '推荐 · 有免费额度',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    hint: '适合直接填 Google AI Studio API Key，视觉识图快且极便宜。',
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
    defaultModel: 'google/gemini-2.5-flash',
    hint: '一个 Key 自由切换 Gemini / GPT-4o / Claude / Qwen-VL。',
  },
  {
    id: 'cf-proxy',
    name: '自建 Cloudflare 代理 (朋友免配 Key)',
    badge: '零成本共享',
    protocol: 'openai-compatible',
    baseUrl: 'https://your-worker.your-subdomain.workers.dev/v1',
    defaultModel: 'gemini-2.5-flash',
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
  model: 'gemini-2.5-flash',
  proxyPasscode: '',
};

export function loadVisionConfig(): VisionProviderConfig {
  if (typeof window === 'undefined') return DEFAULT_VISION_CONFIG;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_VISION_CONFIG;
    const parsed = JSON.parse(raw) as Partial<VisionProviderConfig>;
    return {
      presetId: parsed.presetId ?? DEFAULT_VISION_CONFIG.presetId,
      protocol: parsed.protocol === 'openai-compatible' ? 'openai-compatible' : 'gemini',
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_VISION_CONFIG.baseUrl,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : DEFAULT_VISION_CONFIG.model,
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
