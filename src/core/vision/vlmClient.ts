import { Duration, Effect, Schedule, Schema } from 'effect';
import { VisionApiError, VisionSchemaError } from '../errors.ts';
import type { LayerSemanticTag, PsdLayerNode, VisionProviderConfig } from '../types.ts';
import { buildVisionSystemPrompt, buildVisionUserPrompt } from './prompt.ts';
import { VlmAnalysisResponseSchema, type VlmAnalysisResponse } from './schema.ts';

/**
 * Downscales the color card image into a crisp ~960px JPEG base64 string for fast,
 * low-token VLM requests while keeping small Chinese table headers legible.
 */
export function encodeImageForVlm(
  imageData: ImageData,
  maxDimension = 960,
): { readonly base64: string; readonly mimeType: 'image/jpeg' } {
  const { width, height } = imageData;
  const scale = Math.max(width, height) > maxDimension ? maxDimension / Math.max(width, height) : 1;
  const dstW = Math.max(1, Math.round(width * scale));
  const dstH = Math.max(1, Math.round(height * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const sCtx = srcCanvas.getContext('2d');
  if (sCtx) {
    sCtx.putImageData(imageData, 0, 0);
  }

  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = dstW;
  dstCanvas.height = dstH;
  const dCtx = dstCanvas.getContext('2d');
  if (dCtx) {
    dCtx.fillStyle = '#FFFFFF';
    dCtx.fillRect(0, 0, dstW, dstH);
    dCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);
  }

  const dataUrl = dstCanvas.toDataURL('image/jpeg', 0.82);
  srcCanvas.width = 0;
  srcCanvas.height = 0;
  dstCanvas.width = 0;
  dstCanvas.height = 0;

  const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  return { base64, mimeType: 'image/jpeg' };
}

/**
 * Builds an API-compliant `generationConfig` for Gemini REST calls:
 * - On Gemini Helium & Gemini 3/4 models, omits deprecated `temperature` and sets an
 *   efficient `thinkingConfig.thinkingLevel` (`LOW` / `MINIMAL`) to avoid paying for
 *   excessive default `HIGH` reasoning tokens.
 * - On legacy Gemini 2.x models, keeps `temperature: 0.15` without `thinkingLevel`.
 */
export function buildGeminiGenerationConfig(
  modelId: string,
  options: {
    readonly jsonMode: boolean;
    readonly thinkingPreference: 'minimal' | 'low';
    readonly maxOutputTokens?: number;
  },
): Record<string, unknown> {
  const clean = modelId.trim().toLowerCase().replace(/^models\//, '');
  const isHelium = /^gemini-helium\b/.test(clean);
  const isGemini3Or4 =
    isHelium || /^gemini-4[-.]/.test(clean) || /^gemini-3(\.\d+)?[-.]/.test(clean);

  const cfg: Record<string, unknown> = {};
  if (options.jsonMode) {
    cfg.responseMimeType = 'application/json';
  }
  if (isGemini3Or4) {
    // Only Gemini Helium & <= 3.6 Flash accept MINIMAL; 3.8 Flash / 4-Hydrogen use LOW.
    const level =
      options.thinkingPreference === 'minimal' &&
      (isHelium || /^gemini-3\.[0-6]-flash\b/.test(clean))
        ? 'MINIMAL'
        : 'LOW';
    cfg.thinkingConfig = { thinkingLevel: level };
  } else {
    cfg.temperature = 0.15;
  }
  if (typeof options.maxOutputTokens === 'number') {
    cfg.maxOutputTokens = options.maxOutputTokens;
  }
  return cfg;
}

/**
 * Extracts a JSON object cleanly even if a VLM wraps it in markdown fences or prose.
 */
export function extractJsonObjectString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function buildHeaders(config: VisionProviderConfig, includeBearer: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (includeBearer && config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  if (config.proxyPasscode.trim()) {
    headers['X-Proxy-Passcode'] = config.proxyPasscode.trim();
  }
  return headers;
}

async function callOpenAiCompatible(
  config: VisionProviderConfig,
  systemPrompt: string,
  userPrompt: string,
  base64: string,
  mimeType: string,
  signal: AbortSignal,
): Promise<string> {
  const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const modelName = config.model.trim();
  const isGeminiModern = /gemini-(helium|4[-.]|3\.)/i.test(modelName);

  const makeBody = (withJsonFormat: boolean) =>
    JSON.stringify({
      model: modelName,
      ...(!isGeminiModern ? { temperature: 0.15 } : {}),
      ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${base64}`,
                detail: 'high',
              },
            },
          ],
        },
      ],
    });

  let resp = await fetch(endpoint, {
    method: 'POST',
    headers: buildHeaders(config, true),
    body: makeBody(true),
    signal,
  });

  // Some OpenAI-compatible gateways reject response_format for vision models — retry once cleanly without it
  if (resp.status === 400) {
    const errBody = await resp.text();
    if (/response_format|json_object/i.test(errBody)) {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(config, true),
        body: makeBody(false),
        signal,
      });
    } else {
      throw new VisionApiError({
        message: `视觉 API 请求参数错误 (400): ${errBody.slice(0, 220)}`,
        status: 400,
        retryable: false,
      });
    }
  }

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    const retryable = resp.status === 429 || resp.status >= 500;
    throw new VisionApiError({
      message: `视觉 API 返回 HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ''}`,
      status: resp.status,
      retryable,
    });
  }

  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c) => c.text ?? '').join('\n');
  }
  throw new VisionSchemaError({
    message: 'API 响应中缺少 choices[0].message.content 字段',
    rawText: JSON.stringify(json).slice(0, 300),
  });
}

async function callGeminiNative(
  config: VisionProviderConfig,
  systemPrompt: string,
  userPrompt: string,
  base64: string,
  mimeType: string,
  signal: AbortSignal,
): Promise<string> {
  const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
  const modelId = config.model.trim().replace(/^models\//, '');
  const keyParam = config.apiKey.trim()
    ? `?key=${encodeURIComponent(config.apiKey.trim())}`
    : '';
  const endpoint = `${cleanBase}/models/${encodeURIComponent(modelId)}:generateContent${keyParam}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: buildHeaders(config, false),
    signal,
    body: JSON.stringify({
      system_instruction: {
        parts: [{ text: systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [
            { text: userPrompt },
            {
              inline_data: {
                mime_type: mimeType,
                data: base64,
              },
            },
          ],
        },
      ],
      generationConfig: buildGeminiGenerationConfig(modelId, {
        jsonMode: true,
        thinkingPreference: 'low',
      }),
    }),
  });

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    const retryable = resp.status === 429 || resp.status >= 500;
    throw new VisionApiError({
      message: `Gemini API 返回 HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 200)}` : ''}`,
      status: resp.status,
      retryable,
    });
  }

  const json = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const parts = json.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? '').join('\n').trim();
  if (!text) {
    throw new VisionSchemaError({
      message: 'Gemini 响应中未包含文本内容（可能触发安全拦截或空响应）',
      rawText: JSON.stringify(json).slice(0, 300),
    });
  }
  return text;
}

export function isVlmConfigured(config: VisionProviderConfig): boolean {
  const hasEndpoint = config.baseUrl.trim().length > 0 && config.model.trim().length > 0;
  const hasAuth = config.apiKey.trim().length > 0 || config.proxyPasscode.trim().length > 0;
  return hasEndpoint && hasAuth;
}

/**
 * Effect-TS Universal Vision API call with automatic AbortController timeout,
 * selective exponential retry for transient 429/5xx failures, and strict Effect Schema decoding.
 */
export function requestVlmAnalysisEffect(
  config: VisionProviderConfig,
  imageData: ImageData,
  psdLayers: readonly PsdLayerNode[],
  layerTags?: Record<string, LayerSemanticTag>,
): Effect.Effect<VlmAnalysisResponse, VisionApiError | VisionSchemaError> {
  const systemPrompt = buildVisionSystemPrompt();
  const userPrompt = buildVisionUserPrompt(psdLayers, layerTags);
  const { base64, mimeType } = encodeImageForVlm(imageData, 960);

  const singleAttempt = Effect.tryPromise({
    try: async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 55_000);
      try {
        if (config.protocol === 'gemini') {
          return await callGeminiNative(
            config,
            systemPrompt,
            userPrompt,
            base64,
            mimeType,
            controller.signal,
          );
        }
        return await callOpenAiCompatible(
          config,
          systemPrompt,
          userPrompt,
          base64,
          mimeType,
          controller.signal,
        );
      } finally {
        clearTimeout(timer);
      }
    },
    catch: (cause): VisionApiError | VisionSchemaError => {
      if (cause instanceof VisionApiError || cause instanceof VisionSchemaError) {
        return cause;
      }
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        return new VisionApiError({
          message: '视觉模型请求超时（55 秒），请检查网络或尝试更快的轻量模型（如 Flash）',
          retryable: true,
          cause,
        });
      }
      return new VisionApiError({
        message: `网络请求失败（可能存在 CORS 限制或离线）：${cause instanceof Error ? cause.message : String(cause)}`,
        retryable: true,
        cause,
      });
    },
  });

  const rawTextEffect = singleAttempt.pipe(
    Effect.retry({
      schedule: Schedule.exponential(Duration.millis(900)),
      times: 2,
      while: (err) => err._tag === 'VisionApiError' && err.retryable,
    }),
  );

  return Effect.gen(function* () {
    const rawText = yield* rawTextEffect;
    const jsonString = extractJsonObjectString(rawText);

    const parsedJson = yield* Effect.try({
      try: () => JSON.parse(jsonString) as unknown,
      catch: (cause) =>
        new VisionSchemaError({
          message: '模型返回的内容不是有效的 JSON 格式',
          rawText: rawText.slice(0, 300),
          cause,
        }),
    });

    const decoded = yield* Schema.decodeUnknownEffect(VlmAnalysisResponseSchema)(parsedJson).pipe(
      Effect.mapError(
        (cause) =>
          new VisionSchemaError({
            message: '模型 JSON 字段不符合预期 Schema 结构',
            rawText: jsonString.slice(0, 300),
            cause,
          }),
      ),
    );

    return decoded;
  });
}

/**
 * Lightweight connection check (verifies endpoint reachability / API key / proxy passcode).
 */
export function testVlmConnectionEffect(
  config: VisionProviderConfig,
): Effect.Effect<string, VisionApiError> {
  return Effect.tryPromise({
    try: async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 18_000);
      try {
        if (config.protocol === 'gemini') {
          const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
          const modelId = config.model.trim().replace(/^models\//, '');
          const keyParam = config.apiKey.trim()
            ? `?key=${encodeURIComponent(config.apiKey.trim())}`
            : '';
          const endpoint = `${cleanBase}/models/${encodeURIComponent(modelId)}:generateContent${keyParam}`;
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: buildHeaders(config, false),
            signal: controller.signal,
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Reply with OK' }] }],
              generationConfig: buildGeminiGenerationConfig(modelId, {
                jsonMode: false,
                thinkingPreference: 'minimal',
                maxOutputTokens: 64,
              }),
            }),
          });
          if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            throw new Error(`HTTP ${resp.status}: ${text.slice(0, 140)}`);
          }
          return `连接成功（Gemini · ${modelId}）`;
        }

        const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
        const endpoint = cleanBase.endsWith('/chat/completions')
          ? cleanBase
          : `${cleanBase}/chat/completions`;
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: buildHeaders(config, true),
          signal: controller.signal,
          body: JSON.stringify({
            model: config.model.trim(),
            max_tokens: 8,
            messages: [{ role: 'user', content: 'Reply with OK' }],
          }),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status}: ${text.slice(0, 140)}`);
        }
        return `连接成功（OpenAI 兼容 · ${config.model}）`;
      } finally {
        clearTimeout(timer);
      }
    },
    catch: (cause) =>
      new VisionApiError({
        message: cause instanceof Error ? cause.message : String(cause),
        retryable: false,
        cause,
      }),
  });
}
