import { Duration, Effect, Schedule, Schema } from 'effect';
import { VisionApiError, VisionSchemaError } from '../errors.ts';
import { buildPsdContactSheets } from '../psd/contactSheet.ts';
import {
  PART_CATEGORIES,
  type LayerSemanticTag,
  type PsdDocumentModel,
  type PsdLayerNode,
  type VisionProviderConfig,
} from '../types.ts';
import { buildGeminiGenerationConfig, extractJsonObjectString } from './vlmClient.ts';

const VlmLayerItemSchema = Schema.Struct({
  cellNumber: Schema.Number,
  category: Schema.Literals(PART_CATEGORIES),
  subPart: Schema.String,
  label: Schema.String,
  role: Schema.Literals(['paint', 'lineart', 'effect', 'background']),
  slotIndex: Schema.optionalKey(Schema.Number),
  confidence: Schema.optionalKey(Schema.Number),
});

const VlmLayerSheetResponseSchema = Schema.Struct({
  layers: Schema.Array(VlmLayerItemSchema),
});

const LAYER_SYSTEM_PROMPT = [
  '你是二次元 PSD 分层语义识别助手，仅输出严格 JSON。',
  '图片是 4×4 网格拼图：左上第一格为整图原貌，其余 `#1,#2...` 格用 18% 淡化底图做定位、100% 实色+橙框标出单个图层。',
  '结合视觉位置 + 层级（靠底/中层/靠顶）+ 混合模式/不透明度/占比判别每个编号，输出：',
  '{"layers":[{"cellNumber":1,"category":"hair|body|clothing|accessory|other","subPart":"前发|后发|挑染|皮肤|眼睛|腮红/唇色|上衣/主体|裙摆/下装|内衬/辅色|头饰/发饰|蝴蝶结/丝带|宝石/金属|配饰/装饰|线稿|眼泪/泪光|背后投影/阴影|阴影叠色|高光|背景/特效","label":"简短中文标签","role":"paint|lineart|effect|background","slotIndex":1,"confidence":0.92}]}',
  '特殊保护层必须准确识别防误染：',
  '1. 眼眶眼泪/泪光/瞳孔高光（靠顶、极小亮斑）→ `category:"other",subPart:"眼泪/泪光",role:"effect"`（绝非眼睛 paint）。',
  '2. 人物或整片头发背后的柔和整体阴影/投影（靠底、常低透明度或 multiply）→ `category:"other",subPart:"背后投影/阴影",role:"effect"`（绝非后发/皮肤）。',
  '3. 局部阴影叠色/发光高光 → `role:"effect"`；纯线稿/睫毛线 → `role:"lineart"`；纸底背景 → `role:"background"`。',
  '4. 多件服饰/配饰用 `slotIndex`(1,2,3...) 区分。',
].join('\n');

function buildHeaders(config: VisionProviderConfig, includeBearer: boolean): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (includeBearer && config.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${config.apiKey.trim()}`;
  }
  if (config.proxyPasscode.trim()) {
    headers['X-Proxy-Passcode'] = config.proxyPasscode.trim();
  }
  return headers;
}

async function callSingleSheetVlm(
  config: VisionProviderConfig,
  base64: string,
  mimeType: string,
  userPrompt: string,
  signal: AbortSignal,
): Promise<string> {
  if (config.protocol === 'gemini') {
    const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
    const modelId = config.model.trim().replace(/^models\//, '');
    const keyParam = config.apiKey.trim() ? `?key=${encodeURIComponent(config.apiKey.trim())}` : '';
    const endpoint = `${cleanBase}/models/${encodeURIComponent(modelId)}:generateContent${keyParam}`;
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: buildHeaders(config, false),
      signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: LAYER_SYSTEM_PROMPT }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: userPrompt },
              { inline_data: { mime_type: mimeType, data: base64 } },
            ],
          },
        ],
        generationConfig: buildGeminiGenerationConfig(modelId, {
          jsonMode: true,
          thinkingPreference: 'minimal',
        }),
      }),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new VisionApiError({
        message: `Gemini 图层识别返回 HTTP ${resp.status}: ${text.slice(0, 180)}`,
        status: resp.status,
        retryable: resp.status === 429 || resp.status >= 500,
      });
    }
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return (json.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('\n');
  }

  const cleanBase = config.baseUrl.trim().replace(/\/+$/, '');
  const endpoint = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const modelName = config.model.trim();
  const isGeminiModern = /gemini-(helium|4[-.]|3\.)/i.test(modelName);

  const makeBody = (withJsonFormat: boolean) =>
    JSON.stringify({
      model: modelName,
      ...(!isGeminiModern ? { temperature: 0.1 } : {}),
      ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: LAYER_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeType};base64,${base64}`, detail: 'high' },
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
  if (resp.status === 400) {
    const errText = await resp.text();
    if (/response_format|json_object/i.test(errText)) {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(config, true),
        body: makeBody(false),
        signal,
      });
    } else {
      throw new VisionApiError({
        message: `视觉 API 图层识别参数错误 (400): ${errText.slice(0, 180)}`,
        status: 400,
        retryable: false,
      });
    }
  }
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new VisionApiError({
      message: `视觉 API 图层识别返回 HTTP ${resp.status}: ${text.slice(0, 180)}`,
      status: resp.status,
      retryable: resp.status === 429 || resp.status >= 500,
    });
  }
  const json = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => c.text ?? '').join('\n');
  return '';
}

