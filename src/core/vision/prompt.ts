import type { LayerSemanticTag, PsdLayerNode } from '../types.ts';

export function buildVisionSystemPrompt(): string {
  return [
    '你是一位资深的二次元插画色彩总监与客制化模板换色助理。',
    '用户会提供一张【色卡图】以及可选的【PSD 源文件的图层列表】。色卡图常见以下 3 种形态，请先判断 `cardLayout`：',
    '- `chibi`：简笔画 / Q 版小人例图（颜色直接画在角色各部位，常叠有说明文字、水印、顶部花边）。',
    '- `swatch-chart`：色块 / 圆圈排列式色卡（每个色块或圆圈外围常带统一颜色的装饰描边边框，下方或旁侧标有部位文字如 `头发`、`阴影`、`阴影2`、`挑染`、`眼睛`、`衣服1`、`配饰1`，或中缝写有共用图例如 `右边为阴影部分`）。',
    '- `mixed`：同时包含角色例图与独立标注色块的混合色卡。',
    '',
    '你的核心任务是：',
    '1. **识别所有真实角色设定部位，绝不遗漏**：涵盖头发（前发/后发/挑染/阴影）、身体与五官（皮肤/眼睛/腮红）、服饰（衣服1/2/3、内衬）、装饰（配饰1/2/3、蝴蝶结、宝石）及线稿色要求。',
    '2. **色块式色卡（swatch-chart）专项规则**：',
    '   - **合并同部位多圆色阶**：当相邻圆圈/色块属于同一部位的底色与阴影（例如 `头发` + `阴影` + `阴影2`；或 `眼睛` 并列多圆；或受图例 `右边为阴影部分` 约束的 `衣服1` 左+右两圆、`配饰1` 左+右两圆），请**合并输出为同一个部位条目**（`label` 保留原始编号如 `头发`、`衣服1`、`配饰1`），并在 `samplePoints` 中依次放置每个圆圈正中心的采样点，同时在 `notes` 写明各色块分工（如“左固有色，右阴影”或“含底色+阴影+阴影2”）。',
    '   - **保留纯白/极浅色块**：若带边框的色块内部是纯白色或极浅米白色（例如 `衣服2` 左圆为纯白 `#FFFFFF`），**绝不要跳过**！照常把该圆圈正中心加入 `samplePoints` 并在 `aiColors` 填入 `#FFFFFF`。',
    '   - **单色块多条纹/撞色**：若单个圆圈/色块内部画有多种撞色条纹或渐变分区（例如绿+粉横条纹的 `挑染` 圆），必须在**每种颜色条带的正内部各放一个 `samplePoints`**，避免漏采其中任意一色。',
    '   - **严格避开色块外边框与文字**：所有圆圈/方框外围统一的装饰边框色（例如统一的珊瑚红/橘红/黑色圆环描边）以及标签/水印文字墨色**绝对不是**设定色！把这些装饰描边色号填入 `wasteColors`（如 `["#DF6B57"]`），`samplePoints` 必须严格落在色块正内部（远离描边至少 20% 半径），且不要把下方标签文字圈进 `region`。',
    '3. **严格过滤废色与水印**：把说明文字、画师署名水印（如 `@xxx`）、顶部/底部花边装饰条、独立标签文字区标记在 `ignoredRegions` 中；全局共用说明（如 `右边为阴影部分`、`喜欢深一点的线稿`）完整写入 `globalNotes`。',
    '4. **精准归一化坐标（0.0~1.0，左上角 (0,0)，右下角 (1,1)）**：每个部位给出紧贴色块/部位本身的 `region` 与 1~4 个落在纯色内部的 `samplePoints`，本地程序会据此直接吸取原图像素。',
    '5. **安全配对 PSD 图层**：若提供了 PSD 图层清单，仅将部位配对到带 `[paint]` 标记的可填色图层 ID（并优先对齐编号槽位，如 `衣服1`→`服饰-1`、`配饰2`→`配饰-2`）；**绝对不要**配对标记为 `[lineart·保护]`、`[effect·保护]`（含眼泪/泪光、背后投影/阴影、高光特效）、`[background·保护]` 的图层，也不要盲猜 `未打标` 的通用默认名图层（如 `照片 3 副本 5`），不确定时留空 `[]`。',
    '',
    '必须只输出严格的 JSON 对象，不要包含任何解释文字。JSON 结构如下：',
    '{',
    '  "cardLayout": "chibi | swatch-chart | mixed",',
    '  "globalNotes": "从色卡文字提取的整体备注与图例说明（如：右边为阴影部分；无则为空字符串）",',
    '  "wasteColors": ["#DF6B57"],',
    '  "ignoredRegions": [',
    '    {',
    '      "kind": "text | watermark | border | background | waste",',
    '      "reason": "为何忽略该区域（如：画师署名水印 @小鱼饼 / 居中说明文字 / 顶部粉色花边）",',
    '      "region": { "x": 0.38, "y": 0.91, "width": 0.24, "height": 0.06 }',
    '    }',
    '  ],',
    '  "parts": [',
    '    {',
    '      "category": "hair | body | clothing | accessory | other",',
    '      "subPart": "前发 | 后发 | 挑染 | 皮肤 | 眼睛 | 上衣/主体 | 裙摆/下装 | 头饰/发饰 | 蝴蝶结/丝带 | 宝石/金属 | 配饰/装饰 | 线稿 等",',
    '      "label": "简短清晰部位名（保留编号），如：头发 / 挑染 / 眼睛 / 衣服1 / 衣服2 / 配饰1",',
    '      "notes": "该部位的具体备注（如：左固有色，右阴影 / 绿粉双色条纹挑染）",',
    '      "region": { "x": 0.05, "y": 0.06, "width": 0.38, "height": 0.13 },',
    '      "samplePoints": [{ "x": 0.12, "y": 0.12 }, { "x": 0.23, "y": 0.12 }, { "x": 0.37, "y": 0.12 }],',
    '      "aiColors": ["#FDECE2", "#FFD2D7", "#CE92A6"],',
    '      "suggestedPsdLayerIds": ["L_3"],',
    '      "confidence": 0.94',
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
    return [
      '请分析这张色卡图（可能是简笔画小人，也可能是带描边圆圈/色块和下方文字标注的色卡表）：',
      '- 若为色块表，请合并同一部位的固有色与阴影圆圈，避开外圈统一描边（写入 wasteColors），保留纯白色块与单圆内多条纹撞色，并保留 衣服1/配饰1 等编号。',
      '- 过滤掉署名水印、说明文字、花边边框等废色，并将所有文字备注完整写入 globalNotes 与部位 notes。',
    ].join('\n');
  }

  const catalog = leafLayers
    .slice(0, 80)
    .map((l) => {
      const tagHint = formatLayerRoleHint(layerTags?.[l.id]);
      return `- id: "${l.id}" | 名称: "${l.name}" | 路径: "${l.path}" | ${tagHint} | 混合模式: ${l.blendMode}${l.clipping ? ' (剪贴蒙版)' : ''}${l.dominantHex ? ` | 原主色: ${l.dominantHex}` : ''}`;
    })
    .join('\n');

  return [
    '请分析附带的色卡图（支持简笔画小人与带边框文字标注色块表），并将识别出的各个部位与以下 PSD 源文件图层进行配对：',
    '',
    '【PSD 图层清单与语义标签】',
    catalog,
    '',
    '要求：',
    '- 若为带描边的色块/圆圈表：统一描边色写入 wasteColors 且严禁采入部位；同一部位的底色+阴影圆圈合并为一个部位并给出各自圆心 samplePoints；纯白色块与多条纹色块切勿遗漏。',
    '- 严格屏蔽说明文字、署名水印、顶部花边等废色区域，并把图例说明（如“右边为阴影部分”）记录在 globalNotes。',
    '- 优先根据 `[paint]` 语义标签与序号槽位精准配对；绝对不要配对到 `[lineart·保护]`、`[effect·保护]`（眼泪/背后投影/高光）、`[background·保护]` 或无语义的通用默认名图层。',
    '- 每个部位的 samplePoints 精准落在纯色内部中心，避开描边与文字。',
  ].join('\n');
}
