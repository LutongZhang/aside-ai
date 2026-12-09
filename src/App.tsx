import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { AnnotatedText } from './AnnotatedText';
import { blocks } from './blocks';
import { linkTarget } from './links';
import { loadUI, saveUI } from './storage';
import type { UIState } from './storage';
import type { Anchor, Conversation, DesktopAPI, Message, Mode, PendingRequest, Snapshot, Tool, Workspace } from '../shared/models';

const api = window.aside;
const empty: Snapshot = { state: { version: 2, workspaces: [], conversations: [], preferences: { model: '', effort: 'medium', codexPath: '' } }, runtime: { status: 'disconnected', version: '', account: '', models: [] }, pending: [] };
type Selection = { answerId: string; quote: string; anchors: Anchor[]; x: number; y: number };
type FileEntry = { name: string; path: string; directory: boolean };

export function App() {
  const [snapshot, setSnapshot] = useState(empty);
  const [ui, setUI] = useState(loadUI);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [settings, setSettings] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const [mainMode, setMainMode] = useState<Mode>('read');
  const [commentMode, setCommentMode] = useState<Mode>('read');
  const [images, setImages] = useState<Record<string, string[]>>({});
  const [locateTarget, setLocateTarget] = useState<string | null>(null);
  const [toolDrawer, setToolDrawer] = useState<{ title: string; tools: Tool[] } | null>(null);
  const [fileEntries, setFileEntries] = useState<FileEntry[]>([]);
  const [fileDirectory, setFileDirectory] = useState('');
  const [fileView, setFileView] = useState<{ name: string; content: string } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminal, setTerminal] = useState('');
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [command, setCommand] = useState('');
  const reader = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLDivElement>(null);
  const discussion = useRef<HTMLDivElement>(null);
  const positions = useRef(ui.positions);
  const uiRef = useRef(ui);
  const showVersions = ui.showVersions;
  const { state, runtime, pending } = snapshot;
  const mains = state.conversations.filter(item => item.kind === 'main');
  const main = mains.find(item => item.id === ui.selected) ?? mains.at(-1);
  const workspace = state.workspaces.find(item => item.id === main?.workspaceId) ?? state.workspaces.at(-1);
  const comments = state.conversations.filter(item => item.parentId === main?.id);
  const active = comments.find(item => item.id === ui.comment);
  const superseded = new Set(main?.messages.map(item => item.replaces).filter(Boolean));
  const models = runtime.models;
  const model = models.find(item => item.id === state.preferences.model);
  const canRun = Boolean(api && runtime.status === 'ready');

  useEffect(() => {
    if (!api) return;
    const unsubscribe = api.subscribe(event => {
      if (event.type === 'snapshot') setSnapshot(event.snapshot);
      if (event.type === 'notice') setNotice(event.text);
      if (event.type === 'terminal') { setTerminal(previous => (previous + event.text).slice(-500000)); setTerminalRunning(event.running); }
    });
    api.snapshot().then(setSnapshot).catch(error => setNotice(error.message));
    return unsubscribe;
  }, []);
  useEffect(() => { uiRef.current = ui; saveUI({ ...ui, positions: positions.current }); }, [ui]);
  useEffect(() => { if (notice) { const timer = setTimeout(() => setNotice(''), 6500); return () => clearTimeout(timer); } }, [notice]);
  useEffect(() => { document.documentElement.dataset.theme = ui.dark ? 'dark' : 'light'; }, [ui.dark]);
  useLayoutEffect(() => {
    if (reader.current) reader.current.scrollTop = positions.current[main?.id ?? ''] ?? 0;
    setSelection(null); setFileDirectory(''); setFileView(null);
  }, [main?.id]);
  useLayoutEffect(() => {
    if (discussion.current) discussion.current.scrollTop = discussion.current.scrollHeight;
  }, [active?.id, active?.messages.at(-1)?.id, active?.messages.at(-1)?.text, ui.panel, ui.panelOpen]);
  useLayoutEffect(() => {
    if (!locateTarget) return;
    const element = [...(article.current?.querySelectorAll<HTMLElement>('[data-selectable]') ?? [])]
      .find(item => item.dataset.selectable === locateTarget);
    if (element && reader.current) {
      reader.current.scrollTo({
        top: reader.current.scrollTop + element.getBoundingClientRect().top - reader.current.getBoundingClientRect().top - 90,
        behavior: 'instant'
      });
    } else setNotice('无法定位原文，请查看讨论中保存的引用');
    setLocateTarget(null);
  }, [locateTarget, showVersions]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setSelection(null); setToolDrawer(null); setSettings(false); }
      if ((event.metaKey || event.ctrlKey) && event.key === 'k') { event.preventDefault(); document.querySelector<HTMLInputElement>('.search input')?.focus(); }
      if ((event.metaKey || event.ctrlKey) && event.key === 'n') { event.preventDefault(); void newConversation(); }
    };
    const save = () => {
      if (reader.current && main) positions.current[main.id] = reader.current.scrollTop;
      saveUI({ ...uiRef.current, positions: positions.current });
    };
    window.addEventListener('keydown', key); window.addEventListener('pagehide', save); window.addEventListener('beforeunload', save);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('pagehide', save); window.removeEventListener('beforeunload', save); };
  }, [workspace?.id, main?.id]);
  useEffect(() => {
    if (ui.panel !== 'files' || !workspace || !api) return;
    let canceled = false;
    api.files(workspace.id, fileDirectory || '.').then(entries => { if (!canceled) setFileEntries(entries); }).catch(error => { if (!canceled) setNotice(error.message); });
    return () => { canceled = true; };
  }, [workspace?.id, ui.panel, fileDirectory]);

  async function run<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try { return await operation(); } catch (error: any) { setNotice(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  }
  async function openLink(workspaceId: string, href: string) {
    if (!api) { setNotice('请在 Aside 桌面 App 中打开链接'); return; }
    const target = linkTarget(href);
    if (!target) return;
    await run(async () => {
      if (target.kind === 'web') await api.openExternal(target.value);
      else {
        const saved = await api.saveFile(workspaceId, target.value);
        if (saved) setNotice(`已保存到 ${saved}`);
      }
    });
  }
  function draft(id?: string) { return id ? ui.drafts[id] ?? '' : ''; }
  function setDraft(id: string, value: string) { setUI(previous => ({ ...previous, drafts: { ...previous.drafts, [id]: value } })); }
  function setVersionVisible(id: string, visible: boolean) { setUI(previous => ({ ...previous, showVersions: { ...previous.showVersions, [id]: visible } })); }
  async function addWorkspace() {
    if (!api) return;
    const chosen = await run(() => api.chooseWorkspace());
    if (chosen) await newConversation(chosen);
  }
  async function newConversation(target?: Workspace) {
    if (!api) return;
    const created = await run(() => api.createConversation(target?.id));
    if (created) { setUI(previous => ({ ...previous, selected: created.id, comment: undefined })); setMainMode('read'); }
  }
  function selectMain(id: string) {
    if (reader.current && main) positions.current[main.id] = reader.current.scrollTop;
    setUI(previous => ({ ...previous, selected: id, comment: undefined }));
    setSelection(null);
    setMainMode('read');
  }
  function openComment(id: string) {
    setUI(previous => ({ ...previous, comment: id, panel: 'discussion', panelOpen: true }));
    setSelection(null); setCommentMode('read');
  }
  async function send(conversation: Conversation, mode: Mode, text?: string, regenerate?: string) {
    if (!api) return;
    const submittedDraft = draft(conversation.id);
    const fromDraft = text === undefined;
    const value = (text ?? submittedDraft).trim();
    const attachments = fromDraft ? images[conversation.id] ?? [] : [];
    if (!value && !attachments.length) return;
    try {
      await api.send({ id: conversation.id, text: value, mode, images: attachments, regenerate });
      if (fromDraft) {
        setUI(previous => (previous.drafts[conversation.id] ?? '') === submittedDraft
          ? { ...previous, drafts: { ...previous.drafts, [conversation.id]: '' } } : previous);
        setImages(previous => ({ ...previous, [conversation.id]: (previous[conversation.id] ?? []).filter(path => !attachments.includes(path)) }));
      }
    } catch (error: any) { setNotice(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  }
  function readSelection() {
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed || !selected.rangeCount || !article.current) { setSelection(null); return; }
    const range = selected.getRangeAt(0);
    if (!article.current.contains(range.commonAncestorContainer)) { setSelection(null); return; }
    const elements = [...article.current.querySelectorAll<HTMLElement>('[data-selectable]')].filter(element => range.intersectsNode(element));
    if (!elements.length) return;
    const answerId = elements[0].dataset.answer!;
    if (elements.some(element => element.dataset.answer !== answerId)) { setSelection(null); setNotice('请在同一条回答中选中文字'); return; }
    const message = main?.messages.find(item => item.id === answerId);
    if (!message || message.status !== 'completed') { setSelection(null); return; }
    const content = blocks(message.text, answerId);
    const anchors: Anchor[] = [];
    for (const element of elements) {
      const block = content.find(item => item.id === element.dataset.selectable);
      if (!block) continue;
      let start = 0, end = block.text.length;
      const offset = (node: Node, position: number) => {
        const prefix = document.createRange(); prefix.selectNodeContents(element); prefix.setEnd(node, position); return prefix.toString().length;
      };
      if (element.contains(range.startContainer)) start = offset(range.startContainer, range.startOffset);
      if (element.contains(range.endContainer)) end = offset(range.endContainer, range.endOffset);
      if (end > start) anchors.push({ blockId: block.id, start, end });
    }
    const quote = anchors.map(anchor => content.find(item => item.id === anchor.blockId)!.text.slice(anchor.start, anchor.end)).join('\n').trim();
    if (!quote || !anchors.length) return;
    const bounds = range.getBoundingClientRect(), pane = reader.current!.getBoundingClientRect();
    setSelection({ answerId, quote, anchors, x: Math.max(pane.left + 12, Math.min(bounds.left, pane.right - 286)), y: Math.max(pane.top + 8, Math.min(bounds.bottom + 8, pane.bottom - 50)) });
  }
  async function createComment(question = '') {
    if (!selection || !main || !api) return;
    const existing = comments.find(item => item.answerId === selection.answerId && JSON.stringify(item.anchors) === JSON.stringify(selection.anchors));
    const created = existing ?? await run(() => api.createComment({ parentId: main.id, ...selection }));
    if (!created) return;
    openComment(created.id); window.getSelection()?.removeAllRanges();
    if (question) await send(created, 'read', question);
    else requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.discussion-composer textarea')?.focus({ preventScroll: true }));
  }
  function locate(comment: Conversation) {
    if (comment.answerId && superseded.has(comment.answerId)) setVersionVisible(comment.answerId, true);
    setLocateTarget(comment.anchors[0]?.blockId ?? null);
  }
  function composer(conversation: Conversation | undefined, mode: Mode, setMode: (mode: Mode) => void, isComment = false) {
    const attached = images[conversation?.id ?? ''] ?? [];
    return <form className={`composer ${isComment ? 'discussion-composer' : ''}`} onSubmit={event => { event.preventDefault(); if (conversation) void send(conversation, mode); }}>
      {mode === 'write' && <div className="mode-warning">允许修改当前工作目录{isComment ? ' · 引用旧回答时仍读取当前文件' : ''}</div>}
      {attached.length > 0 && <div className="attachments">{attached.map(path => <button type="button" key={path} onClick={() => setImages(previous => ({ ...previous, [conversation!.id]: attached.filter(item => item !== path) }))}>{path.split('/').pop()} <Icon name="close" size={12} /></button>)}</div>}
      <textarea aria-label={isComment ? '段落讨论输入' : '主对话输入'} value={draft(conversation?.id)} disabled={!conversation} placeholder={isComment ? '围绕这段原文继续追问…' : '给 Codex 一个任务，或从一个问题开始…'}
        onChange={event => conversation && setDraft(conversation.id, event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (conversation && !conversation.activeTurn) void send(conversation, mode); } }} />
      <div className="composer-bottom">
        <div className="mode-switch" aria-label="权限模式"><button type="button" className={mode === 'read' ? 'active' : ''} onClick={() => setMode('read')}>只读</button><button type="button" className={mode === 'write' ? 'active' : ''} onClick={() => setMode('write')}>执行</button></div>
        <button type="button" className="icon-button" title="附加图片" disabled={!conversation || !api || !model?.images} onClick={() => api && conversation && void run(async () => { const paths = await api.pickImages(); setImages(previous => ({ ...previous, [conversation.id]: [...attached, ...paths] })); })}><Icon name="plus" size={17} /></button>
        <span className="composer-hint">{isComment ? '独立讨论' : 'Shift ↵ 换行'}</span>
        {conversation?.activeTurn ? <button type="button" className="send stop" title="停止任务" onClick={() => api && void run(() => api.interrupt(conversation.id))}>■</button>
          : <button className="send" type="submit" title="发送" disabled={!canRun || !conversation || (!draft(conversation.id).trim() && !attached.length)}><Icon name="arrow" size={17} /></button>}
      </div>
    </form>;
  }
  function requestCards(id: string) {
    return pending.filter(item => item.conversationId === id).map(item => <RequestCard key={item.id} request={item} onReply={input => api && void run(() => api.reply(input))} onOpen={url => api && void run(() => api.openExternal(url))} />);
  }
  function renderMessage(message: Message, owner: Conversation, inComment = false) {
    const old = superseded.has(message.id);
    const related = comments.filter(item => item.answerId === message.id);
    const toolItems = owner.tools.filter(tool => tool.turnId === message.turnId);
    if (old && !showVersions[message.id]) return <button key={message.id} className="old-answer" onClick={() => setVersionVisible(message.id, true)}><Icon name="clock" size={14} /> 查看旧版回答 v{message.version} {related.length ? `· ${related.length} 条讨论` : ''}<Icon name="chevron" size={14} /></button>;
    return <section key={message.id} className={`message ${message.role} ${old ? 'old-version' : ''}`} data-message-id={message.id}>
      <div className="message-label">{message.role === 'user' ? '你' : <><span className="small-logo">a</span> Aside</>}
        {old && <span className="badge">旧版回答 v{message.version}</span>}
        {message.status === 'streaming' && <span className="status-dot" />}
        {message.status === 'interrupted' && <span className="badge">已中断</span>}
        {message.status === 'failed' && <span className="badge">未完成</span>}
      </div>
      {message.images?.length ? <div className="image-labels">{message.images.map(path => <span key={path}>▧ {path.split('/').pop()}</span>)}</div> : null}
      {message.role === 'user' ? <div className="user-text">{message.text}</div> :
        <div className="answer">{blocks(message.text, message.id).map(block => {
          const owners = related.filter(thread => thread.anchors.some(anchor => anchor.blockId === block.id));
          return <div key={block.id} className={`answer-block ${block.kind}`}>
            <div data-selectable={inComment ? undefined : block.id} data-answer={message.id}>
              <AnnotatedText block={block} threads={inComment ? [] : related} activeId={ui.comment ?? null} onOpen={openComment} onLink={href => void openLink(owner.workspaceId, href)} />
            </div>
            {!inComment && owners.length > 0 && <button className="margin-marker" title={`${owners.length} 条段落讨论`} onClick={() => openComment(owners[0].id)}><Icon name="chat" size={13} /><span>{owners.length}</span></button>}
          </div>;
        })}</div>}
      {message.role === 'assistant' && <div className="message-actions">
        <button title="复制回答" onClick={() => void run(() => navigator.clipboard.writeText(message.text))}><Icon name="copy" size={14} /></button>
        {!inComment && message.status === 'completed' && !old && <button disabled={Boolean(main?.activeTurn) || !canRun} title="重新生成，保留旧版本和讨论" onClick={() => void send(owner, mainMode, '请重新回答上一轮问题，并改进你刚才的回答。', message.id)}><Icon name="refresh" size={14} /></button>}
        {old && <button onClick={() => setVersionVisible(message.id, false)}>收起旧版</button>}
        {toolItems.length > 0 && <button onClick={() => setToolDrawer({ title: '工具执行详情', tools: toolItems })}><Icon name="terminal" size={13} /> {toolItems.length} 项工具活动</button>}
      </div>}
    </section>;
  }
  const liveTool = (conversation?: Conversation) => conversation?.activeTurn ? conversation.tools.filter(tool => tool.turnId === conversation.activeTurn).at(-1) : undefined;

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand-row"><span className="brand">Aside<span className="brand-period">.</span></span><button className="icon-button" title="新建对话" onClick={() => void newConversation()}><Icon name="edit" size={17} /></button></div>
      <button className="new-chat" onClick={() => void newConversation()}><Icon name="plus" size={16} /> 新对话 <kbd>⌘ N</kbd></button>
      <label className="search"><Icon name="search" size={14} /><input placeholder="搜索对话" aria-label="搜索对话" value={search} onChange={event => setSearch(event.target.value)} /><kbd>⌘ K</kbd></label>
      <div className="workspace-list">
        {state.workspaces.map(item => <div className="workspace-group" key={item.id}>
          <div className="workspace-label"><Icon name={item.kind === 'chat' ? 'chat' : 'folder'} size={14} /><span title={item.kind === 'chat' ? '直接开始对话，无需选择文件夹' : item.path}>{item.name}</span><button title={item.kind === 'chat' ? '新建普通对话' : '在这个目录新建对话'} onClick={() => void newConversation(item)}><Icon name="plus" size={13} /></button></div>
          {mains.filter(conversation => conversation.workspaceId === item.id && conversation.title.toLowerCase().includes(search.toLowerCase())).map(conversation => {
            const count = state.conversations.filter(comment => comment.parentId === conversation.id).length;
            return <button key={conversation.id} className={`session ${main?.id === conversation.id ? 'selected' : ''}`} onClick={() => selectMain(conversation.id)}>
              <Icon name="chat" size={14} /><span>{conversation.title}</span>{conversation.activeTurn ? <span className="status-dot" /> : count > 0 ? <em>{count}</em> : null}
            </button>;
          })}
        </div>)}
        {!state.workspaces.length && <div className="sidebar-empty">从一个问题开始，<br />也可以添加工作目录。</div>}
        <button className="add-workspace" disabled={!api} onClick={() => void addWorkspace()}><Icon name="plus" size={14} /> 添加工作目录</button>
      </div>
      <div className="sidebar-footer">
        <button onClick={() => { setPathDraft(state.preferences.codexPath); setSettings(true); }}><span className={`connection-dot ${runtime.status}`} /><span>{runtime.status === 'ready' ? 'Codex 已连接' : runtime.status === 'connecting' ? '正在连接 Codex' : '连接 Codex'}</span><Icon name="sliders" size={15} /></button>
        <span className="footer-caption">让每个疑问，留在原文旁。</span>
      </div>
    </aside>
    <div className="workbench">
      <header className="topbar">
        <div className="breadcrumb"><Icon name={workspace?.kind === 'chat' ? 'chat' : 'folder'} size={15} /><span title={workspace?.kind === 'chat' ? '直接开始对话' : workspace?.path}>{workspace?.name ?? '普通对话'}</span><span className="slash">/</span><strong>{main?.title ?? '新对话'}</strong></div>
        <div className="topbar-controls">
          <select aria-label="模型" value={state.preferences.model} disabled={!canRun} onChange={event => api && void run(async () => { const selected = models.find(item => item.id === event.target.value); await api.preferences({ model: event.target.value, effort: selected?.defaultEffort ?? 'medium' }); })}>
            {!models.some(item => item.id === state.preferences.model) && <option value={state.preferences.model}>{state.preferences.model || 'Codex 模型'}</option>}
            {models.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select aria-label="推理强度" value={state.preferences.effort} disabled={!canRun} onChange={event => api && void run(() => api.preferences({ effort: event.target.value }))}>
            {(model?.efforts ?? ['low', 'medium', 'high']).map(effort => <option key={effort} value={effort}>{({ low: '低', medium: '中', high: '高', xhigh: '极高', minimal: '极低', none: '无' } as Record<string, string>)[effort] ?? effort}</option>)}
          </select>
          <button className="icon-button" title="导出主对话及讨论" disabled={!main || !api} onClick={() => api && main && void run(() => api.exportConversation(main.id))}><Icon name="export" size={16} /></button>
          <button className="icon-button" title="终端" onClick={() => setTerminalOpen(!terminalOpen)}><Icon name="terminal" size={17} /></button>
        </div>
      </header>
      <div className="columns">
        <main className="main-column">
          <div className="reader" ref={reader} onScroll={() => { if (reader.current && main) { positions.current[main.id] = reader.current.scrollTop; saveUI({ ...uiRef.current, positions: positions.current }); } setSelection(null); }}>
            <div className="article" ref={article} onMouseUp={readSelection} onKeyUp={event => { if (event.shiftKey) readSelection(); }}>
              {!main?.messages.length && <div className="welcome">
                <div className="welcome-mark">a<span>·</span></div>
                <span className="eyebrow">A LITTLE SPACE FOR BIG IDEAS</span>
                <h1>从一个问题开始。<br /><span>在每个疑问旁，继续。</span></h1>
                <p>与 Codex 一起工作。读到不明白的地方，<br />选中文字，就能在原文旁展开独立讨论。</p>
                {workspace && main ? <div className="suggestions">
                  {[workspace.kind === 'chat' ? '帮我解释一个概念，用具体例子说明' : '先只读查看这个项目，解释它的架构和启动方式', '解释事务隔离与 MVCC，给出一个具体的并发例子', '帮我梳理一个设计方案，先讨论，不修改文件'].map((text, index) => <button key={text} onClick={() => { setDraft(main.id, text); }}><Icon name={index === 0 ? 'chat' : index === 1 ? 'book' : 'layers'} size={18} /><span>{text}</span><Icon name="chevron" size={14} /></button>)}
                </div> : <button className="primary welcome-start" disabled={!api} onClick={() => void newConversation()}><Icon name="chat" size={16} /> 开始对话</button>}
                {!api && <div className="preview-note">这是桌面界面预览。请运行 Aside App 连接本机 Codex。</div>}
              </div>}
              {main?.messages.map(message => renderMessage(message, main))}
              {main && requestCards(main.id)}
              {main?.error && <div className="error-card"><Icon name="warning" size={17} /><span>{main.error}</span></div>}
              {main?.activeTurn && <button className="activity" onClick={() => main.tools.length && setToolDrawer({ title: '当前任务', tools: main.tools.filter(tool => tool.turnId === main.activeTurn) })}><span className="status-dot" />{liveTool(main)?.title ?? 'Codex 正在思考…'}</button>}
              <div className="reader-end" />
            </div>
          </div>
          <div className="main-dock">
            {main?.messages.length ? <button className="jump-latest" onClick={() => reader.current?.scrollTo({ top: reader.current.scrollHeight, behavior: 'smooth' })}>回到最新 <Icon name="down" size={13} /></button> : null}
            {composer(main, mainMode, setMainMode)}
            <div className="dock-caption"><span>{workspace?.kind === 'chat' ? '普通对话 · 无需选择工作目录' : workspace?.path ?? '普通对话'}</span><span>{main?.tokenUsage ? `${main.tokenUsage.used.toLocaleString()} tokens${main.tokenUsage.limit ? ` / ${main.tokenUsage.limit.toLocaleString()}` : ''}` : '本机 Agent · 本地会话'}</span></div>
          </div>
        </main>
        <aside className={`auxiliary ${ui.panelOpen ? '' : 'is-closed'}`} aria-label="辅助面板">
          <div className="panel-tabs">{(['discussion', 'files', 'diff'] as const).map(tab => <button key={tab} className={ui.panel === tab && ui.panelOpen ? 'active' : ''} onClick={() => setUI(previous => ({ ...previous, panel: tab, panelOpen: true }))}>{tab === 'discussion' ? <>讨论 <span>{comments.length}</span></> : tab === 'files' ? '文件' : 'Diff'}</button>)}<button className="panel-close" title={ui.panelOpen ? '收起辅助面板' : '打开辅助面板'} onClick={() => setUI(previous => ({ ...previous, panelOpen: !previous.panelOpen }))}><Icon name={ui.panelOpen ? 'close' : 'chevron'} size={14} /></button></div>
          {!ui.panelOpen ? <div className="panel-placeholder"><Icon name="chat" size={24} /><p>疑问留在原文旁</p><span>选中文字，随时继续讨论。</span></div> :
            ui.panel === 'discussion' ? <>
              {active ? <>
                <div className="discussion-heading"><button className="text-button" onClick={() => setUI(previous => ({ ...previous, comment: undefined }))}><Icon name="back" size={13} /> 全部讨论</button><button className={`resolved-button ${active.resolved ? 'resolved' : ''}`} onClick={() => api && void run(() => api.resolve(active.id, !active.resolved))}><Icon name="check" size={13} />{active.resolved ? '已理解' : '标记已理解'}</button></div>
                <div className="quote-card"><div><span>{superseded.has(active.answerId ?? '') ? '对应旧版回答' : '原文引用'} · v{active.answerVersion}</span><button title="定位原文" onClick={() => locate(active)}><Icon name="locate" size={14} /></button></div><blockquote>{active.quote}</blockquote></div>
                <div className="context-caption"><Icon name="layers" size={12} /> 最新主对话 + 原文版本 + 本讨论历史</div>
                <div className="discussion-messages" ref={discussion}>
                  {active.messages.length ? active.messages.map(message => renderMessage(message, active, true)) : <div className="discussion-empty"><p>在这段原文旁，多问一句。</p><div><button onClick={() => void send(active, 'read', '解释一下这段话，结合主对话上下文')}>解释一下</button><button onClick={() => void send(active, 'read', '给这段话举一个具体的例子')}>举个例子</button></div></div>}
                  {requestCards(active.id)}
                  {active.error && <div className="error-card">{active.error}</div>}
                  {active.activeTurn && <div className="activity"><span className="status-dot" />{liveTool(active)?.title ?? '正在回答…'}</div>}
                </div>
                <div className="discussion-dock">{composer(active, commentMode, setCommentMode, true)}</div>
              </> : <div className="discussion-list">
                <div className="panel-intro"><Icon name="chat" size={23} /><h2>把问题留在原文旁</h2><p>选中一句、一段或几行代码，<br />开启一段独立的讨论。</p></div>
                {comments.map(comment => <button key={comment.id} className="discussion-item" onClick={() => openComment(comment.id)}><div><span>{comment.resolved ? '✓ 已理解' : `${comment.messages.filter(item => item.role === 'user').length} 次追问`}</span>{superseded.has(comment.answerId ?? '') && <em>旧版</em>}</div><blockquote>{comment.quote}</blockquote><p>{comment.messages.at(-1)?.text.slice(0, 95) ?? '点击开始讨论'}</p></button>)}
              </div>}
            </> : ui.panel === 'files' ? <div className="file-panel">
              <div className="file-navigation"><button title="回到工作目录" onClick={() => { setFileDirectory(''); setFileView(null); }}><Icon name="folder" size={14} />{workspace?.name ?? '工作目录'}</button>{fileDirectory && <button title="上一级" onClick={() => { setFileDirectory(fileDirectory.slice(0, fileDirectory.lastIndexOf('/'))); setFileView(null); }}><Icon name="back" size={14} /></button>}</div>
              {fileView ? <><div className="file-title"><button onClick={() => setFileView(null)}><Icon name="back" size={13} /></button>{fileView.name}</div><pre className="file-content">{fileView.content}</pre></> : fileEntries.map(file => <button className="file-entry" key={file.path} onClick={() => file.directory ? setFileDirectory(file.path) : api && workspace && void run(async () => setFileView({ name: file.name, content: await api.readFile(workspace.id, file.path) }))}><Icon name={file.directory ? 'folder' : 'file'} size={14} />{file.name}{file.directory && <Icon name="chevron" size={13} />}</button>)}
            </div> : <div className="diff-panel"><div className="diff-heading">已产生的文件差异</div><p className="diff-note">权限请求显示在发起任务的对话中。</p>{(active?.diff || main?.diff) ? <pre>{(active?.diff || main?.diff)!.split('\n').map((line, index) => <div key={index} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}>{line || ' '}</div>)}</pre> : <div className="panel-placeholder"><Icon name="layers" size={24} /><p>还没有文件变更</p><span>执行任务后的 Diff 会显示在这里。</span></div>}</div>}
        </aside>
      </div>
      {terminalOpen && <div className="terminal-panel"><div className="terminal-heading"><Icon name="terminal" size={15} /><strong>终端</strong><span>{workspace?.name} · {mainMode === 'read' ? '只读沙箱' : '允许工作目录写入'}</span>{terminalRunning && <button onClick={() => api && void run(() => api.stopTerminal())}>停止</button>}<button title="收起终端" onClick={() => setTerminalOpen(false)}><Icon name="close" size={14} /></button></div><pre>{terminal || '输入命令，在 Codex 沙箱中运行。\n'}</pre><form onSubmit={event => { event.preventDefault(); if (api && workspace && command.trim()) { void run(() => api.terminal({ workspaceId: workspace.id, command, mode: mainMode })); setCommand(''); } }}><span>❯</span><input aria-label="终端命令" placeholder="输入命令…" value={command} onChange={event => setCommand(event.target.value)} disabled={terminalRunning || !canRun} /><button disabled={terminalRunning || !canRun}>运行</button></form></div>}
    </div>
    {selection && <div className="selection-menu" style={{ left: selection.x, top: selection.y }} onMouseDown={event => event.preventDefault()}><button onClick={() => void createComment()}><Icon name="chat" size={14} /> 问 AI</button><button onClick={() => void createComment('解释一下这段话，结合主对话上下文')}>解释一下</button><button onClick={() => void createComment('给这段话举一个具体的例子')}>举例</button></div>}
    {notice && <div className="toast" role="status">{notice}<button title="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={13} /></button></div>}
    {runtime.status === 'error' && !settings && <button className="connection-banner" onClick={() => { setPathDraft(state.preferences.codexPath); setSettings(true); }}><Icon name="warning" size={14} /> Codex 连接失败 · 查看详情</button>}
    {settings && <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && setSettings(false)}><section className="settings-modal" role="dialog" aria-label="Aside 设置"><div className="modal-title"><h2>Aside 设置</h2><button title="关闭设置" onClick={() => setSettings(false)}><Icon name="close" size={17} /></button></div><label>Codex 可执行文件<input value={pathDraft} onChange={event => setPathDraft(event.target.value)} placeholder="/opt/homebrew/bin/codex" /></label><p>沿用本机 Codex 登录与配置。模型和工具由 Codex 提供。</p><div className="runtime-detail"><span>{runtime.version || '未连接'}</span><span>{runtime.account || '尚未读取登录状态'}</span></div>{runtime.error && <pre className="settings-error">{runtime.error}</pre>}<div className="settings-actions"><button className="primary" disabled={!api || runtime.status === 'connecting'} onClick={() => api && void run(async () => { await api.preferences({ codexPath: pathDraft }); await api.connect(pathDraft); })}>连接 Codex</button><button disabled={!api} onClick={() => api && void run(() => api.login())}>登录 ChatGPT</button></div><div className="appearance-setting"><span>深色外观</span><button aria-label="切换深色外观" className={`toggle ${ui.dark ? 'on' : ''}`} onClick={() => setUI(previous => ({ ...previous, dark: !previous.dark }))}><span /></button></div><div className="settings-footnote">讨论默认只读；执行模式允许修改工作目录。<br />每次发送同步主对话的已完成内容，引用原文保留版本。</div></section></div>}
    {toolDrawer && <div className="drawer-backdrop" onClick={() => setToolDrawer(null)}><section className="tool-drawer" onClick={event => event.stopPropagation()}><div className="modal-title"><h2>{toolDrawer.title}</h2><button title="关闭工具详情" onClick={() => setToolDrawer(null)}><Icon name="close" size={17} /></button></div>{toolDrawer.tools.map(tool => { const live = state.conversations.flatMap(item => item.tools).find(item => item.id === tool.id) ?? tool; return <div className="tool-detail" key={tool.id}><div><strong>{live.title}</strong><span>{live.status}</span></div><pre>{live.detail}</pre>{live.output && <pre className="tool-output">{live.output}</pre>}</div>; })}</section></div>}
  </div>;
}

