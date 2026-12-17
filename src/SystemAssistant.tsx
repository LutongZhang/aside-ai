import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Conversation, Message, Snapshot, Tool } from '../shared/models';
import { blocks } from './blocks';
import { Icon } from './Icon';
import { RequestCard } from './RequestCard';
import { AccessMenu } from './AccessMenu';
import { AsyncQuestions } from './AsyncQuestions';
import { PlanProgress, ToolDetails } from './ToolDetails';
import { currentSystemDiscussion, discussionDirectory, discussionTitle } from '../shared/system-discussions';
import { DiscussionChoice } from './DiscussionChoice';
import { ShortcutSettings } from './ShortcutSettings';
import { shortcutLabel, shortcutValues } from '../shared/shortcuts';
import { ScreenshotPreview } from './ScreenshotPreview';
import { AnnotatedText } from './AnnotatedText';
import { linkTarget } from './links';
import './system.css';

const api = window.aside;
function SystemFileResult({ conversation, message, onError }: { conversation: Conversation; message: Message; onError: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const result = message.fileEdit;
  if (!result || result.path.toLowerCase().endsWith('.xlsx')) return null;
  const latest = conversation.messages.filter(item => item.fileEdit?.path === result.path).at(-1) === message;
  const recover = async () => {
    if (!api) return;
    setBusy(true);
    try {
      const refreshed = await api.refreshSystemFile({ conversationId: conversation.id, messageId: message.id, action: 'retry' });
      onError(refreshed.error ?? '');
    }
    catch (error: any) { onError(error.message); }
    finally { setBusy(false); }
  };
  return <div className="system-file-result">
    <small className={result.error ? 'system-error' : ''}>{result.error ?? (result.changed
      ? ({ reopened: '已修改文件 · Office 已重新打开', closed: '已修改文件 · 原窗口已关闭' })[result.method!] ?? '已修改文件 · Office 已同步'
      : '已读取文件 · 本轮未修改')}</small>
    {latest && (result.status === 'pending' || result.status === 'error') && <div className="system-file-actions">
      <button disabled={!api || busy || !!conversation.activeTurn} onClick={() => void recover()}>{busy ? '正在刷新…' : '重试刷新'}</button>
    </div>}
  </div>;
}
export function SystemProposalCard({ conversation, message, onError }: { conversation: Conversation; message: Message; onError: (text: string) => void }) {
  const proposal = message.systemProposal;
  const [busy, setBusy] = useState(false);
  if (!proposal || proposal.target.adapter !== 'accessibility' || conversation.systemTarget?.adapter === 'screenshot') return null;
  return <section className="system-proposal">
    <div className="system-proposal-title"><strong>修改建议</strong><span>{({ ready: '待应用', applying: '正在应用', applied: '已应用', conflict: '需重新选区', uncertain: '请核对原应用' })[proposal.status]}</span></div>
    <pre>{proposal.replacement || '（删除选中文本）'}</pre>
    {proposal.error && <p className="system-error">{proposal.error}</p>}
    <button className="primary" disabled={!api || busy || proposal.status !== 'ready' || !proposal.target.writable} onClick={async () => {
      if (!api) return;
      setBusy(true);
      try { await api.applySystemProposal({ conversationId: conversation.id, proposalId: proposal.id }); }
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
  const [capturing, setCapturing] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [settings, setSettings] = useState(false);
  const [toolDrawer, setToolDrawer] = useState<{ title: string; tools: Tool[] }>();
  const [preview, setPreview] = useState<{ id: string; src?: string; error?: string }>();
  const reader = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const positions = useRef<Record<string, number>>({});
  const pendingDrafts = useRef(new Map<string, number>());
  const localDrafts = useRef<Record<string, string>>({});
  const initialized = useRef(false);
  const scrollTimer = useRef<ReturnType<typeof setTimeout>>();
  const atBottom = useRef(true);
  const discussions = snapshot ? discussionDirectory(snapshot.state) : [];
  const conversation = discussions.find(item => item.id === selected) ?? discussions[0];
  const pending = snapshot?.pending.filter(item => item.conversationId === conversation?.id) ?? [];
  const draftId = conversation?.id ?? '';
  const status = snapshot?.system;
  const shortcuts = snapshot?.shortcuts?.values ?? shortcutValues(snapshot?.state.preferences.shortcuts);
  const ready = snapshot?.runtime.status === 'ready';
  const modelId = snapshot?.state.preferences.model;
  const modelName = snapshot ? snapshot.runtime.models.find(item => item.id === modelId)?.name || modelId || '默认模型' : '读取中…';
  const effort = snapshot?.state.preferences.effort;
  const effortName = snapshot ? ({ low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', minimal: '极低', none: '无' } as Record<string, string>)[effort ?? ''] ?? (effort || '默认') : '读取中…';
  const region = conversation?.systemTarget?.adapter === 'screenshot';
  const following = !!status?.enabled && !!status.following && !region;
  const live = following && status?.selectionState !== undefined;
  const reference = live ? status.selection : conversation?.systemTarget;
  const file = live ? reference?.file : conversation?.systemFile ?? reference?.file;
  const visual = reference?.visual;
  const unknown = following && status?.selectionState === 'unknown';
  const questions = visual
    ? ['解释这个界面', '这个报错是什么意思？', '接下来怎么做？', '总结当前内容']
    : ['这是谁？', '解释这段内容', '总结重点', '补充背景'];
  const act = async (work: () => Promise<unknown>) => { try { await work(); } catch (error: any) { setNotice(error.message); } };
  const openLink = (workspaceId: string, href: string) => {
    if (!api) { setNotice('请在 Aside 桌面 App 中打开链接'); return; }
    const target = linkTarget(href);
    if (!target) return;
    void act(async () => {
      if (target.kind === 'web') await api.openExternal(target.value);
      else {
        const saved = await api.saveFile(workspaceId, target.value);
        if (saved) setNotice(`已保存到 ${saved}`);
      }
    });
  };
  const saveDraft = async (id: string, text: string) => {
    localDrafts.current[id] = text;
    setDrafts(current => ({ ...current, [id]: text }));
    pendingDrafts.current.set(id, (pendingDrafts.current.get(id) ?? 0) + 1);
    try { await api!.systemDraft({ id, text }); }
    finally {
      const count = pendingDrafts.current.get(id)! - 1;
      if (count) pendingDrafts.current.set(id, count); else pendingDrafts.current.delete(id);
    }
  };
  const savePosition = (id: string) => api!.systemView({ id, position: positions.current[id] ?? 0 });
  const send = async () => {
    const raw = drafts[draftId] ?? '', text = raw.trim();
    if (!api || !ready || sending || annotating || conversation?.activeTurn === 'preparing' || !text) return;
    setSending(true); setNotice('');
    try {
      let target = conversation;
      if (!target) {
        target = await api.systemCreate();
        const id = target.id;
        setSelected(id);
        await api.systemShow(id);
        await saveDraft(id, raw);
        await saveDraft('', '');
      }
      const id = target.id;
      await api.send({ id, text, followSelection: true });
      if (localDrafts.current[id]?.trim() === text) await saveDraft(id, '');
    } catch (error: any) { setNotice(error.message); }
    finally { setSending(false); }
  };
  useEffect(() => {
    if (!api) return;
    const receive = (value: Snapshot) => {
      setSnapshot(value);
      if (!initialized.current) {
        initialized.current = true;
        positions.current = { ...value.state.systemView?.positions };
        setSelected(current => current ?? value.state.systemView?.selectedId);
      }
      const next = { ...value.state.systemDrafts };
      for (const id of pendingDrafts.current.keys()) next[id] = localDrafts.current[id];
      localDrafts.current = next; setDrafts(next);
    };
    const off = api.subscribe(event => {
      if (event.type === 'snapshot') receive(event.snapshot);
      if (event.type === 'system-status') setSnapshot(previous => previous && { ...previous, system: event.system });
      if (event.type === 'system-discussion') { setSelected(event.id); composer.current?.focus(); }
      if (event.type === 'notice') setNotice(event.text);
      if (event.type === 'shortcut-settings') setSettings(true);
    });
    return off;
  }, []);
  useLayoutEffect(() => {
    if (snapshot?.deliveryId !== undefined) api?.snapshotAck(snapshot.deliveryId);
  }, [snapshot?.deliveryId]);
  useLayoutEffect(() => {
    const id = conversation?.id, view = reader.current;
    if (!id || !view) return;
    view.scrollTop = positions.current[id] ?? view.scrollHeight;
    atBottom.current = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
    return () => {
      clearTimeout(scrollTimer.current);
      if (api && positions.current[id] !== undefined) void act(() => savePosition(id));
    };
  }, [conversation?.id]);
  useEffect(() => {
    const view = reader.current;
    if (view && atBottom.current) view.scrollTop = view.scrollHeight;
  }, [conversation?.messages.at(-1)?.text, conversation?.activeTurn, pending.length]);
  useEffect(() => {
    const id = conversation?.id;
    if (!api || !visual || !id) return;
    let active = true;
    void api.systemImage({ id }).then(src => { if (active) setPreview({ id, src }); },
      error => { if (active) setPreview({ id, error: error.message }); });
    return () => { active = false; };
  }, [conversation?.id, visual?.images[0]]);
  return <div className="system-shell">
    <header className="system-header"><span>Aside<span className="brand-period">.</span> <em>原文旁的助手</em></span><div className="system-header-actions"><button title="快捷键设置" onClick={() => setSettings(true)}><Icon name="sliders" size={16} /></button><button title="收起助手" onClick={() => api && void act(async () => {
      if (conversation) await savePosition(conversation.id);
      await api.systemHide();
    })}><Icon name="close" size={16} /></button></div></header>
    <div className="system-toolbar">
      <span className="system-topic" title={conversation && discussionTitle(conversation)}>{conversation ? discussionTitle(conversation) : '系统助手'}</span>
      <button className="system-history" onClick={() => api && void act(async () => {
        if (conversation) await savePosition(conversation.id);
        await api.systemDirectory();
      })}><Icon name="menu" size={14} />我的讨论</button>
      <button title={`截图（${shortcutLabel(shortcuts.screenshot)}）：默认截取原窗口，可标红框或重选区域`} aria-label="截图" disabled={!api || capturing || sending || annotating} onClick={async () => {
        if (!api || capturing) return;
        setCapturing(true); setNotice('');
        try { const created = await api.systemScreenshot({ discussionId: conversation?.id }); if (created) { setSelected(created.id); composer.current?.focus(); } }
        catch (error: any) { setNotice(error.message); }
        finally { setCapturing(false); }
      }}><Icon name="capture" size={16} />截图</button>
      <button title="新建讨论" disabled={!api || sending} onClick={async () => {
        if (!api || sending) return;
        setSending(true);
        try { const created = await api.systemCreate(); await api.systemShow(created.id); setSelected(created.id); setNotice(''); }
        catch (error: any) { setNotice(error.message); }
        finally { setSending(false); }
      }}><Icon name="plus" size={16} /></button>
    </div>
    <div className="system-model-status" aria-label="当前模型与思考强度">
      <span className="system-model-name"><span>模型</span><strong title={modelId || undefined}>{modelName}</strong></span>
      <span className="system-model-effort"><span>思考强度</span><strong>{effortName}</strong></span>
    </div>
    <div className="system-reader" ref={reader} onScroll={event => {
      const view = event.currentTarget, id = conversation?.id;
      atBottom.current = view.scrollHeight - view.scrollTop - view.clientHeight < 40;
      if (!id || !api) return;
      positions.current[id] = view.scrollTop;
      clearTimeout(scrollTimer.current);
      scrollTimer.current = setTimeout(() => { void act(() => savePosition(id)); }, 250);
    }}>
      {!status?.enabled && !region && <section className="system-onboarding"><h2>在你工作的地方，讨论。</h2><p>直接在下方提问；或启用系统助手，在原应用划选后按 {shortcutLabel(shortcuts.assistant)} 打开讨论。助手打开后，网页和 Office 选区会自动跟随。按 {shortcutLabel(shortcuts.screenshot)} 截图，可标红框后提问。</p><button className="primary" disabled={!api} onClick={() => api && void act(() => api.systemEnable(true))}>启用系统助手</button></section>}
      {status?.enabled && !status.trusted && !file && !visual && <section className="system-onboarding"><h2>在原应用中使用助手</h2><p>Office 首次使用需按快捷键授予自动化权限，之后自动跟随。其他文字应用需要辅助功能权限；读不到选文时，可通过截图提供当前画面。</p><button className="primary" onClick={() => api && void act(() => api.systemPermission())}>打开权限设置</button><button onClick={() => api && void act(() => api.systemRefresh())}>已授权，重新检查</button></section>}
      {status?.enabled && status.trusted && !conversation && <section className="system-onboarding"><h2>直接提问，或在原文旁讨论。</h2><p>在原应用中按 <kbd>{shortcutLabel(shortcuts.assistant)}</kbd> 打开助手。之后回到网页或 Office 选择内容，待发送引用会自动更新；点击助手输入问题会保留选区，发送后才开始回答。</p><p>Word、Excel、PPT 支持完整文件上下文和直接编辑；Excel 可选择空单元格、多区域或整行整列。</p></section>}
      {file ? <section className="system-reference"><small>{unknown ? '上次引用 · 当前选区未确认' : '待发送引用'}</small><div><strong>{file.app}</strong><span>{file.selection.label}</span></div><small title={file.path}>{file.path}</small>{file.selection.text && <blockquote>{file.selection.text}</blockquote>}<div className="system-reference-footer"><small>选区自动跟随 · 完整文件上下文 · 发送后直接编辑</small></div></section> : reference && <section className="system-reference">
        <small>{unknown ? '上次引用 · 当前选区未确认' : '待发送引用'}</small>
        <div><strong>{reference.app}</strong><span>{reference.label}</span></div>
        <small title={reference.document}>{reference.document}</small>
        {reference.url && <small title={reference.url}>{reference.url}</small>}
        {reference.text && <blockquote>{reference.text}</blockquote>}
        {visual && conversation && (preview?.id === conversation.id
          ? preview.src ? <ScreenshotPreview key={conversation.id} src={preview.src} size={visual.size} focus={visual.focus}
            disabled={!api || sending || !!conversation.activeTurn} onBusy={setAnnotating} onError={setNotice}
            onChange={focus => api!.systemFocus({ id: conversation.id, focus })} /> : <p className="system-error">{preview.error}</p>
          : <small>正在读取截图…</small>)}
        <small>{region ? `固定${visual?.scope === 'window' ? '原窗口' : '区域'}截图 · 发送后分析 · 快捷键更新` : visual ? `已捕获原窗口${visual.images.length > 1 ? '和选区近景' : ''} · 选文自动跟随` : reference.adapter === 'browser' ? '选文自动跟随 · 发送时读取网页正文 · 提问后按需查询' : '选文自动跟随 · 发送时固定本轮引用'}</small>
        {visual && <small>截图时间：{new Date(visual.capturedAt).toLocaleString()}{visual.filePath ? ' · 已识别原文件' : ''}</small>}
      </section>}
      {live && status.selectionState === 'empty' && <p className="system-reference">当前未选中文字，下一次发送不附带选区。</p>}
      {unknown && <p className="system-error">{status.selectionError}。请回到原应用重新选择，或按截图快捷键带入画面。</p>}
      {conversation?.activeTurn && following && <small>本轮继续使用发送时的引用；选区变化仅用于下一轮，追加指令沿用本轮引用。</small>}
      {conversation?.messages.map(message => {
        const tools = conversation.tools.filter(tool => tool.turnId === message.turnId);
        return <article className={`system-message ${message.role}`} key={message.id}>
        <div className="system-message-label">{message.role === 'user' ? '你' : 'Aside'}{message.status === 'failed' || message.status === 'interrupted' ? ' · 未完成' : ''}</div>
        {message.role === 'user' && <MessageReference conversation={conversation} message={message} />}
        {message.role === 'user' && message.screenshot && <small className="system-message-focus">{message.screenshot.focus.length ? `本轮关注 ${message.screenshot.focus.length} 个红框` : '本轮讨论完整截图'}</small>}
        {message.role === 'user' ? <p>{message.text}</p> : blocks(message.text, message.id).map(block => <p className={block.kind} key={block.id}>
          <AnnotatedText block={block} threads={[]} activeId={null} onOpen={() => {}} onLink={href => openLink(conversation.workspaceId, href)} />
        </p>)}
        <SystemProposalCard conversation={conversation} message={message} onError={setNotice} />
        {message.role === 'assistant' && <>
          <AsyncQuestions conversationId={conversation.id} message={message} disabled={!api || !ready || annotating}
            onSend={input => api!.send({ ...input, followSelection: true })} />
          <PlanProgress tools={tools} />
          {tools.length > 0 && <button className="system-tool-activity" onClick={() => setToolDrawer({ title: '工具执行详情', tools })}><Icon name="terminal" size={13} /> {tools.length} 项工具活动</button>}
        </>}
        <SystemFileResult conversation={conversation} message={message} onError={setNotice} />
      </article>; })}
      {pending.map(request => <RequestCard key={request.id} request={request}
        onReply={input => api && void act(() => api.reply(input))} onOpen={url => api && void act(() => api.openExternal(url))} />)}
      {conversation?.activeTurn && !conversation.messages.some(message => message.role === 'assistant' && message.turnId === conversation.activeTurn) && <PlanProgress tools={conversation.tools.filter(tool => tool.turnId === conversation.activeTurn)} />}
      {conversation?.activeTurn && conversation.tools.some(tool => tool.turnId === conversation.activeTurn) && <button className="system-tool-activity"
        onClick={() => setToolDrawer({ title: '当前任务', tools: conversation.tools.filter(tool => tool.turnId === conversation.activeTurn) })}>
        <Icon name="terminal" size={13} /> 查看当前工具活动
      </button>}
      {conversation?.activeTurn && <p className="system-working"><span className="status-dot" /> {pending.length ? '等待你处理上方请求…' : conversation.systemFile ? 'Codex 正在处理文档…' : 'Codex 正在思考…'}</p>}
      {conversation?.error && <p className="system-error">{conversation.error}</p>}
      {status?.error && <p className="system-error">{status.error}</p>}
      {!ready && <div className="system-onboarding"><p>{snapshot?.runtime.error ?? '正在连接本机 Codex…'}</p><button disabled={!api || snapshot?.runtime.status === 'connecting'} onClick={() => api && void act(() => api.connect())}>连接 Codex</button></div>}
    </div>
    {notice && <div className="system-notice" role="status">{notice}<button title="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={14} /></button></div>}
    <form className="system-composer" onSubmit={event => {
      event.preventDefault(); void send();
    }}>
      {(reference?.adapter === 'browser' || visual) && <div className="system-questions" aria-label="问题选项">
        {questions.map(question => <button type="button" key={question} disabled={!api || sending} onClick={() => {
          if (api) void act(() => saveDraft(draftId, question));
          composer.current?.focus();
        }}>{question}</button>)}
      </div>}
      <textarea ref={composer} aria-label="向 Aside 提问" placeholder={reference?.adapter === 'browser' || visual ? '想问什么？也可以点选问题后编辑…' : '直接提问，或说说你想怎样修改…'} value={drafts[draftId] ?? ''} disabled={!api || sending}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault(); event.currentTarget.form?.requestSubmit();
        }
      }} onChange={event => {
        const text = event.target.value, id = draftId;
        if (api) void act(() => saveDraft(id, text));
      }} />
      <div className="system-composer-controls">{conversation && <AccessMenu key={conversation.id} conversation={conversation} disabled={!api}
        onChange={mode => api!.access({ id: conversation.id, mode })} onError={setNotice} />}
        <small>{conversation?.activeTurn === 'preparing' ? '正在准备任务…' : conversation?.activeTurn ? 'Enter 追加指令 · Shift+Enter 换行' : file ? '直接修改上下文文件 · Enter 发送' : reference?.writable ? '建议由你确认后应用' : 'Enter 发送 · Shift+Enter 换行'}</small>{conversation?.activeTurn && <button type="button" onClick={() => api && void act(() => api.interrupt(conversation.id))}>停止</button>}<button className="primary" disabled={!ready || sending || annotating || conversation?.activeTurn === 'preparing' || (unknown && !conversation?.activeTurn) || !drafts[draftId]?.trim()}>{conversation?.activeTurn ? '追加指令' : '发送'}</button></div>
    </form>
    {toolDrawer && <ToolDetails title={toolDrawer.title} tools={toolDrawer.tools.map(tool => snapshot?.state.conversations.flatMap(item => item.tools).find(item => item.id === tool.id) ?? tool)} onClose={() => setToolDrawer(undefined)} />}
    {settings && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setSettings(false); }}>
      <section className="settings-modal shortcut-modal" role="dialog" aria-modal="true" aria-label="快捷键设置" onKeyDown={event => { if (event.key === 'Escape') setSettings(false); }}>
        <div className="modal-title"><h2>快捷键设置</h2><button title="关闭快捷键设置" onClick={() => setSettings(false)}><Icon name="close" size={17} /></button></div>
        <ShortcutSettings snapshot={snapshot} />
      </section>
    </div>}
  </div>;
}
export function SystemBubble() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    return api.subscribe(event => {
      if (event.type === 'snapshot') setSnapshot(event.snapshot);
      if (event.type === 'system-status') setSnapshot(previous => previous && { ...previous, system: event.system });
    });
  }, []);
  useLayoutEffect(() => {
    if (snapshot?.deliveryId !== undefined) api?.snapshotAck(snapshot.deliveryId);
  }, [snapshot?.deliveryId]);
  const current = snapshot && currentSystemDiscussion(snapshot.state);
  useEffect(() => { setError(''); }, [snapshot?.system?.selection?.id]);
  const open = async (discussionId?: string) => {
    const id = snapshot?.system?.selection?.id;
    if (!id || !api || busy) return;
    setBusy(true); setError('');
    try { await api.systemDiscuss({ selectionId: id, discussionId }); }
    catch (error: any) { setError(error.message); }
    finally { setBusy(false); }
  };
  return <div className="system-choice" onKeyDown={event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (api) void api.systemChoiceHide().catch(error => setError(error.message));
    }
  }}>
  <DiscussionChoice discussion={current && { id: current.id, title: discussionTitle(current), active: !!current.activeTurn }}
    focusKey={snapshot?.system?.selection?.id} disabled={busy || !snapshot?.system?.selection} error={error}
    onChoose={id => void open(id)} />
  <small className="system-choice-keys">← → 选择 · Enter 确认 · Esc 取消</small>
  </div>;
}

