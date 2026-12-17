import type { LayerSemanticTag, PsdLayerNode } from '../types.ts';

export function buildVisionSystemPrompt(): string {
  return [
    '你是一位资深的二次元插画色彩总监与客制化模板换色助理。',
    '用户会提供一张【色卡图（通常是简笔画/Q版小人例图，上面常带有说明文字、水印、顶部花边/边框等“废色”区域）】以及可选的【PSD 源文件的图层列表】。',
    '你的核心任务是：',
    '1. 识别色卡上**真正属于角色设定的所有身体/服饰/装饰部位**，尽量不遗漏任何有效颜色（包括挑染、发尾渐变、眼睛瞳色、腮红、小饰品、宝石、线稿色要求等）。',
    '2. **严格过滤废色**：把色卡上用废颜色画出的说明文字、水印、顶部/底部装饰边框、背景波点或色块标号标记在 `ignoredRegions` 中，绝对不要把它们当成角色部位！',
    '3. 提取色卡图上的所有文字备注（例如“以设定颜色位置为主”“喜欢稍稍深一些的线稿”“挑染仅右侧”等），整段要求写入 `globalNotes`，具体针对某部位的要求写入对应部件的 `notes`。',
    '4. 精准给出每个部位在色卡图上的归一化坐标（0.0~1.0，左上角为 (0,0)，右下角为 (1,1)）：包含 `region` 包围盒与 1~3 个精确落在纯色块内部（避开文字与线稿边缘）的 `samplePoints` 采样点，本地程序会用这些坐标精确吸取原图像素。',
    '5. 若提供了 PSD 图层列表，将每个部位智能配对到最对应的【可填色 [paint]】PSD 图层 ID（填入 `suggestedPsdLayerIds`）；切勿配对标记为 `[lineart·保护]`、`[effect·保护]`、`[background·保护]` 的图层，也不要瞎猜没有任何语义标签的通用默认名（如 `照片 3 副本 5`），不确定的图层宁可留空 `[]`。',
    '',
    '必须只输出严格的 JSON 对象，不要包含任何 Markdown 代码块以外的解释文字。JSON 结构如下：',
    '{',
    '  "globalNotes": "从色卡文字提取的整体备注与注意事项（无则为空字符串）",',
    '  "ignoredRegions": [',
    '    {',
    '      "kind": "text | watermark | border | background | waste",',
    '      "reason": "为何忽略该区域（如：半透明说明文字 / 顶部粉色花边标题）",',
    '      "region": { "x": 0.0, "y": 0.0, "width": 1.0, "height": 0.12 }',
    '    }',
    '  ],',
    '  "parts": [',
    '    {',
    '      "category": "hair | body | clothing | accessory | other",',
    '      "subPart": "前发 | 后发 | 挑染 | 皮肤 | 眼睛 | 上衣/主体 | 裙摆/下装 | 头饰/发饰 | 蝴蝶结/丝带 | 宝石/金属 | 配饰/装饰 | 线稿 等",',
    '      "label": "简短清晰部位名，如：前发主色 / 红棕挑染 / 蝴蝶头饰",',
    '      "notes": "该部位的具体备注（色块位置、深浅倾向、渐变方向等）",',
    '      "region": { "x": 0.15, "y": 0.25, "width": 0.2, "height": 0.2 },',
    '      "samplePoints": [{ "x": 0.22, "y": 0.34 }, { "x": 0.26, "y": 0.38 }],',
    '      "aiColors": ["#4B2B2B", "#7A3B42"],',
    '      "suggestedPsdLayerIds": ["L_3"],',
    '      "confidence": 0.92',
    '    }',
    '  ]',
    '}',
  ].join('\n');
}

function formatLayerRoleHint(tag: LayerSemanticTag | undefined): string {
  if (!tag) return '语义标签: 未打标 (切勿盲猜)';
  if (tag.role === 'lineart') return `语义标签: ${tag.label} [lineart·保护]`;
  if (tag.role === 'effect') return `语义标签: ${tag.label} [effect·保护]`;
  if (tag.role === 'background') return `语义标签: ${tag.label} [background·保护]`;
  const slotSuffix = tag.slotIndex ? ` #${tag.slotIndex}` : '';
  return `语义标签: ${tag.category}/${tag.subPart}·${tag.label}${slotSuffix} [paint]`;
}

export function buildVisionUserPrompt(
  psdLayers: readonly PsdLayerNode[],
  layerTags?: Record<string, LayerSemanticTag>,
): string {
  const leafLayers = psdLayers.filter((l) => !l.isGroup && l.hasPixels);
  if (leafLayers.length === 0) {
    return '请分析这张色卡图，过滤掉文字/水印/边框等废色，按头发（前发/后发/挑染）、身体（皮肤/眼睛）、服饰、装饰与线稿分类列出所有有效部位、精确采样点与文字备注。';
  }

  const catalog = leafLayers
    .slice(0, 80)
    .map((l) => {
      const tagHint = formatLayerRoleHint(layerTags?.[l.id]);
      return `- id: "${l.id}" | 名称: "${l.name}" | 路径: "${l.path}" | ${tagHint} | 混合模式: ${l.blendMode}${l.clipping ? ' (剪贴蒙版)' : ''}${l.dominantHex ? ` | 原主色: ${l.dominantHex}` : ''}`;
    })
    .join('\n');

  return [
    '请分析附带的色卡图，并将识别出的各个部位与以下 PSD 源文件图层进行配对：',
    '',
    '【PSD 图层清单与语义标签】',
    catalog,
    '',
    '要求：',
    '- 严格区分并屏蔽图片上的说明文字、水印、顶部花边等废色区域。',
    '- 仔细检查头发（前发/后发/挑染）、皮肤、眼睛、衣服主色与辅色、蝴蝶结/头饰/宝石等细节，不要遗漏。',
    '- 优先根据 `[paint]` 语义标签精准配对；绝对不要把颜色配对到 `[lineart·保护]`、`[effect·保护]`、`[background·保护]` 或无语义的通用名图层（如 `照片 3 副本 X`）。',
    '- 如果图上有文字写到关于线稿颜色、发色深浅等偏好，请务必记录在 globalNotes 和对应部位的 notes 中。',
    '- 每个部位的 samplePoints 尽量落在干净的色块中心，避开覆盖文字。',
  ].join('\n');
}