function RequestCard({ request, onReply, onOpen }: { request: PendingRequest; onReply: (input: Parameters<DesktopAPI['reply']>[0]) => void; onOpen: (url: string) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [content, setContent] = useState('{}');
  const [error, setError] = useState('');
  function accept() {
    let data: unknown;
    if (request.schema) { try { data = JSON.parse(content); } catch { setError('请填写有效 JSON'); return; } }
    if (request.questions?.some(question => !answers[question.id]?.trim())) { setError('请回答每个问题'); return; }
    onReply({ id: request.id, accept: true, answers, content: data });
  }
  return <div className="request-card"><div className="request-title"><Icon name="warning" size={15} /><strong>{request.title}</strong><span>待处理</span></div><pre>{request.detail}</pre>
    {request.questions?.map(question => <div className="request-question" key={question.id}><label>{question.question}</label>{question.options?.map(option => <button type="button" key={option.label} title={option.description} className={answers[question.id] === option.label ? 'chosen' : ''} onClick={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))}>{option.label}</button>)}<input aria-label={question.header} type={question.isSecret ? 'password' : 'text'} value={answers[question.id] ?? ''} placeholder="输入你的回答" onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} /></div>)}
    {request.schema ? <><details><summary>所需信息格式</summary><pre>{JSON.stringify(request.schema, null, 2)}</pre></details><textarea aria-label="MCP 请求信息 JSON" value={content} onChange={event => setContent(event.target.value)} /></> : null}
    {request.url && <button onClick={() => onOpen(request.url!)}>打开验证链接</button>}
    {error && <p>{error}</p>}
    <div className="request-actions"><button onClick={() => onReply({ id: request.id, accept: false })}>拒绝 / 取消</button><button className="primary" onClick={accept}>{request.questions ? '提交回答' : '仅允许本次'}</button></div>
  </div>;
}
