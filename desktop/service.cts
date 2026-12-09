import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CodexRPC, type RpcMessage } from './rpc.cjs';
import { codexEnvironment } from './environment.cjs';
import { Store } from './store.cjs';
import { commentInput, mainInput, readOnlyOverrides } from './context.cjs';
import { commentReply, commentSchema, parseCommentResponse } from './comment-response.cjs';
import { answerRoot, answerVersions, commentTarget, latestAnswer, rebaseTarget } from '../shared/revisions.cjs';
import type { CommentInput, Conversation, DeletedComment, DeletedConversation, DesktopEvent, Message, Mode, PendingRequest, RequestReply, RewriteTarget, Runtime, SendInput, Tool } from '../shared/models.js';

const exec = promisify(execFile);
const policy = (mode: Mode, cwd: string) => mode === 'read'
  ? { type: 'readOnly', networkAccess: false }
  : { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };
const truncate = (text: string) => text.length > 1000000 ? `${text.slice(0, 1000000)}\n[输出超过 1 MB，已截断]` : text;
type TurnTask = { rpc?: CodexRPC; turnId?: string; userId?: string; syncedTurnIds?: string[]; rewrite?: RewriteTarget; regenerate?: string; responses?: Map<string, string>; prepared: Promise<void> };

export class Service extends EventEmitter {
  runtime: Runtime = { status: 'disconnected', version: '', account: '', models: [] };
  pending = new Map<string, { view: PendingRequest; rpc: CodexRPC; rpcId: string | number; params: any }>();
  private rpc = new CodexRPC();
  private readRPC = new CodexRPC();
  private loaded = new Map<string, CodexRPC>();
  private busy = new Map<string, TurnTask>();
  private writing = new Set<string>();
  private deleting = new Set<string>();
  private revisionTail: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private config: Record<string, any> = {};
  private executable = '';
  private readStarting?: Promise<void>;
  private terminalTask?: { processId: string; workspaceId: string; mode: Mode; rpc?: CodexRPC };
  constructor(public store: Store) {
    super();
    for (const rpc of [this.rpc, this.readRPC]) {
      rpc.on('notification', (message: RpcMessage) => this.notification(rpc, message));
      rpc.on('request', (message: RpcMessage) => this.serverRequest(rpc, message));
      rpc.on('disconnected', (error: Error) => {
        for (const [id, owner] of this.loaded) if (owner === rpc) {
          this.loaded.delete(id);
        }
        for (const [id, task] of this.busy) if (task.rpc === rpc) {
          const conversation = this.store.state.conversations.find(item => item.id === id);
          if (conversation?.activeTurn) this.end(conversation, 'failed', error.message);
        }
        for (const [id, request] of this.pending) if (request.rpc === rpc) this.pending.delete(id);
        if (rpc === this.rpc) { this.runtime.status = 'error'; this.runtime.error = error.message; }
        this.publish();
      });
    }
  }
  snapshot() { return { state: this.store.state, runtime: this.runtime, pending: [...this.pending.values()].map(item => item.view) }; }
  publish(persist = false) {
    if (persist) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.store.save().catch(error => this.emitEvent({ type: 'notice', text: `保存失败：${error.message}` })), 180);
    }
    this.emitEvent({ type: 'snapshot', snapshot: this.snapshot() });
  }
  private emitEvent(event: DesktopEvent) { this.emit('event', event); }
  private conversation(id: string) {
    const conversation = this.store.state.conversations.find(item => item.id === id);
    if (!conversation) throw new Error('找不到会话');
    return conversation;
  }
  private workspace(id: string) {
    const workspace = this.store.state.workspaces.find(item => item.id === id);
    if (!workspace) throw new Error('请先选择工作目录');
    return workspace;
  }
  async connect(path?: string) {
    if (this.runtime.status === 'connecting') throw new Error('Codex 正在连接，请稍候');
    if (this.busy.size || this.terminalTask) throw new Error('请先停止正在运行的任务');
    this.rpc.stop(); this.readRPC.stop(); this.loaded.clear(); this.readStarting = undefined;
    this.runtime = { status: 'connecting', version: '', account: '', models: [] };
    this.publish();
    try {
      const candidates = [path, this.store.state.preferences.codexPath, process.env.ASIDE_CODEX, '/opt/homebrew/bin/codex', '/usr/local/bin/codex'].filter(Boolean) as string[];
      let executable = '';
      for (const candidate of candidates) {
        if (!isAbsolute(candidate)) continue;
        try { await access(candidate); executable = candidate; break; } catch { /* Try next installed location. */ }
      }
      if (!executable) throw new Error('未找到 Codex。请安装 Codex CLI，或在设置中填写可执行文件的绝对路径');
      const { stdout } = await exec(executable, ['--version'], { timeout: 10000, env: codexEnvironment(executable) });
      this.executable = executable;
      await this.rpc.start(executable);
      const [models, account, config] = await Promise.all([
        this.rpc.request('model/list', { limit: 100 }),
        this.rpc.request('account/read', { refreshToken: false }),
        this.rpc.request('config/read', { includeLayers: false })
      ]);
      this.config = config.config ?? {};
      this.runtime = {
        status: 'ready', version: stdout.trim(),
        account: account.account?.type === 'chatgpt' ? `ChatGPT · ${account.account.planType}` : account.account?.type === 'apiKey' ? 'API Key' : account.account?.type ?? (account.requiresOpenaiAuth ? '尚未登录' : '本机模型配置'),
        models: (models.data ?? []).filter((model: any) => !model.hidden).map((model: any) => ({
          id: model.model, name: model.displayName, efforts: model.supportedReasoningEfforts.map((item: any) => item.reasoningEffort),
          defaultEffort: model.defaultReasoningEffort, images: (model.inputModalities ?? []).includes('image')
        }))
      };
      if (!this.store.state.preferences.model) this.store.state.preferences.model = this.config.model ?? models.data?.find((model: any) => model.isDefault)?.model ?? '';
      this.publish(true);
    } catch (error: any) {
      this.runtime.status = 'error'; this.runtime.error = error.message;
      this.publish(); throw error;
    }
  }
  async addWorkspace(path: string) {
    const actual = await realpath(path);
    if (!(await stat(actual)).isDirectory()) throw new Error('请选择一个目录');
    const existing = this.store.state.workspaces.find(item => item.path === actual);
    if (existing) return existing;
    const workspace = { id: randomUUID(), path: actual, name: actual.split('/').pop() || actual };
    this.store.state.workspaces.push(workspace);
    await this.store.save(); this.publish(); return workspace;
  }
  async initialize() {
    const { selectionRange } = await import('../shared/markdown.js');
    for (const comment of this.store.state.conversations.filter(item => item.kind === 'comment' && !item.sourceRange)) {
      const answer = this.store.state.conversations.find(item => item.id === comment.parentId)?.messages.find(item => item.id === comment.answerId);
      if (answer) {
        try { comment.sourceRange = selectionRange(answer.text, answer.id, comment.anchors); }
        catch { /* Existing discussions remain usable even when a partial format cannot be edited. */ }
      }
    }
    if (!this.store.state.conversations.some(item => item.kind === 'main')) await this.createConversation();
  }
  async createConversation(workspaceId?: string) {
    if (!workspaceId) {
      let workspace = this.store.state.workspaces.find(item => item.kind === 'chat');
      if (!workspace) {
        const path = join(this.store.directory, 'chat-workspace');
        await mkdir(path, { recursive: true });
        workspace = { id: randomUUID(), path: await realpath(path), name: '普通对话', kind: 'chat' };
        this.store.state.workspaces.push(workspace);
      }
      workspaceId = workspace.id;
    }
    this.workspace(workspaceId);
    const conversation: Conversation = {
      id: randomUUID(), workspaceId, title: '新对话', kind: 'main', anchors: [],
      resolved: false, syncedTurnIds: [], messages: [], tools: [], diff: '', mode: 'read', createdAt: Date.now()
    };
    this.store.state.conversations.push(conversation);
    await this.store.save(); this.publish(); return conversation;
  }
  async createComment(input: CommentInput) {
    const parent = this.conversation(input.parentId);
    if (this.deleting.has(parent.id)) throw new Error('这个会话正在删除');
    const answer = parent.messages.find(item => item.id === input.answerId && item.role === 'assistant');
    if (parent.kind !== 'main' || !answer || answer.status !== 'completed') throw new Error('请在已完成的回答上创建讨论');
    if (!input.quote?.trim() || !input.anchors.length) throw new Error('请先选中原文');
    const { selectionRange } = await import('../shared/markdown.js');
    if (this.deleting.has(parent.id) || !this.store.state.conversations.includes(parent)) throw new Error('这个会话正在删除或已删除');
    let sourceRange;
    try { sourceRange = selectionRange(answer.text, answer.id, input.anchors); }
    catch { /* Discussion supports all selections; rewrite requires an exact Markdown interval. */ }
    const conversation: Conversation = {
      id: randomUUID(), workspaceId: parent.workspaceId, title: input.quote.slice(0, 30),
      kind: 'comment', parentId: parent.id, quote: input.quote, answerId: answer.id,
      answerVersion: answer.version, anchors: input.anchors, resolved: false, syncedTurnIds: [],
      messages: [], tools: [], diff: '', mode: 'read', createdAt: Date.now(), sourceRange
    };
    this.store.state.conversations.push(conversation);
    await this.store.save(); this.publish(); return conversation;
  }
  async deleteComment(id: string): Promise<DeletedComment> {
    const comment = this.conversation(id);
    if (comment.kind !== 'comment') throw new Error('只能删除独立讨论');
    const deleted = await this.removeConversations([comment]);
    return { id, proposalIds: deleted.proposalIds };
  }
  async deleteConversation(id: string): Promise<DeletedConversation> {
    const main = this.conversation(id);
    if (main.kind !== 'main') throw new Error('只能删除主会话');
    return this.removeConversations([main, ...this.store.state.conversations.filter(item => item.parentId === id)]);
  }
  private async releaseConversation(conversation: Conversation) {
    const id = conversation.id;
    const task = this.busy.get(id);
    // Preparation checks the deletion flag before it can submit another turn.
    if (task && !task.turnId) await task.prepared;
    if (conversation.activeTurn && conversation.activeTurn !== 'preparing') {
      try { await this.interrupt(id); }
      catch (error) {
        // The turn can finish before interrupt arrives; unsubscribe still releases its writer.
        if (!(error instanceof Error) || error.message !== 'no active turn to interrupt') throw error;
      }
    }
    const owner = this.loaded.get(id);
    if (owner && conversation.threadId) {
      await owner.unsubscribe(conversation.threadId);
      if (this.loaded.get(id) === owner) this.loaded.delete(id);
    }
    if (this.busy.has(id)) this.end(conversation, 'interrupted');
  }
  private async removeConversations(targets: Conversation[]): Promise<DeletedConversation> {
    if (targets.some(item => this.deleting.has(item.id))) throw new Error('会话或讨论正在删除');
    // Freeze the entire family before waiting for any task to release its writer.
    for (const item of targets) this.deleting.add(item.id);
    try {
      for (const item of targets) await this.releaseConversation(item);
      return await this.revise(async () => {
        const conversations = this.store.state.conversations;
        const records = targets.map(item => ({ item, index: conversations.indexOf(item) })).sort((a, b) => a.index - b.index);
        const deleted = {
          id: targets[0].id, conversationIds: targets.map(item => item.id),
          messageIds: targets.flatMap(item => item.messages.map(message => message.id)),
          proposalIds: targets.flatMap(item => item.messages.flatMap(message => message.rewrite ? [message.rewrite.id] : []))
        };
        for (const record of [...records].reverse()) conversations.splice(record.index, 1);
        try { await this.store.save(); }
        catch (error) {
          for (const record of records) conversations.splice(record.index, 0, record.item);
          this.publish(); throw error;
        }
        this.publish(); return deleted;
      });
    } finally { for (const item of targets) this.deleting.delete(item.id); }
  }
  private revise<T>(operation: () => Promise<T>) {
    const result = this.revisionTail.then(operation);
    this.revisionTail = result.catch(() => {});
    return result;
  }
  async applyRewrite(input: { commentId: string; proposalId: string; replacement: string }) {
    return this.revise(async () => {
      const comment = this.conversation(input.commentId);
      if (this.deleting.has(comment.id)) throw new Error('这条讨论正在删除');
      const parent = this.conversation(comment.parentId!);
      const proposal = comment.messages.find(item => item.rewrite?.id === input.proposalId)?.rewrite;
      if (comment.kind !== 'comment' || !proposal) throw new Error('找不到改写建议');
      if (proposal.status === 'applied') throw new Error('这条改写已经应用');
      if (typeof input.replacement !== 'string' || input.replacement.length > 1000000) throw new Error('改写文字无效或超过 1 MB');
      let target;
      try { target = rebaseTarget(parent.messages, proposal); }
      catch (error: any) {
        proposal.status = 'conflict'; proposal.error = error.message;
        await this.store.save(); this.publish();
        throw error;
      }
      if (input.replacement === target.original) throw new Error('改写内容与原文相同');
      const base = parent.messages.find(item => item.id === target.baseAnswerId)!;
      const regenerating = parent.messages.find(item => item.id === this.busy.get(parent.id)?.regenerate);
      if (regenerating && answerRoot(parent.messages, regenerating).id === answerRoot(parent.messages, base).id) throw new Error('这条回答正在重新生成，请完成后再应用改写');
      const message: Message = {
        id: randomUUID(), role: 'assistant', turnId: base.turnId, status: 'completed',
        createdAt: Date.now(), version: Math.max(...answerVersions(parent.messages, base).map(item => item.version)) + 1,
        replaces: base.id, text: base.text.slice(0, target.range.start) + input.replacement + base.text.slice(target.range.end),
        revision: { kind: 'rewrite', patch: { ...target.range, replacement: input.replacement }, commentId: comment.id, proposalId: proposal.id }
      };
      const previous = { ...proposal };
      parent.messages.push(message);
      Object.assign(proposal, { status: 'applied', appliedAnswerId: message.id, replacement: input.replacement, error: undefined });
      try { await this.store.save(); }
      catch (error) {
        parent.messages.splice(parent.messages.indexOf(message), 1);
        Object.assign(proposal, previous); proposal.appliedAnswerId = previous.appliedAnswerId;
        this.publish(); throw error;
      }
      this.publish(); return message;
    });
  }
  async restoreAnswer(input: { conversationId: string; answerId: string }) {
    return this.revise(async () => {
      const parent = this.conversation(input.conversationId);
      if (this.deleting.has(parent.id)) throw new Error('这个会话正在删除');
      const original = parent.messages.find(item => item.id === input.answerId && item.role === 'assistant' && item.status === 'completed');
      if (parent.kind !== 'main' || !original) throw new Error('找不到回答版本');
      if (parent.activeTurn) throw new Error('请先等待主对话任务结束再恢复版本');
      const latest = latestAnswer(parent.messages, original);
      if (latest.id === original.id) throw new Error('这已经是最新版本');
      const message: Message = {
        id: randomUUID(), role: 'assistant', turnId: latest.turnId, status: 'completed', createdAt: Date.now(),
        version: Math.max(...answerVersions(parent.messages, original).map(item => item.version)) + 1,
        replaces: latest.id, text: original.text,
        revision: { kind: 'restore', restoredFrom: original.id, patch: { start: 0, end: latest.text.length, replacement: original.text } }
      };
      parent.messages.push(message);
      try { await this.store.save(); }
      catch (error) { parent.messages.splice(parent.messages.indexOf(message), 1); this.publish(); throw error; }
      this.publish(); return message;
    });
  }
  private async connection(mode: Mode) {
    if (this.runtime.status !== 'ready') throw new Error('请先连接本机 Codex');
    if (mode === 'write') return this.rpc;
    if (!this.readRPC.ready) {
      if (!this.readStarting) {
        const overrides = readOnlyOverrides(this.config);
        // A separate process prevents parent MCP connections leaking into a read-only comment.
        this.readStarting = this.readRPC.start(this.executable, Object.entries(overrides).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]))
          .then(() => {}).catch(error => { this.readRPC.stop(); throw error; })
          .finally(() => { this.readStarting = undefined; });
      }
      await this.readStarting;
    }
    return this.readRPC;
  }
  private async ensureThread(conversation: Conversation, rpc: CodexRPC, mode: Mode) {
    const owner = this.loaded.get(conversation.id);
    if (owner === rpc) return;
    const cwd = this.workspace(conversation.workspaceId).path;
    const config = mode === 'read' ? (await this.rpc.request('config/read', { cwd, includeLayers: false })).config : {};
    const common = {
      cwd, model: this.store.state.preferences.model || null,
      approvalPolicy: mode === 'read' ? 'never' : 'on-request',
      sandbox: mode === 'read' ? 'read-only' : 'workspace-write',
      config: mode === 'read' ? readOnlyOverrides(config) : undefined,
      developerInstructions: `你是 Aside 中的 ${conversation.kind === 'main' ? '主对话' : '原文旁的独立讨论'}。使用中文。${mode === 'read' ? '本次只读解释，禁止修改文件、调用远端写入接口或绕过沙箱。' : '用户已选择执行模式，可以在工作目录内修改；扩大权限仍需用户批准。'} ${conversation.kind === 'comment' ? '独立保留本讨论历史；同步来的主对话仅作背景，本次 task 决定行动。引用原文版本保持不变。' : ''}`
    };
    if (owner && conversation.threadId) {
      await owner.unsubscribe(conversation.threadId);
      if (this.loaded.get(conversation.id) === owner) this.loaded.delete(conversation.id);
    }
    const result = conversation.threadId
      ? await rpc.request('thread/resume', { threadId: conversation.threadId, ...common })
      : await rpc.request('thread/start', common);
    conversation.threadId = result.thread.id;
    this.loaded.set(conversation.id, rpc);
    await this.store.save();
  }
  async send(input: SendInput) {
    const conversation = this.conversation(input.id);
    if (this.deleting.has(input.id)) throw new Error('这条讨论正在删除');
    if (!input.text?.trim() && !input.images?.length) throw new Error('请输入问题');
    if (this.busy.has(input.id) || conversation.activeTurn) throw new Error('这个会话仍在运行');
    if (input.mode !== 'read' && input.mode !== 'write') throw new Error('权限模式无效');
    const regenerate = input.regenerate ? conversation.messages.find(item => item.id === input.regenerate) : undefined;
    if (input.regenerate && (conversation.kind !== 'main' || !regenerate || regenerate.role !== 'assistant' ||
      regenerate.status !== 'completed' || latestAnswer(conversation.messages, regenerate).id !== regenerate.id)) throw new Error('只能重新生成当前已完成的主对话回答');
    if (input.mode === 'write' && this.writing.has(conversation.workspaceId)) throw new Error('这个工作目录已有修改任务，请等待完成');
    // Snapshot is captured before the first await, including when the parent is generating.
    const parent = conversation.kind === 'comment' ? this.conversation(conversation.parentId!) : undefined;
    let rewrite: RewriteTarget | undefined, unavailable: string | undefined;
    if (parent) {
      try { rewrite = commentTarget(parent, conversation); }
      catch (error: any) { unavailable = error.message; }
    }
    const context = parent ? commentInput(parent, conversation, input.text.trim(), rewrite, unavailable) : undefined;
    const textInput = context?.text ?? mainInput(conversation, input.text.trim());
    let finishPreparation!: () => void;
    const prepared = new Promise<void>(resolve => { finishPreparation = resolve; });
    const task: TurnTask = { syncedTurnIds: context?.turnIds, rewrite, regenerate: input.regenerate, responses: parent ? new Map() : undefined, prepared };
    this.busy.set(input.id, task);
    if (input.mode === 'write') this.writing.add(conversation.workspaceId);
    conversation.mode = input.mode; conversation.error = undefined; conversation.activeTurn = 'preparing';
    this.publish();
    let userId: string | undefined;
    try {
      const rpc = await this.connection(input.mode);
      if (this.busy.get(input.id) !== task || !rpc.ready) throw new Error('Codex 连接已关闭');
      if (this.deleting.has(input.id)) throw new Error('讨论正在删除，本次发送已取消');
      task.rpc = rpc;
      await this.ensureThread(conversation, rpc, input.mode);
      if (this.busy.get(input.id) !== task || !rpc.ready) throw new Error('Codex 连接已关闭');
      if (this.deleting.has(input.id)) throw new Error('讨论正在删除，本次发送已取消');
      const replaced = regenerate;
      userId = randomUUID();
      task.userId = userId;
      conversation.messages.push({
        id: userId, role: 'user', text: input.text.trim(), images: input.images,
        turnId: 'preparing', status: 'streaming', createdAt: Date.now(), version: 1
      });
      if (conversation.messages.filter(item => item.role === 'user').length === 1) conversation.title = input.text.trim().slice(0, 32) || '图片讨论';
      this.publish(true);
      const requestInput: any[] = [{ type: 'text', text: textInput, text_elements: [] }];
      for (const path of input.images ?? []) {
        if (!isAbsolute(path) || !(await stat(path)).isFile()) throw new Error('图片文件不存在');
        requestInput.push({ type: 'localImage', path });
      }
      if (this.busy.get(input.id) !== task || !rpc.ready) throw new Error('Codex 连接已关闭');
      if (this.deleting.has(input.id)) throw new Error('讨论正在删除，本次发送已取消');
      // Metadata is kept locally; protocol output is rendered without fabricated replies.
      if (replaced) (conversation as any)._regenerate = { id: replaced.id, version: replaced.version + 1 };
      const result = await rpc.request('turn/start', {
        threadId: conversation.threadId, input: requestInput,
        clientUserMessageId: userId, model: this.store.state.preferences.model || null,
        effort: this.store.state.preferences.effort || null,
        approvalPolicy: input.mode === 'read' ? 'never' : 'on-request',
        ...(parent ? { outputSchema: commentSchema } : {}),
        sandboxPolicy: policy(input.mode, this.workspace(conversation.workspaceId).path)
      });
      if (this.busy.get(input.id) !== task || !this.acceptTurn(conversation, task, result.turn.id)) return;
      // A save failure cannot stop a turn already accepted by Codex.
      await this.store.save().catch(error => this.emitEvent({ type: 'notice', text: `保存失败：${error.message}` }));
      this.publish();
    } catch (error: any) {
      if (this.busy.get(input.id) === task) {
        if (userId) {
          const message = conversation.messages.find(item => item.id === userId);
          if (message) message.status = 'failed';
        }
        this.end(conversation, 'failed', error.message);
      }
      throw error;
    } finally { finishPreparation(); }
  }
  private acceptTurn(conversation: Conversation, task: TurnTask, turnId: string) {
    if (!task.userId) return false;
    if (task.turnId) return task.turnId === turnId;
    // A late old turn must not claim a new send awaiting its start response.
    if (conversation.messages.some(message => message.role === 'user' && message.id !== task.userId && message.turnId === turnId)) return false;
    task.turnId = turnId;
    conversation.activeTurn = turnId;
    const user = conversation.messages.find(message => message.id === task.userId)!;
    user.turnId = turnId; user.status = 'completed';
    if (task.syncedTurnIds) conversation.syncedTurnIds = task.syncedTurnIds;
    return true;
  }
  private end(conversation: Conversation, status: 'completed' | 'interrupted' | 'failed', error?: string) {
    const task = this.busy.get(conversation.id);
    for (const message of conversation.messages) if (message.status === 'streaming') message.status = status;
    if (status === 'completed' && task?.responses) {
      const answer = conversation.messages.filter(item => item.role === 'assistant' && item.turnId === task.turnId).at(-1);
      try {
        if (!answer) throw new Error('Missing response');
        const data = parseCommentResponse(task.responses.get(answer.id) ?? '');
        answer.text = data.reply;
        if (data.replacement !== null && task.rewrite && data.replacement !== task.rewrite.original) {
          answer.rewrite = { ...task.rewrite, id: randomUUID(), replacement: data.replacement, status: 'ready' };
        }
      } catch { error = 'AI 未返回有效的讨论回复，请重试'; }
    }
    for (const tool of conversation.tools) if (tool.status === 'running' || tool.status === 'inProgress') tool.status = status;
    conversation.error = error; delete conversation.activeTurn; delete (conversation as any)._regenerate;
    this.busy.delete(conversation.id);
    if (conversation.mode === 'write') this.writing.delete(conversation.workspaceId);
    for (const [id, pending] of this.pending) if (pending.view.conversationId === conversation.id) this.pending.delete(id);
    this.publish(true);
  }
  private notification(rpc: CodexRPC, message: RpcMessage) {
    const params = message.params ?? {};
    if (message.method === 'command/exec/outputDelta') {
      if (params.processId === this.terminalTask?.processId) {
        this.emitEvent({ type: 'terminal', text: Buffer.from(params.deltaBase64 ?? '', 'base64').toString(), running: true });
      }
      return;
    }
    if (message.method === 'account/login/completed') {
      this.rpc.request('account/read', { refreshToken: false }).then(result => {
        this.runtime.account = result.account ? '已登录 Codex' : '尚未登录'; this.publish();
      }).catch(() => {});
      return;
    }
    const conversation = this.store.state.conversations.find(item => item.threadId === params.threadId && this.loaded.get(item.id) === rpc);
    if (!conversation) return;
    const task = this.busy.get(conversation.id);
    const eventTurnId = params.turnId ?? params.turn?.id;
    if (eventTurnId && (!task || task.rpc !== rpc || !this.acceptTurn(conversation, task, eventTurnId))) return;
    if (message.method !== 'thread/tokenUsage/updated' && (!task || task.rpc !== rpc)) return;
    const turnId = params.turnId ?? params.turn?.id ?? conversation.activeTurn ?? '';
    if (message.method === 'turn/started') {
      this.publish(true); return;
    }
    if (message.method === 'item/agentMessage/delta') {
      let item = conversation.messages.find(item => item.id === params.itemId);
      if (!item) {
        const regeneration = (conversation as any)._regenerate;
        item = { id: params.itemId, role: 'assistant', text: '', status: 'streaming', turnId, createdAt: Date.now(), version: regeneration?.version ?? 1, replaces: regeneration?.id };
        conversation.messages.push(item);
      }
      if (task?.responses) {
        const raw = (task.responses.get(item.id) ?? '') + params.delta;
        task.responses.set(item.id, raw); item.text = commentReply(raw);
      } else item.text += params.delta;
    } else if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = params.item;
      if (!item) return;
      if (item.type === 'agentMessage') {
        let existing = conversation.messages.find(message => message.id === item.id);
        if (!existing) {
          const regeneration = (conversation as any)._regenerate;
          existing = { id: item.id, role: 'assistant', text: '', turnId, status: 'streaming', createdAt: Date.now(), version: regeneration?.version ?? 1, replaces: regeneration?.id };
          conversation.messages.push(existing);
        }
        if (typeof item.text === 'string') {
          if (task?.responses) { task.responses.set(item.id, item.text); existing.text = commentReply(item.text); }
          else existing.text = item.text;
        }
        // Item completion is not turn completion; the model may still be running tools.
      } else if (item.type !== 'userMessage' && item.type !== 'reasoning') {
        let tool = conversation.tools.find(tool => tool.id === item.id);
        const detail = item.command ?? (item.changes ? JSON.stringify(item.changes, null, 2) : item.arguments ? JSON.stringify(item.arguments, null, 2) : item.query ?? item.text ?? '');
        if (!tool) {
          tool = { id: item.id, turnId, type: item.type, title: toolTitle(item), status: 'running', detail, output: '' };
          conversation.tools.push(tool);
        }
        tool.status = message.method === 'item/completed' ? item.status ?? 'completed' : 'running';
        tool.detail = detail;
        if (item.aggregatedOutput != null) tool.output = truncate(item.aggregatedOutput);
        if (item.result != null || item.error != null) tool.output = truncate(JSON.stringify(item.result ?? item.error, null, 2));
      }
    } else if (message.method === 'item/commandExecution/outputDelta' || message.method === 'item/fileChange/outputDelta') {
      const tool = conversation.tools.find(item => item.id === params.itemId);
      if (tool) tool.output = truncate(tool.output + params.delta);
    } else if (message.method === 'turn/diff/updated') {
      conversation.diff = params.diff ?? '';
    } else if (message.method === 'thread/tokenUsage/updated') {
      conversation.tokenUsage = { used: params.tokenUsage?.last?.totalTokens ?? 0, limit: params.tokenUsage?.modelContextWindow ?? null };
    } else if (message.method === 'turn/completed') {
      this.end(conversation, params.turn.status === 'completed' ? 'completed' : params.turn.status === 'interrupted' ? 'interrupted' : 'failed', params.turn.error?.message);
    } else if (message.method === 'error') {
      conversation.error = params.error?.message ?? 'Codex 运行错误';
    } else if (message.method === 'serverRequest/resolved') {
      for (const [id, item] of this.pending) if (item.rpcId === params.requestId && item.rpc === rpc) this.pending.delete(id);
    } else return;
    this.publish(true);
  }
  private serverRequest(rpc: CodexRPC, message: RpcMessage) {
    const params = message.params ?? {}, rpcId = message.id!;
    if (message.method === 'currentTime/read') { rpc.respond(rpcId, { currentTimeAt: Math.floor(Date.now() / 1000) }); return; }
    const conversation = this.store.state.conversations.find(item => item.threadId === params.threadId && this.loaded.get(item.id) === rpc);
    const supported = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request'];
    if (!conversation || !supported.includes(message.method!)) {
      rpc.reject(rpcId, `Aside 暂不支持这个服务端请求：${message.method}`); return;
    }
    const task = this.busy.get(conversation.id);
    if (!task || task.rpc !== rpc || (params.turnId && !this.acceptTurn(conversation, task, params.turnId))) {
      rpc.reject(rpcId, '这个任务已经结束'); return;
    }
    if (conversation.mode === 'read' && message.method!.includes('requestApproval')) {
      rpc.respond(rpcId, message.method === 'item/permissions/requestApproval' ? { permissions: {}, scope: 'turn' } : { decision: 'decline' });
      this.emitEvent({ type: 'notice', text: '只读讨论已拒绝扩大权限。需要修改时请选择「执行」再发送。' });
      return;
    }
    const id = randomUUID();
    const view: PendingRequest = {
      id, conversationId: conversation.id, method: message.method!,
      title: message.method === 'item/tool/requestUserInput' ? 'Codex 需要你的回答' : message.method === 'mcpServer/elicitation/request' ? `${params.serverName} 请求信息` : '待批准的操作',
      detail: params.command ?? params.reason ?? params.message ?? JSON.stringify(params.permissions ?? params, null, 2),
      questions: params.questions, schema: params.requestedSchema, url: params.url
    };
    this.pending.set(id, { view, rpc, rpcId, params }); this.publish();
  }
  async reply(input: RequestReply) {
    const request = this.pending.get(input.id);
    if (!request) throw new Error('这个请求已经结束');
    if (input.accept && this.deleting.has(request.view.conversationId)) throw new Error('这个会话正在删除');
    const { method } = request.view;
    let result: unknown;
    if (method === 'item/tool/requestUserInput') {
      result = { answers: Object.fromEntries((request.view.questions ?? []).map(question => [question.id, { answers: [input.answers?.[question.id] ?? '用户取消回答'] }])) };
    } else if (method === 'item/permissions/requestApproval') result = { permissions: input.accept ? request.params.permissions : {}, scope: 'turn' };
    else if (method === 'mcpServer/elicitation/request') result = { action: input.accept ? 'accept' : 'decline', content: input.content ?? null };
    else result = { decision: input.accept ? 'accept' : 'decline' };
    request.rpc.respond(request.rpcId, result);
    this.pending.delete(input.id); this.publish();
  }
  async interrupt(id: string) {
    const conversation = this.conversation(id);
    const rpc = this.loaded.get(id);
    if (!rpc || !conversation.activeTurn || conversation.activeTurn === 'preparing') throw new Error('任务正在准备，请稍后停止');
    const turnId = conversation.activeTurn;
    for (const [requestId, pending] of this.pending) if (pending.view.conversationId === id) await this.reply({ id: requestId, accept: false });
    if (conversation.activeTurn === turnId) await rpc.request('turn/interrupt', { threadId: conversation.threadId, turnId });
  }
  async resolve(id: string, resolved: boolean) {
    if (this.deleting.has(id)) throw new Error('这条讨论正在删除');
    this.conversation(id).resolved = resolved; await this.store.save(); this.publish();
  }
  async preferences(input: Partial<Store['state']['preferences']>) {
    for (const key of ['model', 'effort', 'codexPath'] as const) if (typeof input[key] === 'string') this.store.state.preferences[key] = input[key]!;
    await this.store.save(); this.publish();
  }
  async login() {
    if (!this.rpc.ready) await this.connect();
    const result = await this.rpc.request('account/login/start', { type: 'chatgpt' });
    if (result.authUrl) this.emit('open-url', result.authUrl);
    this.emitEvent({ type: 'notice', text: '已在浏览器打开 Codex 登录，完成后返回 Aside' });
  }
  async terminal(input: { workspaceId: string; command: string; mode: Mode }) {
    if (this.terminalTask) throw new Error('终端命令仍在运行');
    if (!input.command.trim()) return;
    if (input.mode !== 'read' && input.mode !== 'write') throw new Error('终端权限模式无效');
    if (input.mode === 'write' && this.writing.has(input.workspaceId)) throw new Error('这个目录已有修改任务');
    const processId = randomUUID();
    const task = { processId, workspaceId: input.workspaceId, mode: input.mode, rpc: undefined as CodexRPC | undefined };
    this.terminalTask = task;
    if (input.mode === 'write') this.writing.add(input.workspaceId);
    this.emitEvent({ type: 'terminal', text: `$ ${input.command}\n`, running: true });
    try {
      const rpc = await this.connection(input.mode);
      if (this.terminalTask !== task) return;
      task.rpc = rpc;
      const result = await rpc.request('command/exec', {
        command: ['/bin/zsh', '-lc', input.command], cwd: this.workspace(input.workspaceId).path,
        processId, streamStdoutStderr: true, timeoutMs: 120000,
        sandboxPolicy: policy(input.mode, this.workspace(input.workspaceId).path)
      }, 0);
      if (this.terminalTask === task) this.emitEvent({ type: 'terminal', text: `\n退出码 ${result.exitCode}\n`, running: false });
    } catch (error: any) {
      if (this.terminalTask === task) this.emitEvent({ type: 'terminal', text: `\n${error.message}\n`, running: false });
    } finally {
      // Cancelled preparation must not release a newer task's write lock.
      if (this.terminalTask === task) {
        this.terminalTask = undefined;
        if (input.mode === 'write') this.writing.delete(input.workspaceId);
      }
    }
  }
  async stopTerminal() {
    const task = this.terminalTask;
    if (!task) return;
    if (task.rpc) await task.rpc.request('command/exec/terminate', { processId: task.processId });
    else {
      this.terminalTask = undefined;
      if (task.mode === 'write') this.writing.delete(task.workspaceId);
      this.emitEvent({ type: 'terminal', text: '\n已取消，命令未执行\n', running: false });
    }
  }
  async close() {
    clearTimeout(this.timer);
    this.rpc.stop(); this.readRPC.stop();
    await this.revisionTail;
    await this.store.save(); await this.store.flush();
  }
}
function toolTitle(item: any): string {
  const titles: Record<string, string> = { commandExecution: '正在运行命令', fileChange: '文件变更', webSearch: '正在搜索网页', plan: '任务计划', contextCompaction: '正在压缩上下文', imageView: '正在查看图片' };
  return item.type === 'mcpToolCall' ? `${item.server} · ${item.tool}` : titles[item.type] ?? item.type;
}
