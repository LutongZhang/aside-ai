import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { SystemBridge, SystemSelection, SystemStatus, SystemFileContext, SystemFileRefresh, ExcelInspection } from '../shared/system.js';
import { inspectExcel } from './excel.cjs';

export class SystemAssistant extends EventEmitter implements SystemBridge {
  status: SystemStatus = { supported: process.platform === 'darwin', enabled: false, trusted: false };
  private child?: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private stderr = '';
  constructor(private readonly imageDirectory: string) { super(); }
  private start() {
    if (!this.status.supported) throw new Error('系统助手第一版支持 macOS');
    if (this.child) return;
    const executable = join(__dirname, '../native/aside-assistant').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1');
    const child = spawn(executable, [], { stdio: 'pipe' });
    this.child = child;
    child.stderr.on('data', bytes => { this.stderr = (this.stderr + bytes.toString()).slice(-3000); });
    createInterface({ input: child.stdout }).on('line', line => {
      if (this.child !== child) return;
      try {
        const data = JSON.parse(line);
        if (data.event === 'selection') {
          if (!this.status.following) return;
          if (data.selectionState !== 'unknown') this.status.selection = data.selection ?? undefined;
          this.status.selectionState = data.selectionState;
          this.status.selectionError = data.selectionError;
          this.emit('selection', this.status.selection); return;
        }
        const pending = this.pending.get(data.id);
        if (!pending) return;
        this.pending.delete(data.id); clearTimeout(pending.timer);
        if (data.error) pending.reject(new Error(data.error)); else pending.resolve(data.result);
      } catch { /* Ignore non-protocol output. */ }
    });
    const disconnected = (error: Error) => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
      this.pending.clear();
      this.status = { ...this.status, enabled: false, following: false, selection: undefined, selectionState: 'unknown', selectionError: error.message, error: error.message };
      this.emit('status', this.status);
    };
    child.on('error', disconnected);
    child.on('exit', () => disconnected(new Error(`系统桥已停止${this.stderr ? `：${this.stderr}` : ''}`)));
  }
  private request(method: string, params: Record<string, unknown> = {}): Promise<any> {
    this.start();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method === 'apply' ? '回写结果未确认，请检查原应用后重新选择' : '原应用响应超时，请重试'));
      }, ['refreshFile', 'fileContext'].includes(method) ? 195000 : 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.stdin.write(`${JSON.stringify({ id, method, params })}\n`, error => {
        if (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
    });
  }
  async enable(enabled: boolean) {
    if (!this.status.supported) return this.status;
    const result = await this.request('enable', { enabled, pid: process.pid });
    this.status = { ...this.status, enabled, trusted: result.trusted, error: undefined, selection: undefined, selectionState: undefined, selectionError: undefined };
    this.emit('status', this.status); return this.status;
  }
  async refresh() {
    if (!this.status.supported) return this.status;
    const wasTrusted = this.status.trusted;
    const result = await this.request('status');
    // macOS caches a denied AX check in the helper. A fresh process observes
    // authorization granted while onboarding; never interrupt another request.
    if (!wasTrusted && !result.trusted && this.pending.size === 0) {
      const child = this.child;
      this.child = undefined;
      child?.kill();
      return this.enable(this.status.enabled);
    }
    this.status.trusted = result.trusted; this.emit('status', this.status); return this.status;
  }
  async permission() {
    const result = await this.request('permission');
    this.status.trusted = result.trusted; this.emit('status', this.status); return this.status;
  }
  async capture(): Promise<SystemSelection> {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    const selection = await this.request('capture');
    this.status.selection = selection; this.status.selectionState = 'selected'; this.status.selectionError = undefined;
    this.emit('selection', selection); return selection;
  }
  async follow(following: boolean) {
    if (!this.status.supported || this.status.following === following) return;
    this.status.following = following;
    // Each opening starts from the discussion reference until an external selection is observed.
    this.status.selection = undefined; this.status.selectionState = undefined; this.status.selectionError = undefined;
    this.emit('selection', undefined);
    await this.request('follow', { following });
  }
  async pin(id: string): Promise<SystemSelection> {
    const selection = await this.request('pin', { id });
    return selection.window && !selection.page ? this.visualContext(selection) : selection;
  }
  async captureWindow(root: string): Promise<SystemSelection> {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    const directory = join(root, randomUUID());
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try { return await this.request('captureWindow', { directory, pid: process.pid }); }
    catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
  }
  async readWindow(target?: SystemSelection): Promise<SystemSelection> {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    return this.request('readWindow', { target, pid: process.pid });
  }
  async visualContext(target: SystemSelection): Promise<SystemSelection> {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    const directory = join(this.imageDirectory, randomUUID());
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      const result = await this.request('visualContext', { target, directory });
      this.status.error = undefined; this.emit('status', this.status);
      return result;
    } catch (error: any) {
      await rm(directory, { recursive: true, force: true });
      this.status.error = error.message; this.emit('status', this.status);
      throw error;
    }
  }
  async fileContext(target?: SystemFileContext, save = false): Promise<SystemFileContext | undefined> {
    if (!this.status.supported || !this.status.enabled) {
      if (target) throw new Error('请先启用系统助手以读取当前文档');
      return undefined;
    }
    return (await this.request('fileContext', { target, save })) ?? undefined;
  }
  async refreshFile(target: SystemFileContext): Promise<SystemFileRefresh> {
    return this.request('refreshFile', { target });
  }
  async inspectWorkbook(target: SystemFileContext): Promise<ExcelInspection> {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    return inspectExcel(target);
  }
  async apply(target: SystemSelection, replacement: string) {
    if (!this.status.enabled) throw new Error('请先启用系统助手');
    await this.request('apply', { id: target.id, replacement });
  }
  close() { this.child?.kill(); }
}
