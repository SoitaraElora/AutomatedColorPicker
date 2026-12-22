import {
  Download,
  FileImage,
  FolderInput,
  Loader2,
  Redo2,
  RefreshCw,
  Settings2,
  Sparkles,
  Undo2,
  Wand2,
} from 'lucide-react';
import { useRef } from 'react';
import type { VisionProviderConfig } from '../../core/types.ts';
import { isVlmConfigured } from '../../core/vision/vlmClient.ts';

interface TopBarProps {
  readonly psdName: string | null;
  readonly cardName: string | null;
  readonly isParsingPsd: boolean;
  readonly parseProgress: { readonly completed: number; readonly total: number } | null;
  readonly isAnalyzing: boolean;
  readonly visionConfig: VisionProviderConfig;
  readonly activeMapCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly appVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly isCheckingUpdate: boolean;
  readonly onCheckUpdate: () => void;
  readonly onApplyUpdate: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onImportPsd: (file: File) => void;
  readonly onImportCard: (file: File) => void;
  readonly onLoadDemo: () => void;
  readonly onRunAnalysis: () => void;
  readonly onOpenAiSettings: () => void;
  readonly onOpenExport: () => void;
}

export function TopBar({
  psdName,
  cardName,
  isParsingPsd,
  parseProgress,
  isAnalyzing,
  visionConfig,
  activeMapCount,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  appVersion,
  latestVersion,
  updateAvailable,
  isCheckingUpdate,
  onCheckUpdate,
  onApplyUpdate,
  onUndo,
  onRedo,
  onImportPsd,
  onImportCard,
  onLoadDemo,
  onRunAnalysis,
  onOpenAiSettings,
  onOpenExport,
}: TopBarProps) {
  const psdInputRef = useRef<HTMLInputElement>(null);
  const cardInputRef = useRef<HTMLInputElement>(null);
  const aiReady = isVlmConfigured(visionConfig);

  const psdButtonLabel = isParsingPsd
    ? parseProgress && parseProgress.total > 0
      ? `解析 ${parseProgress.completed}/${parseProgress.total}`
      : '读取 PSD…'
    : psdName
      ? '更换 PSD'
      : '导入 PSD';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <defs>
                <linearGradient id="cmRamp" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#5C2D36" />
                  <stop offset="52%" stopColor="#E08B5F" />
                  <stop offset="100%" stopColor="#F5D7C6" />
                </linearGradient>
              </defs>
              <rect x="3" y="4" width="18" height="7" rx="3.5" fill="url(#cmRamp)" />
              <rect x="3" y="13.5" width="11" height="6.5" rx="3.25" fill="#F3F3F5" fillOpacity="0.88" />
              <circle cx="18.2" cy="16.75" r="3.1" fill="#E08B5F" />
            </svg>
          </div>
          <div>
            <div className="brand-title-row">
              <h1 className="brand-title">ChromaMap</h1>
              <button
                id="btn-app-version"
                type="button"
                className={`version-pill ${updateAvailable ? 'has-update' : ''}`}
                disabled={isCheckingUpdate}
                onClick={updateAvailable ? onApplyUpdate : onCheckUpdate}
                title={
                  updateAvailable
                    ? `发现新部署版本 (${latestVersion ?? '最新'})，点击立即刷新切换`
                    : `当前版本 ${appVersion}（点击检查是否有新部署）`
                }
              >
                {isCheckingUpdate
                  ? '检查中…'
                  : updateAvailable
                    ? `新版 ${latestVersion ?? ''}`.trim()
                    : appVersion}
              </button>
            </div>
            <span className="brand-sub">客制化色卡 · 渐变映射工坊</span>
          </div>
        </div>

        <input
          ref={psdInputRef}
          id="input-psd-file"
          type="file"
          accept=".psd,.psb,image/vnd.adobe.photoshop"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportPsd(file);
            e.target.value = '';
          }}
        />
        <input
          ref={cardInputRef}
          id="input-card-file"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onImportCard(file);
            e.target.value = '';
          }}
        />

        <button
          id="btn-import-psd"
          type="button"
          className="btn btn-surface"
          disabled={isParsingPsd}
          onClick={() => psdInputRef.current?.click()}
          title={psdName ? `当前 PSD：${psdName}` : '导入分层 PSD / PSB 源文件'}
        >
          {isParsingPsd ? <Loader2 size={14} className="spin" /> : <FolderInput size={14} />}
          <span>{psdButtonLabel}</span>
        </button>

        <button
          id="btn-import-card"
          type="button"
          className="btn btn-surface"
          onClick={() => cardInputRef.current?.click()}
          title={cardName ? `当前色卡：${cardName}` : '导入 PNG / JPG 色卡例图'}
        >
          <FileImage size={14} />
          <span>{cardName ? '更换色卡' : '导入色卡'}</span>
        </button>

        <button
          id="btn-load-demo"
          type="button"
          className="btn btn-ghost hide-compact"
          disabled={isParsingPsd || isAnalyzing}
          onClick={onLoadDemo}
          title="载入内置紫发少女分层 PSD 与带备注文字的色卡例图"
        >
          <Wand2 size={14} />
          <span>示例工程</span>
        </button>
      </div>

      <div className="topbar-center">
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: 2,
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-panel)',
            border: '1px solid var(--border-hairline)',
          }}
          role="group"
          aria-label="撤回与重做"
        >
          <button
            id="btn-undo"
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ padding: '0 8px' }}
            disabled={!canUndo}
            onClick={onUndo}
            title={undoLabel ? `撤回：${undoLabel} (⌘Z / Ctrl+Z)` : '撤回 (⌘Z / Ctrl+Z)'}
            aria-label={undoLabel ? `撤回：${undoLabel}` : '撤回'}
          >
            <Undo2 size={14} />
            <span className="hide-compact">撤回</span>
          </button>
          <button
            id="btn-redo"
            type="button"
            className="btn btn-icon-sm btn-ghost"
            style={{ width: 28, height: 28 }}
            disabled={!canRedo}
            onClick={onRedo}
            title={redoLabel ? `重做：${redoLabel} (⇧⌘Z / Ctrl+Shift+Z)` : '重做 (⇧⌘Z / Ctrl+Shift+Z)'}
            aria-label={redoLabel ? `重做：${redoLabel}` : '重做'}
          >
            <Redo2 size={14} />
          </button>
        </div>

        <button
          id="btn-analyze-card"
          type="button"
          className="btn btn-accent"
          disabled={!cardName || isAnalyzing}
          onClick={onRunAnalysis}
          title="识别色卡部位与备注、屏蔽废色字样、检测疑似遗漏色并自动配对 PSD 图层"
        >
          {isAnalyzing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
          <span>{isAnalyzing ? '正在识色配对…' : '智能识色配对'}</span>
        </button>

        <button
          id="btn-ai-status"
          type="button"
          className="status-chip hide-compact"
          onClick={onOpenAiSettings}
          title="点击配置通用视觉 AI 接口（OpenAI 兼容 / Gemini / Cloudflare 代理）"
        >
          <span className={`status-dot ${aiReady ? 'ok' : 'warn'}`} />
          <span>{aiReady ? `AI · ${visionConfig.model}` : '本地离线 OKLab'}</span>
        </button>
      </div>

      <div className="topbar-right">
        {updateAvailable && (
          <button
            id="btn-app-update"
            type="button"
            className="btn btn-sm btn-accent"
            onClick={onApplyUpdate}
            title={`发现新部署版本 (${latestVersion ?? '最新'})，点击立即刷新切换`}
          >
            <RefreshCw size={13} />
            <span>更新新版</span>
          </button>
        )}

        <button
          id="btn-ai-settings"
          type="button"
          className="btn btn-ghost"
          onClick={onOpenAiSettings}
          title="配置通用视觉 AI 接口"
        >
          <Settings2 size={15} />
          <span className="hide-compact">AI 接口</span>
        </button>

        <button
          id="btn-open-export"
          type="button"
          className="btn btn-primary-ivory"
          disabled={!psdName}
          onClick={onOpenExport}
          title="原分辨率导出分层 PSD、高清 PNG 或 Procreate .swatches 色板"
        >
          <Download size={14} />
          <span>导出{activeMapCount > 0 ? ` (${activeMapCount})` : ''}</span>
        </button>
      </div>
    </header>
  );
}
