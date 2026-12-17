import { Download, FileImage, Layers, Loader2, Palette, X } from 'lucide-react';
import { useState } from 'react';
import type { ColorPart, PsdDocumentModel } from '../../core/types.ts';

interface ExportModalProps {
  readonly open: boolean;
  readonly doc: PsdDocumentModel | null;
  readonly parts: readonly ColorPart[];
  readonly activeMapCount: number;
  readonly isExporting: 'psd' | 'png' | 'swatches' | null;
  readonly onExportPsd: (keepOriginalBackup: boolean) => void;
  readonly onExportPng: (backgroundColor: string | null) => void;
  readonly onExportSwatches: () => void;
  readonly onClose: () => void;
}

export function ExportModal({
  open,
  doc,
  parts,
  activeMapCount,
  isExporting,
  onExportPsd,
  onExportPng,
  onExportSwatches,
  onClose,
}: ExportModalProps) {
  const [keepBackup, setKeepBackup] = useState(true);
  const [pngBg, setPngBg] = useState<string | null>(null);

  if (!open || !doc) return null;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="导出 PSD、PNG 与 Procreate 色板">
      <div className="modal-sheet">
        <div className="modal-header">
          <h2>原分辨率导出中心</h2>
          <button type="button" className="btn btn-icon-sm btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="callout">
            当前文档：<strong>{doc.fileName}</strong>（原始分辨率{' '}
            <span style={{ fontFamily: 'var(--font-mono)' }}>
              {doc.width} × {doc.height}px
            </span>
            ，已配置 <strong>{activeMapCount}</strong> 个渐变映射图层）。导出过程全部在本地 Worker 以 100% 原始分辨率计算。
          </div>

          {/* 1. Layered PSD Export */}
          <div className="part-item" style={{ padding: 14, gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Layers size={16} style={{ color: 'var(--accent)' }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>导出分层 PSD（Procreate 完美兼容）</div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                    按原分辨率将渐变映射直接烘焙到对应图层像素，导入 Procreate / CSP / PS 不会丢效果。
                  </div>
                </div>
              </div>
            </div>

            <label className="toggle-row" style={{ cursor: 'pointer', paddingTop: 2 }}>
              <span>同时保留「原色隐藏备份图层」（方便在 Procreate 里随时微调或对比）</span>
              <input
                type="checkbox"
                checked={keepBackup}
                onChange={(e) => setKeepBackup(e.target.checked)}
              />
            </label>

            <button
              id="btn-export-psd-confirm"
              type="button"
              className="btn btn-accent"
              disabled={isExporting !== null}
              onClick={() => onExportPsd(keepBackup)}
            >
              {isExporting === 'psd' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              <span>{isExporting === 'psd' ? '正在原分辨率烘焙分层 PSD…' : '下载分层 PSD'}</span>
            </button>
          </div>

          {/* 2. High-Res PNG Export */}
          <div className="part-item" style={{ padding: 14, gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <FileImage size={16} style={{ color: 'var(--ink-primary)' }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>导出原分辨率成图 PNG</div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                  按原始尺寸合成所有可见图层、混合模式与剪贴蒙版，适合直接发给单主确认。
                </div>
              </div>
            </div>

            <div className="segmented" aria-label="PNG 导出底色">
              {(
                [
                  [null, '透明底'],
                  ['#FFFFFF', '纯白底'],
                  ['#F2EFF4', '柔和浅底'],
                ] as const
              ).map(([bg, label]) => (
                <button
                  key={label}
                  type="button"
                  className={`seg-btn ${pngBg === bg ? 'active' : ''}`}
                  onClick={() => setPngBg(bg)}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              id="btn-export-png-confirm"
              type="button"
              className="btn btn-primary-ivory"
              disabled={isExporting !== null}
              onClick={() => onExportPng(pngBg)}
            >
              {isExporting === 'png' ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
              <span>{isExporting === 'png' ? '正在渲染原分辨率 PNG…' : '下载高清 PNG'}</span>
            </button>
          </div>

          {/* 3. Procreate Swatches Bonus Export */}
          <div className="part-item" style={{ padding: 14, gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Palette size={16} style={{ color: 'var(--ok)' }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    附赠：导出 Procreate 色板 (`.swatches`)
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                    把已识别的分类精准色号打包为 Procreate 原生色板文件，iPad 点击即可直接导入。
                  </div>
                </div>
              </div>
              <button
                id="btn-export-swatches-confirm"
                type="button"
                className="btn btn-surface"
                disabled={parts.length === 0 || isExporting !== null}
                onClick={onExportSwatches}
              >
                <Download size={13} />
                <span>下载色板</span>
              </button>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
