import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { codexEnvironment } from './environment.cjs';

export type RpcMessage = { id?: string | number; method?: string; params?: any; result?: any; error?: { code: number; message: string } };

/** Codex stdio is newline-delimited JSON, without LSP headers. */
export class CodexRPC extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }>();
  private stderr = '';
  ready = false;

  async start(executable: string, args: string[] = [], cwd?: string, environment: NodeJS.ProcessEnv = {}) {
    if (this.child) throw new Error('Codex 进程已经启动');
    this.stderr = '';
    // Context changes release their thread before another connection resumes it.
    const child = spawn(executable, ['app-server', '--stdio', '-c', 'thread_unload_delay_secs=0', ...args], {
      cwd, env: { ...codexEnvironment(executable), ...environment },
      stdio: 'pipe'
    });
    this.child = child;
    child.stdin.on('error', error => { if (this.child === child) this.fail(error); });
    child.on('error', error => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(new Error(`无法启动 Codex：${error.message}`));
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.fail(new Error(`Codex 进程已退出 (${code ?? signal})${this.stderr ? `\n${this.stderr}` : ''}`));
    });
    child.stderr.on('data', data => { if (this.child === child) this.stderr = (this.stderr + data.toString()).slice(-4000); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (this.child !== child) return;
      try { this.receive(JSON.parse(line)); }
      catch { this.emit('warning', 'Codex 返回了无法解析的事件'); }
    });
    const initialized = await this.request('initialize', {
      clientInfo: { name: 'aside_desktop', title: 'Aside', version: '0.2.7' },
      capabilities: { experimentalApi: true }
    });
    if (this.child !== child) throw new Error('Codex 连接已关闭');
    this.notify('initialized', {});
    this.ready = true;
    return initialized;
  }

  request<T = any>(method: string, params: unknown = {}, timeout = 30000): Promise<T> {
    if (!this.child || this.child.stdin.destroyed) return Promise.reject(new Error('Codex 尚未连接'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeout ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex 请求超时：${method}`));
      }, timeout) : undefined;
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }
  async unsubscribe(threadId: string) {
    let resolveClosed!: () => void;
    let rejectClosed!: (error: Error) => void;
    const closed = new Promise<void>((resolve, reject) => { resolveClosed = resolve; rejectClosed = reject; });
    const onNotification = (message: RpcMessage) => {
      if (message.method === 'thread/closed' && message.params?.threadId === threadId) resolveClosed();
    };
    const onDisconnected = (error: Error) => rejectClosed(error);
    this.on('notification', onNotification);
    this.on('disconnected', onDisconnected);
    const timer = setTimeout(() => rejectClosed(new Error(`Codex 会话释放超时：${threadId}`)), 30000);
    try {
      // The response only acknowledges unsubscribe; thread/closed releases the writer.
      await Promise.all([
        this.request<{ status: string }>('thread/unsubscribe', { threadId }).then(result => {
          if (result.status === 'notLoaded' || result.status === 'notSubscribed') resolveClosed();
          else if (result.status !== 'unsubscribed') throw new Error('Codex 返回了无效的会话释放状态');
        }),
        closed
      ]);
    } finally {
      clearTimeout(timer);
      this.off('notification', onNotification);
      this.off('disconnected', onDisconnected);
    }
  }
  notify(method: string, params: unknown) { this.write({ method, params }); }
  respond(id: string | number, result: unknown) { this.write({ id, result }); }
  reject(id: string | number, message: string) { this.write({ id, error: { code: -32601, message } }); }
  private write(message: unknown) {
    if (!this.child || this.child.stdin.destroyed) throw new Error('Codex 连接已关闭');
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  private receive(message: RpcMessage) {
    if (message.method) {
      this.emit(message.id !== undefined ? 'request' : 'notification', message);
      return;
    }
    const id = Number(message.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(new Error(message.error.message));
    else pending.resolve(message.result);
  }
  private fail(error: Error) {
    this.ready = false;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.emit('disconnected', error);
  }
  stop() {
    const child = this.child;
    this.child = undefined;
    if (child) { child.stdin.end(); child.kill('SIGTERM'); }
    this.fail(new Error('Codex 连接已关闭'));
  }
}
