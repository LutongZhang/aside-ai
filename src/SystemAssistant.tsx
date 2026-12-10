import React, { useEffect, useRef, useState } from 'react';
import type { Conversation, Message, Snapshot } from '../shared/models';
import { blocks } from './blocks';
import { Icon } from './Icon';
import './system.css';

const api = window.aside;
export function SystemProposalCard({ conversation, message, onError }: { conversation: Conversation; message: Message; onError: (text: string) => void }) {
  const proposal = message.systemProposal;
  const [busy, setBusy] = useState(false);
  if (!proposal || proposal.target.adapter !== 'accessibility') return null;
  return <section className="system-proposal">
    <div className="system-proposal-title"><strong>修改建议</strong><span>{({ ready: '待应用', applying: '正在应用', applied: '已应用', conflict: '需重新选区', uncertain: '请核对原应用' })[proposal.status]}</span></div>
    <pre>{proposal.replacement || '（删除选中文本）'}</pre>
    {proposal.error && <p className="system-error">{proposal.error}</p>}
    <button className="primary" disabled={!api || busy || proposal.status !== 'ready' || !proposal.target.writable} onClick={async () => {
      if (!api) return;
      setBusy(true);
      try { await api.applySystemProposal({ conversationId: conversation.id, proposalId: proposal.id, mode: 'write' }); }
      catch (error: any) { onError(error.message); }
      finally { setBusy(false); }
    }}>{busy ? '正在应用…' : proposal.status === 'applied' ? '已写入原应用' : '应用到原应用'}</button>
    {proposal.status === 'applied' && <small>由 {proposal.target.app} 编辑；请在原应用中保存，撤销也在原应用中完成。</small>}
  </section>;
}
export function SystemAssistant() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, setSelected] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const reader = useRef<HTMLDivElement>(null);
  const discussions = snapshot?.state.conversations.filter(item => item.systemTarget || item.systemAssistant) ?? [];
  const conversation = discussions.find(item => item.id === selected) ?? discussions.at(-1);
  const draftId = conversation?.id ?? '';
  const status = snapshot?.system;
  const ready = snapshot?.runtime.status === 'ready';
  const act = async (work: () => Promise<unknown>) => { try { await work(); } catch (error: any) { setNotice(error.message); } };
  const send = async () => {
    const raw = drafts[draftId] ?? '', text = raw.trim();
    if (!api || !ready || sending || conversation?.activeTurn || !text) return;
    setSending(true); setNotice('');
    try {
      let target = conversation;
      if (!target) {
        target = await api.systemCreate();
        const id = target.id;
        setSelected(id);
        setDrafts(current => ({ ...current, [id]: raw, '': '' }));
        await api.systemDraft({ id, text: raw });
        await api.systemDraft({ id: '', text: '' });
      }
      const id = target.id;
      await api.send({ id, text, mode: 'read' });
      setDrafts(current => {
        if (current[id]?.trim() !== text) return current;
        void act(() => api.systemDraft({ id, text: '' }));
        return { ...current, [id]: '' };
      });
    } catch (error: any) { setNotice(error.message); }
    finally { setSending(false); }
  };
  useEffect(() => {
    if (!api) return;
    void api.snapshot().then(value => { setSnapshot(value); setDrafts(value.state.systemDrafts ?? {}); });
    return api.subscribe(event => {
      if (event.type === 'snapshot') setSnapshot(event.snapshot);
      if (event.type === 'system-discussion') setSelected(event.id);
      if (event.type === 'notice') setNotice(event.text);
    });
  }, []);
  useEffect(() => { reader.current?.scrollTo({ top: reader.current.scrollHeight }); }, [conversation?.id, conversation?.messages.at(-1)?.text]);
  return <div className="system-shell">
    <header className="system-header"><span>Aside<span className="brand-period">.</span> <em>原文旁的助手</em></span><button title="收起助手" onClick={() => api && void api.systemHide()}><Icon name="close" size={16} /></button></header>
    <div className="system-toolbar">
      <select aria-label="独立讨论" value={conversation?.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {!discussions.length && <option value="">系统助手</option>}
        {discussions.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
      </select>
      <button title="新建讨论" disabled={!api || sending} onClick={async () => {
        if (!api || sending) return;
        setSending(true);
        try { const created = await api.systemCreate(); setSelected(created.id); setNotice(''); }
        catch (error: any) { setNotice(error.message); }
        finally { setSending(false); }
      }}><Icon name="plus" size={16} /></button>
    </div>
    <div className="system-reader" ref={reader}>
      {!status?.enabled && <section className="system-onboarding"><h2>在你工作的地方，讨论。</h2><p>直接在下方提问即可。启用系统助手后，Codex 会读取当前 Office 文件和选区，按你的要求直接编辑文档。</p><button className="primary" disabled={!api} onClick={() => api && void act(() => api.systemEnable(true))}>启用系统助手</button></section>}
      {status?.enabled && !status.trusted && !conversation?.systemFile && <section className="system-onboarding"><h2>在原应用中使用助手</h2><p>Office 通过自动化权限读取完整文件和当前选区。其他文字应用需要在 macOS「隐私与安全性 → 辅助功能」中授权 Aside。</p><button className="primary" onClick={() => api && void act(() => api.systemPermission())}>打开权限设置</button><button onClick={() => api && void act(() => api.systemRefresh())}>已授权，重新检查</button></section>}
      {status?.enabled && status.trusted && !conversation && <section className="system-onboarding"><h2>直接提问，或在原文旁讨论。</h2><p>在原应用选中内容后按 <kbd>⌘⇧Enter</kbd>。通用文字应用还可使用选区旁的「问 Aside」。</p><p>Word、Excel、PPT 支持完整文件上下文和直接编辑；Excel 可选择空单元格、多区域或整行整列。</p></section>}
      {conversation?.systemFile ? <section className="system-reference"><div><strong>{conversation.systemFile.app}</strong><span>{conversation.systemFile.selection.label}</span></div><small title={conversation.systemFile.path}>{conversation.systemFile.path}</small>{conversation.systemFile.selection.text && <blockquote>{conversation.systemFile.selection.text}</blockquote>}<small>完整文件上下文 · 每次发送更新选区 · 直接编辑</small></section> : conversation?.systemTarget && <section className="system-reference"><div><strong>{conversation.systemTarget.app}</strong><span>{conversation.systemTarget.label}</span></div><small title={conversation.systemTarget.document}>{conversation.systemTarget.document}</small><blockquote>{conversation.systemTarget.text}</blockquote><small>固定的原文引用 · 每条讨论独立保留历史</small></section>}
      {conversation?.messages.map(message => <article className={`system-message ${message.role}`} key={message.id}>
        <div className="system-message-label">{message.role === 'user' ? '你' : 'Aside'}{message.status === 'failed' || message.status === 'interrupted' ? ' · 未完成' : ''}</div>
        {message.role === 'user' ? <p>{message.text}</p> : blocks(message.text, message.id).map(block => <p className={block.kind} key={block.id}>{block.text}</p>)}
        <SystemProposalCard conversation={conversation} message={message} onError={setNotice} />
        {message.fileEdit && <small className={message.fileEdit.error ? 'system-error' : 'system-file-result'}>{message.fileEdit.error ?? (message.fileEdit.changed ? '已修改文件 · Office 已同步' : '已读取文件 · 本轮未修改')}</small>}
      </article>)}
      {conversation?.activeTurn && <p className="system-working"><span className="status-dot" /> {conversation.systemFile ? 'Codex 正在处理文档…' : 'Codex 正在思考…'}</p>}
      {conversation?.error && <p className="system-error">{conversation.error}</p>}
      {status?.error && <p className="system-error">{status.error}</p>}
      {!ready && <div className="system-onboarding"><p>{snapshot?.runtime.error ?? '正在连接本机 Codex…'}</p><button disabled={!api || snapshot?.runtime.status === 'connecting'} onClick={() => api && void act(() => api.connect())}>连接 Codex</button></div>}
    </div>
    {notice && <div className="system-notice" role="status">{notice}<button title="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={14} /></button></div>}
    <form className="system-composer" onSubmit={event => {
      event.preventDefault(); void send();
    }}>
      <textarea aria-label="向 Aside 提问" placeholder="直接提问，或说说你想怎样修改…" value={drafts[draftId] ?? ''} disabled={!api || sending}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); event.currentTarget.form?.requestSubmit();
        }
      }} onChange={event => {
        const text = event.target.value, id = draftId;
        setDrafts(current => ({ ...current, [id]: text }));
        if (api) void act(() => api.systemDraft({ id, text }));
      }} />
      <div><small>{conversation?.systemFile ? '直接修改当前文档 · Enter 发送' : conversation?.systemTarget?.adapter === 'accessibility' ? '建议由你确认后应用' : 'Enter 发送 · Shift+Enter 换行'}</small>{conversation?.activeTurn ? <button type="button" onClick={() => api && void act(() => api.interrupt(conversation.id))}>停止</button> : <button className="primary" disabled={!ready || sending || !drafts[draftId]?.trim()}>发送</button>}</div>
    </form>
  </div>;
}
export function SystemBubble() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  useEffect(() => {
    if (!api) return;
    void api.snapshot().then(setSnapshot);
    return api.subscribe(event => { if (event.type === 'snapshot') setSnapshot(event.snapshot); });
  }, []);
  return <button className="system-bubble" disabled={!snapshot?.system?.selection} onClick={() => {
    const id = snapshot?.system?.selection?.id;
    if (id && api) void api.systemDiscuss(id).catch(() => {});
  }}><Icon name="chat" size={14} /> 问 Aside</button>;
}
