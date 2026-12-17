# ChromaMap — 客制化插画色卡智能识色 & PSD 渐变映射工坊

专为 **iPad（Safari / PWA + Apple Pencil）** 与桌面端画师打造的客制化模板换色工具。**纯前端运行、持续部署成本 ¥0**，所有 PSD 解析、实时渐变映射与原分辨率导出全部在设备本地完成。

## 核心能力

- **分层 PSD 本地解析与编辑（`ag-psd` + Web Worker）**：完整保留图层分组、剪贴蒙版、混合模式与透明度；iPad 端自动采用降采样预览防内存溢出，导出时按 100% 原分辨率烘焙。
- **色卡智能识色 + 废色屏蔽 + 防漏色复核（Effect-TS 管线）**：
  - **通用视觉 AI 接口（OpenAI 兼容 + Google Gemini 原生）**：自动按 **头发（前发 / 后发 / 挑染）**、**身体与五官（皮肤 / 眼睛）**、**服饰**、**装饰** 分类识别，读取色卡上的备注字样，自动过滤水印文字/边框等废色，并与 PSD 图层智能配对。
  - **防偏色本地精校**：绝不依赖大模型盲猜 Hex 色号，所有颜色均由本地 Canvas 在 OKLab 空间直接从 PNG 原像素采样。
  - **防漏色复核（疑似遗漏色）**：全局扫描前景有效色块，将未被归类的颜色高亮提醒，一键收录不遗漏。
  - **零 Key 离线引擎**：未配置 API Key 时可直接使用本地 OKLab 聚类引擎 + 放大镜吸管手动补采。
- **WebGL2 实时渐变映射（Gradient Map）**：
  - 60fps GPU 实时拖拽调色，支持 OKLab 平滑 / sRGB 经典插值、4 种插画影调预设（自然影调 / 赛璐璐 / 深邃线稿 / 原色保留）、混合强度、明度保留与左右分屏原图对比。
- **原分辨率双格式导出 + Procreate 色板**：
  - **分层 PSD**：原分辨率烘焙渐变映射像素（可选保留「原色隐藏备份图层」），导入 Procreate / CSP / PS 完全不丢效果。
  - **高清 PNG**：原分辨率合成成图，支持透明底或纯色底。
  - **Procreate `.swatches`**：一键打包分类精准色号，iPad 直接打开导入 Procreate。

## 本地开发

```bash
npm install
npm run dev
npm test
npm run build
```

## 持续部署（¥0 / 月）

### 方案 A：Cloudflare Pages（推荐 · 国内 iPad 访问更稳 · 私有仓库也免费）
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → 绑定此 GitHub 仓库。
2. 构建命令填 `npm run build`，输出目录填 `dist`。
3. 之后每次 `git push` 自动免费上线。

### 方案 B：GitHub Pages（已内置自动化 Workflow）
1. 在 GitHub 仓库进入 **Settings → Pages → Source**，选择 **GitHub Actions**。
2. 推送代码到 `main` 分支后，`.github/workflows/deploy-pages.yml` 会自动测试、构建并部署。

### 给朋友在 iPad 上使用（类原生体验）
1. 在 iPad Safari 打开部署后的网址，点击分享按钮 → **添加到主屏幕**，即可全屏像原生 App 一样使用，并支持与 Procreate 分屏。
2. **可选免 Key 代理**：若不想让朋友自行申请 API Key，可部署仓库内的 `cloudflare-worker/proxy.ts`（Cloudflare 免费版每天 10 万次请求），设置你们的共享口令后朋友即可零配置使用 AI 识图。
