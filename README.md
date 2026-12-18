<div align="center">

# ChromaMap

**客制化插画色卡智能识色 & PSD 实时渐变映射工坊**

专为 **iPad（Safari / PWA + Apple Pencil）** 与桌面端画师设计的模板换色工作流工具。<br/>
纯前端本地处理 · 持续部署成本 **¥0/月** · 200MB+ 大型 Procreate PSD 流式解析不崩内存

[![Live App](https://img.shields.io/badge/Live-chromamap.pages.dev-e08b5f?style=flat-square)](https://chromamap.pages.dev)
[![React 19](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![TypeScript 7](https://img.shields.io/badge/TypeScript-7-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Effect-TS v4](https://img.shields.io/badge/Effect--TS-v4-18181b?style=flat-square)](https://effect.website/)
[![Vite 8](https://img.shields.io/badge/Vite-8-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![WebGL2](https://img.shields.io/badge/Renderer-WebGL2%2060fps-72b38c?style=flat-square)](#)

[在线体验（内置示例工程）](https://chromamap.pages.dev) · [核心工作流](#核心工作流) · [图层命名与双轨识别](#2-双轨-psd-图层语义识别与防误涂保护) · [部署与 iPad 使用](#持续部署与-ipad-使用指南)

</div>

---

## 为什么做 ChromaMap？

接客制化模板（换色 / 改色）单时，画师经常需要反复在色卡图与分层 PSD 之间来回切换：
1. **色卡千奇百怪**：有的是画满小人且叠着半透明文字备注/水印/花边的例图，有的是带统一彩色边框的圆圈色卡表（还可能包含纯白色块、绿粉双色条纹挑染、共用图例 `右边为阴影部分`）。
2. **Procreate PSD 巨大且命名杂乱**：动辄 200MB+，图层常叫 `照片 3 副本 2` ~ `照片 3 副本 9`，还混杂着**线稿、眼眶里的眼泪、角色背后的整体投影阴影、发光层**，一键换色极易误染。
3. **调色繁琐**：手动吸色、反复微调渐变映射亮暗区间（尤其是银白发/深黑发底模）、在 iPad 上来回导出导入耗时耗力。

**ChromaMap** 把整套流程收敛成一个轻量、零月租、开箱即用的 Web Studio，所有 PSD 像素处理与原分辨率导出 100% 在设备本地完成，不上传你的源文件。

---

## 核心特性

### 1. 智能识色卡（兼容简笔画小人 + 带边框色块表）
- **三态版式识别**：同时支持 **简笔画 / Q 版小人例图**、**带统一描边边框与下方文字标注的色块表**（自动合并同部位的 `头发 + 阴影 + 阴影2` 或 `衣服1/配饰1` 左固有色+右阴影圆圈），以及 **混合色卡**。
- **防偏色本地像素精校**：大模型只负责理解语义部位与坐标，绝不直接信任 AI 猜测的 HEX —— 所有色值均由本地 Canvas 在 **OKLab** 色彩空间从原图 PNG 精确吸取。
- **精准处理细节与废色**：
  - 自动屏蔽水印（如 `@画师署名`）、说明文字、顶部花边与统一圆环装饰描边（`wasteColors`），并将单主文字备注自动汇总到整体备注与对应部位备注。
  - 明确保留带边框色块中的**纯白色块**（如白衬衫）与**单圆多条纹撞色**（如双色挑染）。
- **防漏色复核（疑似遗漏色）**：全局扫描前景有效色域，将未被归类的重要色块高亮提示，点击即可在图上定位并一键收录。
- **零 Key 本地离线引擎**：不填任何 API Key 也能直接使用本地 OKLab 聚类 + 放大镜吸管（带 iPad 手指/Apple Pencil 防遮挡偏移）。

### 2. 双轨 PSD 图层语义识别与防误涂保护
- **轨道 A — 0 Token 模糊连接符命名解析**：支持任意分隔符与全角数字模糊匹配，例如：
  - `头发-前`、`头发—前`、`头发——后`、`头发－挑染`、`头发_前`
  - `配饰-1`、`配饰——２`、`服饰－3`（自动提取编号槽位并与色卡 `衣服1`/`配饰2` 精准对齐）
- **轨道 B — Contact Sheet 网格拼图 AI 识图层 + 模板指纹永久缓存**：
  - 遇到 `照片 3 副本 X` 等未命名图层时，自动将最多 15 个图层拼成 **1 张 `1024×1024` 编号网格图**（附带整图原貌、淡底定位参考、Z 轴层级高低、不透明度与画面占比），**1 次低成本调用**即可识别整套模板所有部位。
  - 按 PSD 几何结构生成**不依赖文件名的模板指纹**并缓存至本地：以后同一模板给不同单主换色时直接命中缓存，**0 Token 秒开**。
- **特殊图层自动保护**：一键套用时自动识别并保护 **`线稿·保护`**、**`眼泪·保护`**（眼眶眼泪/泪光/眼高光）、**`背后投影·保护`**（头发/身体背后的整体投影阴影）、**`阴影·保护`**、**`特效·保护`**（`screen`/`dodge` 发光层）与 **`背景·保护`**，绝不误染；点击任意图层标签徽标还可展开行内编辑器微调并写入模板缓存。

### 3. WebGL2 60fps 实时渐变映射（Procreate 原生习惯）
- **默认 Procreate 方向（亮左 · 暗右）**：贴合 Procreate 画师肌肉记忆，一键切换至 Photoshop / CSP（暗左 · 亮右），仅切换编辑方向不改变画面色效。
- **明度自适应锚定（Auto-Range）**：解析 PSD 时自动统计每个图层不透明像素的真实明度区间 `[p5–p95]`，套用渐变映射时自动把色标对齐到该层的实际明度范围，彻底解决白发底模发灰或深发底模发死的问题。
- **丰富插画调色控制**：OKLab 平滑 / sRGB 经典插值、4 种插画预设曲线（自然影调 / 赛璐璐 / 深邃线稿 / 原色保留）、混合强度、保持原明度层次、分屏原图对比、画布点选直达图层。
- **60 步手势合并撤回 / 重做（`⌘Z` / `⇧⌘Z` / `Ctrl+Y`）**：拖动渐变色标、调节滑块、吸色、一键套用、修改图层语义标签、开关图层可见性全部纳入统一历史栈，连续拖动自动合并为单步撤回。

### 4. 200MB+ 大型 PSD 流式解析引擎（专为 iPad Safari 优化）
- **零主线程拷贝**：以磁盘句柄 `Blob` 直传 Web Worker，避免移动端大数组内存翻倍。
- **逐层流式解码 + 透明边紧裁切**：采用 `ag-psd` 的 `useRawData: true` 按层解码并立刻裁切 Procreate 导出的整画布透明留白，可将 500MB+ 解压体积的 24 层 PSD 预览内存压缩至数 MB 级别，解析过程实时显示进度（`解析 X/Y`）。
- **100% 原分辨率无损导出**：
  - **分层 `.psd`**：未修改图层走零重编码 `rawData` 直通，仅对启用渐变映射的图层按原分辨率烘焙（可选保留「原色隐藏备份图层」），导入 Procreate / CSP / PS 完整保留分组、剪贴蒙版与混合模式。
  - **高清 `.png`**：流式合成原分辨率成图，支持透明底或纯色底。
  - **Procreate `.swatches`**：一键打包分类精准色板文件，iPad 直接导入 Procreate。

---

## 核心工作流

```mermaid
flowchart LR
    A["导入分层 PSD / PSB · Web Worker 流式解析"] --> B{"双轨图层语义识别"}
    B -->|"规范/模糊命名"| B1["0 Token 自动打标 (头发——前 / 配饰-1)"]
    B -->|"通用默认名 (照片 3 副本 X)"| B2["1 张网格拼图 AI 识图 + 模板指纹本地缓存"]
    C["导入色卡 PNG / JPG · 小人例图 / 边框色块表"] --> D["通用 VLM / 离线 OKLab + 原图像素精校 & 防漏扫色"]
    B1 --> E["智能槽位配对 & 保护层隔离 (跳过线稿 / 眼泪 / 背后投影)"]
    B2 --> E
    D --> E
    E --> F["Auto-Range 明度锚定一键套用 & WebGL2 实时微调"]
    F --> G["原分辨率导出 · 分层 PSD / 高清 PNG / .swatches"]
```

---

## 通用视觉 AI 接口支持

支持在界面右上角 **「AI 接口」** 中自由切换以下服务（配置仅保存在本机 `localStorage`）：

| 协议 / 预设 | 适用场景 |
| --- | --- |
| **Google Gemini（原生）** | 默认推荐 `gemini-3.5-flash-lite`（也可切换 `gemini-3.8-flash` / `gemini-4-hydrogen` 等），成本极低 |
| **通义千问 Qwen-VL（百炼）** | 国内直连，中文手写/印刷备注识别准确 |
| **硅基流动 SiliconFlow** | 国内直连，支持多款开源视觉大模型 |
| **火山方舟 · 豆包视觉** | 国内直连，接入自定义推理接入点 |
| **OpenRouter 聚合网关** | 单一 Key 自由切换 Gemini / GPT-4o / Claude / Qwen-VL |
| **自建 Cloudflare Worker 代理** | 部署内置的 [`cloudflare-worker/proxy.ts`](./cloudflare-worker/proxy.ts)，凭共享口令免配 Key 给朋友用 |
| **自定义 OpenAI 兼容接口** | 兼容任意 OneAPI / NewAPI / 本地 Ollama / LM Studio |

---

## 技术栈与项目结构

- **前端与状态**：React 19 · TypeScript 7 · Vite 8 · Vanilla CSS（无 Tailwind，中性灰色彩准确工作台） · `vite-plugin-pwa`
- **异步管线与 Schema**：Effect-TS v4（超时控制、指数退避重试、`Schema.decodeUnknownEffect` 严格校验）
- **PSD 与图像渲染**：`ag-psd` v34（流式 `rawData` + Web Worker） · WebGL2 1D LUT 渐变映射着色器 · CPU 流式原分辨率烘焙合成器 · `fflate`（`.swatches` 打包）
- **代码质量**：`oxlint` · `vitest`

```text
src/
├── App.tsx                        # 主工作台状态编排、模板缓存联动与快捷键
├── core/
│   ├── color/                     # OKLab 色彩空间、精准采色器、防漏扫色、Auto-Range 渐变、.swatches
│   ├── psd/                       # 流式 PSD Worker 解析/导出、模糊连接符语义解析、Contact Sheet 拼图
│   ├── vision/                    # 通用 VLM 客户端、色卡/图层 Prompt 与 Effect Schema
│   ├── pipeline/                  # Effect-TS 识色与语义配对主管线
│   └── __tests__/                 # 管线、流式大 PSD、模糊命名、边框色块与特殊图层单测
├── renderer/
│   ├── webglRenderer.ts           # WebGL2 实时分层合成与渐变映射 LUT 渲染器
│   └── compositorCpu.ts           # 流式 CPU 合成器（WebGL 降级与原分辨率 PNG 导出）
├── state/
│   ├── useStudioHistory.ts        # 60 步手势合并 Undo / Redo 历史栈
│   ├── templateCache.ts           # 基于 PSD 结构指纹的语义缓存
│   └── settingsStorage.ts         # AI 预设、Procreate 渐变方向与 Auto-Range 偏好持久化
├── demo/                          # 内置紫发少女分层 PSD 与色卡例图生成器
└── ui/                            # 响应式三栏工坊 UI（桌面 / iPad 横屏 / iPad 分屏）
cloudflare-worker/                 # 可选免 Key 共享口令代理 Worker
```

---

## 本地开发与测试

需要 Node.js 20+：

```bash
npm install
npm run dev      # 启动本地开发服务器
npm run lint     # oxlint 静态检查
npm test         # 运行 Vitest 单元测试
npm run build    # TypeScript 编译检查 + Vite 生产与 PWA 构建
```

---

## 持续部署与 iPad 使用指南

### 零成本部署

- **Cloudflare Pages（推荐 · 私有仓库免费 · 国内 iPad 访问更稳）**：
  1. 在 Cloudflare Dashboard 选择 **Workers & Pages → Create → Pages**，连接此仓库。
  2. 构建命令填写 `npm run build`，构建输出目录填写 `dist`。
  3. 之后每次推送至 `main` 自动免费部署。
- **GitHub Pages（已内置 Workflow）**：
  1. 在仓库 **Settings → Pages → Source** 选择 **GitHub Actions**。
  2. 推送到 `main` 后，[`.github/workflows/deploy-pages.yml`](./.github/workflows/deploy-pages.yml) 自动执行测试、构建与发布。

### 在 iPad 上以类原生 App 方式使用
1. 使用 **iPad Safari** 打开 https://chromamap.pages.dev（或你自己部署的域名）。
2. 点击顶部工具栏的 **分享** 按钮 → **添加到主屏幕**。
3. 从主屏幕打开即可获得全屏沉浸式画师工作台，支持 Apple Pencil 精准吸色、双指缩放平移，以及与 Procreate 分屏协作。