function MessageReference({ conversation, message }: { conversation: Conversation; message: Message }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{ src?: string; error?: string }>();
  const target = message.systemTarget, file = message.systemFile;
  const visual = target?.visual;
  const hasImage = !!visual || !!message.screenshot;
  useEffect(() => {
    if (!api || !open || !hasImage || preview) return;
    let active = true;
    void api.systemImage({ id: conversation.id, messageId: message.id }).then(
      src => { if (active) setPreview({ src }); },
      error => { if (active) setPreview({ error: error.message }); });
    return () => { active = false; };
  }, [open, hasImage, conversation.id, message.id, preview]);
  if (!target && !file && !hasImage) return null;
  return <details className="system-message-reference" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>本轮引用 · {file?.app ?? target?.app ?? '截图'} · {file?.selection.label ?? target?.label ?? '查看截图'}</summary>
    {open && <>
      <small>{file?.path ?? target?.document}</small>
      {target?.url && <small>{target.url}</small>}
      {(file?.selection.text || target?.text) && <blockquote>{file?.selection.text || target?.text}</blockquote>}
      {hasImage && (preview?.src ? <img className="system-screenshot" src={preview.src} alt="本轮截图" /> : <small>{preview?.error ?? '正在读取截图…'}</small>)}
      {visual && <small>截图时间：{new Date(visual.capturedAt).toLocaleString()}</small>}
    </>}
  </details>;
}