/**
 * Identifies ambiguous / unnamed PSD layers (e.g. "照片 3 副本 5") via numbered 1024×1024 Contact Sheet(s).
 * Uses Effect-TS retry + strict Schema validation and returns semantic tags keyed by layer ID.
 */
export function identifyPsdLayersViaVlmEffect(
  config: VisionProviderConfig,
  doc: PsdDocumentModel,
  targetLayers: readonly PsdLayerNode[],
): Effect.Effect<
  { readonly tags: Record<string, LayerSemanticTag>; readonly sheetCount: number },
  VisionApiError | VisionSchemaError
> {
  return Effect.gen(function* () {
    const sheets = buildPsdContactSheets(doc, targetLayers);
    const resultTags: Record<string, LayerSemanticTag> = {};

    for (const sheet of sheets) {
      const catalogText = sheet.items
        .map(
          (item) =>
            `#${item.cellNumber}: 原图层名="${item.name}" | 层级=${item.stackPosition} | 混合模式=${item.blendMode} | 不透明度=${Math.round(item.opacity * 100)}% | 占比≈${Math.max(1, Math.round(item.coverageRatio * 100))}%${item.clipping ? ' (剪贴蒙版)' : ''}${item.dominantHex ? ` | 均色=${item.dominantHex}` : ''}`,
        )
        .join('\n');

      const userPrompt = [
        `请识别拼图中编号 #${sheet.items[0].cellNumber} 至 #${sheet.items[sheet.items.length - 1].cellNumber} 的各个 PSD 图层（注意区分眼眶里的眼泪/泪光、人物或头发背后的整体投影阴影与普通填色层）：`,
        catalogText,
      ].join('\n');

      const rawText = yield* Effect.tryPromise({
        try: async () => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 55_000);
          try {
            return await callSingleSheetVlm(
              config,
              sheet.base64,
              sheet.mimeType,
              userPrompt,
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
          return new VisionApiError({
            message: cause instanceof Error ? cause.message : String(cause),
            retryable: true,
            cause,
          });
        },
      }).pipe(
        Effect.retry({
          schedule: Schedule.exponential(Duration.millis(900)),
          times: 2,
          while: (err) => err._tag === 'VisionApiError' && err.retryable,
        }),
      );

      const jsonStr = extractJsonObjectString(rawText);
      const parsed = yield* Effect.try({
        try: () => JSON.parse(jsonStr) as unknown,
        catch: (cause) =>
          new VisionSchemaError({
            message: 'AI 图层识别返回的内容不是有效 JSON',
            rawText: rawText.slice(0, 260),
            cause,
          }),
      });

      const decoded = yield* Schema.decodeUnknownEffect(VlmLayerSheetResponseSchema)(parsed).pipe(
        Effect.mapError(
          (cause) =>
            new VisionSchemaError({
              message: 'AI 图层识别 JSON 字段不符合 Schema 预期',
              rawText: jsonStr.slice(0, 260),
              cause,
            }),
        ),
      );

      const itemByCell = new Map(sheet.items.map((it) => [it.cellNumber, it]));
      for (const entry of decoded.layers) {
        const matchedItem = itemByCell.get(entry.cellNumber);
        if (!matchedItem) continue;
        resultTags[matchedItem.layerId] = {
          category: entry.category,
          subPart: entry.subPart || '其他部件',
          slotIndex: entry.slotIndex,
          label: entry.label || entry.subPart,
          role: entry.role,
          source: 'vlm',
          confidence: Math.max(0, Math.min(1, entry.confidence ?? 0.86)),
        };
      }
    }

    return { tags: resultTags, sheetCount: sheets.length };
  });
}
