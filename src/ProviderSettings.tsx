import React, { useState } from 'react';
import type { Snapshot } from '../shared/models';
import { defaultProvider, providerLabels, providerPreset, type ModelProvider } from '../shared/providers';
import './providers.css';

const api = window.aside;
const errorText = (error: Error) => error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
export function ProviderSettings({ snapshot }: { snapshot: Snapshot }) {
  const saved = snapshot.state.preferences.provider ?? defaultProvider();
  const [provider, setProvider] = useState<ModelProvider>({ ...saved, model: saved.kind === 'codex' ? '' : snapshot.state.preferences.model || saved.model });
  const [path, setPath] = useState(snapshot.state.preferences.codexPath);
  const [key, setKey] = useState('');
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState('');
  const { runtime } = snapshot;
  const preset = providerPreset(provider.kind);
  const dirty = Boolean(key.trim()) || path.trim() !== snapshot.state.preferences.codexPath ||
    JSON.stringify(provider) !== JSON.stringify({ ...saved, model: saved.kind === 'codex' ? '' : snapshot.state.preferences.model || saved.model });
  const disabled = !api || working || runtime.status === 'connecting' || runtime.modelTest?.status === 'testing' ||
    snapshot.state.conversations.some(item => item.activeTurn) || Boolean(snapshot.terminal?.running);
  const update = (input: Partial<ModelProvider>) => { setProvider(current => ({ ...current, ...input })); setNotice(''); };
  const perform = async (operation: () => Promise<void>) => {
    setWorking(true); setNotice('');
    try { await operation(); } catch (error: any) { setNotice(errorText(error)); }
    finally { setWorking(false); }
  };
  return <div className="provider-settings">
    <label>模型服务<select aria-label="模型服务" disabled={disabled} value={provider.kind} onChange={event => {
      const kind = event.target.value as ModelProvider['kind'];
      setProvider(kind === saved.kind ? { ...saved, model: kind === 'codex' ? '' : snapshot.state.preferences.model || saved.model } : defaultProvider(kind));
      setKey(''); setNotice('');
    }}>{Object.entries(providerLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
    {provider.kind !== 'codex' && <>
      <label>服务地址<input aria-label="模型服务地址" disabled={disabled || Boolean(preset && !preset.editableAddress)} value={provider.baseUrl}
        onChange={event => update({ baseUrl: event.target.value })} placeholder="https://your-provider.example/v1" /></label>
      <label>模型名称{preset
        ? <select aria-label="服务模型" disabled={disabled} value={provider.model} onChange={event => update({
          model: event.target.value, images: preset.models.find(model => model.id === event.target.value)?.images ?? false
        })}>
          {preset.models.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}</select>
        : <input aria-label="服务模型" disabled={disabled} value={provider.model} onChange={event => update({ model: event.target.value })} placeholder="模型 ID" />}</label>
      <label>API Key<input aria-label="模型 API Key" type="password" autoComplete="off" spellCheck={false} disabled={disabled} value={key}
        onChange={event => setKey(event.target.value)} placeholder="留空沿用此服务已保存的密钥" /></label>
      {provider.kind === 'custom' && <label className="provider-images"><input type="checkbox" disabled={disabled} checked={provider.images}
        onChange={event => update({ images: event.target.checked })} />模型支持图片输入</label>}
      <p>通过 Codex 调用服务的 Responses API，保留 Agent 工具与审批。密钥由系统钥匙串加密保护，独立保存在本机。</p>
      {preset && <><p>{preset.keyHint}</p><p>{provider.images ? `${provider.model} 支持截图与图片。`
        : `此模型仅支持文字；截图请选择 ${preset.models.find(model => model.images)?.id}。`}</p></>}
    </>}
    <label>Codex 可执行文件<input aria-label="Codex 可执行文件" disabled={disabled} value={path} onChange={event => setPath(event.target.value)} placeholder="/opt/homebrew/bin/codex" /></label>
    {provider.kind === 'codex' && <p>沿用本机 Codex 登录与配置，支持现有 ChatGPT 订阅。</p>}
    <div className="runtime-detail"><span>{runtime.version || '未连接'}</span><span>{runtime.account || '尚未读取服务状态'}</span></div>
    {runtime.error && <pre className="settings-error">{runtime.error}</pre>}
    <div className="settings-actions">
      <button className="primary" disabled={disabled} onClick={() => api && void perform(async () => {
        try { await api.configureProvider({ provider, codexPath: path, apiKey: key.trim() || undefined }); setNotice('配置已保存，Codex 已连接；可测试模型。'); }
        finally { setKey(''); }
      })}>{working ? '处理中…' : '保存并连接'}</button>
      <button disabled={disabled || dirty || runtime.status !== 'ready'} onClick={() => api && void perform(() => api.testProvider())}>测试模型</button>
      {provider.kind === 'codex' && <button disabled={disabled || dirty} onClick={() => api && void perform(() => api.login())}>登录 ChatGPT</button>}
    </div>
    {notice && <p role="status" className="provider-notice">{notice}</p>}
    {!dirty && runtime.modelTest && <p role="status" className="provider-notice">
      {runtime.modelTest.status === 'testing' ? '正在发送真实模型请求…' : runtime.modelTest.status === 'passed'
        ? '模型测试通过：已收到真实回复。' : `模型测试失败：${runtime.modelTest.error}`}
    </p>}
    <p>测试模型会发送一条简短请求，使用该服务的额度。</p>
  </div>;
}
