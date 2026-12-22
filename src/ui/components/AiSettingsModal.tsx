import { Effect } from 'effect';
import { CheckCircle2, Loader2, ShieldCheck, X } from 'lucide-react';
import { useState } from 'react';
import type { VisionProtocol, VisionProviderConfig } from '../../core/types.ts';
import { isVlmConfigured, testVlmConnectionEffect } from '../../core/vision/vlmClient.ts';
import { VISION_PROVIDER_PRESETS } from '../../state/settingsStorage.ts';

interface AiSettingsModalProps {
  readonly open: boolean;
  readonly config: VisionProviderConfig;
  readonly onSave: (next: VisionProviderConfig) => void;
  readonly onClose: () => void;
}

export function AiSettingsModal({
  open,
  config,
  onSave,
  onClose,
}: AiSettingsModalProps) {
  const [draft, setDraft] = useState<VisionProviderConfig>(config);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  if (!open) return null;

  const activePreset = VISION_PROVIDER_PRESETS.find((p) => p.id === draft.presetId);

  const handleSelectPreset = (presetId: string) => {
    const preset = VISION_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setDraft((prev) => ({
      ...prev,
      presetId: preset.id,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
    }));
    setTestResult(null);
  };

  const handleTest = async () => {
    if (!isVlmConfigured(draft)) {
      setTestResult({ ok: false, text: '请先填写 API Key（或代理口令）、Base URL 和模型名。' });
      return;
    }
    setTesting(true);
    setTestResult(null);
    const outcome = await Effect.runPromise(
      testVlmConnectionEffect(draft).pipe(
        Effect.map((text) => ({ ok: true, text })),
        Effect.catch((err) => Effect.succeed({ ok: false, text: err.message })),
      ),
    );
    setTesting(false);
    setTestResult(outcome);
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="通用视觉 AI 接口配置">
      <div className="modal-sheet">
        <div className="modal-header">
          <h2>通用视觉 AI 接口配置（BYOK · 零运维成本）</h2>
          <button type="button" className="btn btn-icon-sm btn-ghost" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="callout">
            <strong style={{ color: 'var(--ink-primary)' }}>工作原理（防偏色 · 防漏色）：</strong>
            视觉大模型仅负责看懂色卡上的身体/头发/装饰部位、提取手写或印刷文字备注、屏蔽废色字样并匹配 PSD 图层；
            <strong>真实 Hex 色号由本地 Canvas 从 PNG 原像素精确吸取</strong>，绝不依赖 AI 盲猜色号。
            即使不填任何 Key，也可免费使用内置的「本地离线 OKLab 引擎」。
          </div>

          <div className="form-field">
            <span className="form-label">快速选择常见服务商预设</span>
            <div className="preset-grid">
              {VISION_PROVIDER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`preset-card ${draft.presetId === preset.id ? 'selected' : ''}`}
                  onClick={() => handleSelectPreset(preset.id)}
                >
                  <span className="preset-name">{preset.name}</span>
                  <span className="preset-badge">{preset.badge}</span>
                </button>
              ))}
            </div>
            {activePreset && (
              <span style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                {activePreset.hint}
              </span>
            )}
          </div>

          <div className="form-field">
            <span className="form-label">接口协议</span>
            <div className="segmented">
              {(
                [
                  ['gemini', 'Google Gemini 原生 REST'],
                  ['openai-compatible', 'OpenAI 兼容 Chat Completions'],
                ] as readonly [VisionProtocol, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`seg-btn ${draft.protocol === id ? 'active' : ''}`}
                  onClick={() => setDraft((prev) => ({ ...prev, protocol: id }))}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="vlm-base-url">
              <span>API Base URL</span>
            </label>
            <input
              id="vlm-base-url"
              type="url"
              className="form-input"
              value={draft.baseUrl}
              onChange={(e) => setDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
              placeholder="https://api.openai.com/v1"
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="vlm-model">
              <span>视觉模型 ID</span>
            </label>
            <input
              id="vlm-model"
              type="text"
              className="form-input"
              value={draft.model}
              onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
              placeholder="gemini-helium / gemini-3.5-flash-lite / qwen-vl-max-latest"
            />
            {draft.protocol === 'gemini' && (
              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                {(
                  [
                    ['gemini-helium', 'Gemini 氦 (默认)'],
                    ['gemini-3.5-flash-lite', '3.5 Flash-Lite (超省)'],
                    ['gemini-3.8-flash', '3.8 Flash'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn btn-sm ${draft.model.trim() === id ? 'btn-accent' : 'btn-surface'}`}
                    style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                    onClick={() => setDraft((prev) => ({ ...prev, model: id }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="vlm-api-key">
              <span>API Key（仅保存在当前设备的浏览器本地）</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--ok)', fontSize: 11 }}>
                <ShieldCheck size={12} />
                不经过第三方后端
              </span>
            </label>
            <input
              id="vlm-api-key"
              type="password"
              className="form-input"
              value={draft.apiKey}
              onChange={(e) => setDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
              placeholder={
                draft.presetId === 'cf-proxy'
                  ? '使用自建 Cloudflare 代理时可留空，填写下方口令即可'
                  : 'sk-... 或 AIza...'
              }
            />
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="vlm-passcode">
              <span>代理访问口令（可选 · 用于给朋友免 Key 使用自建 Cloudflare Worker）</span>
            </label>
            <input
              id="vlm-passcode"
              type="password"
              className="form-input"
              value={draft.proxyPasscode}
              onChange={(e) => setDraft((prev) => ({ ...prev, proxyPasscode: e.target.value }))}
              placeholder="未部署自建代理则留空"
            />
          </div>

          {testResult && (
            <div className={`callout ${testResult.ok ? 'ok' : 'danger'}`}>
              {testResult.text}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-surface"
            disabled={testing}
            onClick={handleTest}
          >
            {testing ? <Loader2 size={14} className="spin" /> : <CheckCircle2 size={14} />}
            <span>测试连通性</span>
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            id="btn-save-ai-config"
            type="button"
            className="btn btn-accent"
            onClick={() => {
              onSave(draft);
              onClose();
            }}
          >
            保存配置
          </button>
        </div>
      </div>
    </div>
  );
}
