import type { LayerSemanticTag, PsdLayerNode } from '../types.ts';

export function buildVisionSystemPrompt(): string {
  return [
    '你是二次元客制化换色色卡分析专家。输出严格 JSON（无解释文字）。',
    '先判断 `cardLayout`：`chibi`(简笔画小人) | `swatch-chart`(表格/方格/圆圈色卡) | `mixed`(混合)。',
    '',
    '【核心规则】',
    '1. **辨别文字与色块的对应方向（极关键！）**：',
    '   - 表格/圆圈色卡的标注文字可能在色块**正上方**（如方格上方紧贴 `底色/阴影1/阴影2/挑染/从上到下/睫毛`）、**正下方**（如圆圈下方紧贴 `头发/衣服1/配饰1/线稿/眼尾 and 眼角`），或**左侧跨行总标题**（如左侧写 `头发/眼睛/衣服/配饰`，其中 `衣服` 可能管辖下方相邻两行多组色块）。',
    '   - 必须依据**最小视觉间距**绑定：紧贴哪个色块就归哪个色块，多行表格绝不能把下面一行的上方文字错绑到上一行！同图可能混用（如方格文字在上、角落圆圈 `线稿` 或 `眼尾 and 眼角` 文字在下），逐块判定。',
    '2. **不写死子分类，忠实保留原色卡的细分用途与每格色点名**：',
    '   - `subPart` **不限死固定选项**，直接按色卡原文或最贴切的自然中文填写（如 `从上到下`、`眼尾与眼角`、`睫毛`、`前发`、`后发`、`挑染`、`衣服1`、`配饰`、`线稿` 等）。',
    '   - 同部位连续多格合并为 1 个部位，`samplePoints` 依次放每个色块正中心，并**为每个采样点写 `label`**（忠实反映色卡原标注或位置，**严禁强行套「主色/亮/暗」**！例如：`从上到下` 3 格依次标 `"上"`/`"中"`/`"下"`；`底色+阴影1+阴影2` 依次标 `"底色"`/`"阴影1"`/`"阴影2"`；`眼尾 and 眼角` 标 `"眼尾"`/`"眼角"`；绿粉双色挑染标 `"挑染1"`/`"挑染2"`）。',
    '   - 不同套装/独立元素分开输出并保留编号/原名（如 `衣服1/2/3/4`、`配饰1/2/3`、`眼睛1`/`眼睛2`、`挑染`、`睫毛`、`眼尾与眼角`、`线稿`）。',
    '3. **防漏色与避废色**：',
    '   - **纯白/极浅色块绝不跳过**（如白圆 `衣服2`、极浅紫白方格，照常标点并填 `#FFFFFF` 等）；',
    '   - **单块多色/条纹/分半色块**（如绿粉条纹 `挑染`、粉蓝对半 `眼尾 and 眼角`）：在每种纯色带内部各放 1 个带 `label` 的 `samplePoints`；',
    '   - **严格避开描边/投影/水印**：统一装饰描边色、卡片阴影灰填进 `wasteColors`；`samplePoints` 严落纯色内部（远离边框≥20%）；署名水印（如 `@小鱼饼`）、花边、纯文字备注区标入 `ignoredRegions`（注意：表格首行色块绝不是标题栏废色）。',
    '4. **完整提取备注**：',
    '   - 全局说明（如 `衣服和配饰可互通`、`右边为阴影部分`、竖排注释、整体偏好）全部写入 `globalNotes`；',
    '   - 局部说明（如 `从上到下`、`左固有色右阴影`、`底色+阴影1+阴影2`）写入对应部位的 `notes`。',
    '5. **安全配对 PSD 图层**：',
    '   - 若提供 PSD 清单，仅配对 `[paint]` 图层（对齐编号槽位）；**严禁**配对 `[lineart·保护]`、`[effect·保护]`（眼泪/背后投影/高光）、`[background·保护]` 或 `未打标` 默认名图层，不确定留空 `[]`。',
    '',
    '坐标均为 0.0~1.0（左上 0,0，右下 1,1）。JSON Schema：',
    '{"cardLayout":"chibi|swatch-chart|mixed","globalNotes":"整体备注(无则空串)","wasteColors":["#DF6B57"],"ignoredRegions":[{"kind":"text|watermark|border|background|waste","reason":"原因","region":{"x":0,"y":0,"width":0.1,"height":0.05}}],"parts":[{"category":"hair|body|clothing|accessory|other","subPart":"自由细分用途(按色卡原文如:底色与阴影/挑染/从上到下/睫毛/眼尾与眼角/衣服1/配饰/线稿)","label":"简短部位名(含编号)","notes":"部位备注","region":{"x":0,"y":0,"width":0.2,"height":0.1},"samplePoints":[{"x":0.1,"y":0.05,"label":"底色或上/中/下/眼尾等"}],"aiColors":["#AABBCC"],"suggestedPsdLayerIds":[],"confidence":0.95}]}',
  ].join('\n');
}

function formatLayerRoleHint(tag: LayerSemanticTag | undefined): string {
  if (!tag) return '未打标';
  if (tag.role === 'lineart') return `${tag.label}[lineart·保护]`;
  if (tag.role === 'effect') return `${tag.label}[effect·保护]`;
  if (tag.role === 'background') return `${tag.label}[background·保护]`;
  const slotSuffix = tag.slotIndex ? `#${tag.slotIndex}` : '';
  return `${tag.category}/${tag.subPart}${slotSuffix}[paint]`;
}

export function buildVisionUserPrompt(
  psdLayers: readonly PsdLayerNode[],
  layerTags?: Record<string, LayerSemanticTag>,
): string {
  const leafLayers = psdLayers.filter((l) => !l.isGroup && l.hasPixels);
  if (leafLayers.length === 0) {
    return '分析色卡：准确判断每块文字在上方还是下方、合并同部位色阶、识别多色分格与纯白色块、提取全部备注至 globalNotes/notes、过滤边框与水印。';
  }

  const catalog = leafLayers
    .slice(0, 80)
    .map((l) => {
      const tagHint = formatLayerRoleHint(layerTags?.[l.id]);
      const extra = [
        l.blendMode !== 'normal' ? l.blendMode : '',
        l.clipping ? 'clip' : '',
        l.dominantHex ?? '',
      ]
        .filter(Boolean)
        .join(',');
      return `${l.id}|${l.name}|${l.path}|${tagHint}${extra ? `|${extra}` : ''}`;
    })
    .join('\n');

  return [
    '分析色卡并仅配对到 `[paint]` PSD 图层（格式 id|name|path|tag|meta）：',
    catalog,
  ].join('\n');
}

