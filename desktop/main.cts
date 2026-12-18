import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray } from 'electron';
import { dirname, join, resolve } from 'node:path';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { appendFile, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Store } from './store.cjs';
import { Credentials } from './providers.cjs';
import { Service } from './service.cjs';
import { SnapshotDelivery } from './snapshots.cjs';
import { saveWorkspaceFile, workspacePath } from './files.cjs';
import { forgetConversation, forgetDiscussion } from '../shared/discussions.js';
import { currentSystemDiscussion, discussionDirectory, discussionTitle } from '../shared/system-discussions.js';
import { SystemAssistant } from './system.cjs';
import { screenshotPreview } from './screenshot.cjs';
import { ScreenshotDraft } from './screenshot-draft.cjs';
import { ShortcutsManager } from './shortcuts.cjs';
import { shortcutValues, shortcutLabel } from '../shared/shortcuts.js';
import type { ScreenshotCommit, SystemSelection } from '../shared/system.js';
import type { Conversation, DesktopEvent } from '../shared/models.js';

if (process.env.ASIDE_DATA_DIR) app.setPath('userData', resolve(process.env.ASIDE_DATA_DIR));
app.setName('Aside');
let window: BrowserWindow | undefined;
let service: Service;
let closing = false;
let uiState: string | null = null;
let uiDirty = false;
const system = new SystemAssistant(join(app.getPath('userData'), 'window-context'));
const screenshotDirectory = join(app.getPath('userData'), 'screenshots');
let regionTask: Promise<Conversation | null> | undefined;
let regionController: AbortController | undefined;
type ScreenshotSession = {
  id: string; views: Map<BrowserWindow, ScreenshotDraft>; drafts: ScreenshotDraft[];
  complete: (item: Conversation | null) => void; submitting?: Promise<void>; ended: boolean;
  discussion?: { id: string; title: string; active?: boolean };
};
let screenshotSession: ScreenshotSession | undefined;
let shortcuts: ShortcutsManager;
let shortcutRecorder: Electron.WebContents | undefined;
let panel: BrowserWindow | undefined;
let bubble: BrowserWindow | undefined;
let directory: BrowserWindow | undefined;
let directoryPath: string | undefined;
let tray: Tray | undefined;
let trayMenu: Menu | undefined;
let panelId: string | undefined;
let currentSelection: SystemSelection | undefined;
const openingSelections = new Map<string, Promise<Conversation>>();
const trustedWindows = new Set<BrowserWindow>();
const snapshotDeliveries = new Map<BrowserWindow, SnapshotDelivery>();

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return [...trustedWindows].some(view => !view.isDestroyed() && event.sender === view.webContents && event.senderFrame === view.webContents.mainFrame);
}
function broadcast(event: DesktopEvent) {
  if (event.type === 'snapshot') {
    for (const delivery of snapshotDeliveries.values()) delivery.request();
    return;
  }
  for (const view of trustedWindows) if (!view.isDestroyed()) {
    if (event.type === 'system-status' && (!view.isVisible() || view.isMinimized())) continue;
    view.webContents.send('aside:event', event);
  }
}
function loadSurface(view: BrowserWindow, surface: string) {
  if (process.env.ASIDE_DEV_URL) void view.loadURL(`${process.env.ASIDE_DEV_URL}/?surface=${surface}`);
  else void view.loadFile(join(__dirname, '../../dist/index.html'), { query: { surface } });
}
function secureWindow(view: BrowserWindow, persistent = true) {
  trustedWindows.add(view);
  // Screenshot editors use their own snapshot API.
  const delivery = persistent ? new SnapshotDelivery(() => service.rendererSnapshot(),
    snapshot => view.webContents.send('aside:event', { type: 'snapshot', snapshot }),
    () => !view.isDestroyed() && view.isVisible() && !view.isMinimized()) : undefined;
  if (delivery) {
    snapshotDeliveries.set(view, delivery);
    const visibility = () => delivery.setVisible(view.isVisible() && !view.isMinimized());
    view.on('show', visibility);
    view.on('hide', visibility);
    view.on('minimize', visibility);
    view.on('restore', visibility);
    visibility();
    view.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) delivery.reset();
    });
  }
  let recoveryAttempted = false;
  view.on('closed', () => {
    trustedWindows.delete(view);
    snapshotDeliveries.delete(view);
    if (shortcutRecorder?.isDestroyed()) shortcutRecorder = undefined;
  });
  view.webContents.setWindowOpenHandler(({ url }) => { external(url).catch(() => {}); return { action: 'deny' }; });
  view.webContents.on('will-navigate', (event, url) => {
    if (url === view.webContents.getURL()) return;
    event.preventDefault(); external(url).catch(() => {});
  });
  view.webContents.on('render-process-gone', (_event, details) => {
    delivery?.reset();
    if (closing || details.reason === 'clean-exit') return;
    void appendFile(join(app.getPath('userData'), 'renderer-crashes.log'),
      `${JSON.stringify({ time: new Date().toISOString(), url: view.webContents.getURL(), ...details })}\n`)
      .catch(error => console.error('Aside 无法保存界面崩溃日志', error));
    if (!persistent || view.isDestroyed()) return;
    if (!recoveryAttempted) {
      recoveryAttempted = true;
      view.webContents.reload();
      return;
    }
    // A second crash needs an explicit retry so a broken page cannot reload forever.
    void dialog.showMessageBox(view, {
      type: 'error', title: 'Aside 界面异常',
      message: '界面进程再次退出，自动恢复未能解决问题。',
      detail: '已保存的讨论仍然保留，可以重新加载界面。',
      buttons: ['重新加载', '关闭窗口'], defaultId: 0, cancelId: 1
    }).then(({ response }) => {
      if (closing || view.isDestroyed()) return;
      if (response === 0) view.webContents.reload();
      else view.close();
    }).catch(error => console.error('Aside 无法显示界面恢复提示', error));
  });
  view.webContents.on('did-finish-load', () => {
    delivery?.setReady();
    const errors = Object.values(shortcuts.status.errors);
    if (errors.length) view.webContents.send('aside:event', { type: 'notice', text: errors.join('；') });
    if (view === panel && panelId) view.webContents.send('aside:event', { type: 'system-discussion', id: panelId });
    if (view === directory) view.webContents.send('aside:event', { type: 'system-directory', path: directoryPath });
  });
}
async function showPanel(id?: string) {
  if (closing || regionController) return;
  if (id && !service.store.state.conversations.some(item => item.id === id && (item.systemTarget || item.systemAssistant))) throw new Error('系统讨论不存在');
  const previous = id ?? service.store.state.systemView?.selectedId ?? panelId;
  panelId = discussionDirectory(service.store.state).find(item => item.id === previous)?.id ?? discussionDirectory(service.store.state)[0]?.id;
  if (panelId) await service.saveSystemView({ selectedId: panelId });
  if (closing || regionController) return;
  if (!panel) {
    panel = new BrowserWindow({
      width: 440, height: 690, minWidth: 390, minHeight: 450, show: false, type: 'panel',
      title: 'Aside · 系统助手', titleBarStyle: 'hidden', alwaysOnTop: true,
      backgroundColor: '#fafafa',
      webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    secureWindow(panel);
    const follow = (visible: boolean) => { void system.follow(system.status.enabled && visible).catch(error => {
      system.status.selectionState = 'unknown'; system.status.selectionError = error.message;
      broadcast({ type: 'system-status', system: system.status });
    }); };
    // Electron can emit visibility events before isVisible()/isMinimized() update.
    panel.on('show', () => follow(!panel?.isMinimized()));
    panel.on('hide', () => follow(false));
    panel.on('minimize', () => follow(false));
    panel.on('restore', () => follow(true));
    panel.on('close', event => { if (!closing) { event.preventDefault(); panel?.hide(); } });
    panel.on('closed', () => { panel = undefined; follow(false); });
    loadSurface(panel, 'assistant');
  }
  bubble?.hide();
  directory?.hide();
  const target = id && service.store.state.conversations.find(item => item.id === id)?.systemTarget;
  if (target && (target.adapter === 'browser' || target.visual)) {
    const point = target.bounds ?? target.visual?.bounds ?? screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea;
    panel.setPosition(Math.round(area.x + Math.max(0, area.width - panel.getBounds().width - 16)), area.y + 16);
  }
  if (panel.isMinimized()) panel.restore();
  panel.show();
  panel.focus();
  if (panelId) panel.webContents.send('aside:event', { type: 'system-discussion', id: panelId });
}
async function showDirectory() {
  if (closing || regionController) return;
  directoryPath = (await system.fileContext().catch(() => undefined))?.path;
  if (closing || regionController) return;
  if (!directory) {
    directory = new BrowserWindow({
      width: 390, height: 620, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true,
      resizable: false, backgroundColor: '#fafbf8',
      webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    secureWindow(directory);
    directory.on('blur', () => directory?.hide());
    directory.on('closed', () => { directory = undefined; });
    loadSurface(directory, 'directory');
  }
  const bounds = tray?.getBounds() ?? screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y }).workArea;
  directory.setSize(390, Math.min(620, area.height - 8));
  directory.setPosition(Math.round(Math.max(area.x, Math.min(bounds.x - 195, area.x + area.width - 390))), area.y + 4);
  bubble?.hide();
  directory.show(); directory.focus();
  directory.webContents.send('aside:event', { type: 'system-directory', path: directoryPath });
}
async function captureDiscussion() {
  if (closing || regionController) return;
  const target = await system.capture();
  if (!closing && !regionController) showSelectionChoice(target);
}
function captureScreenshot(discussionId = currentSystemDiscussion(service.store.state)?.id): Promise<Conversation | null> {
  if (regionTask) return regionTask;
  if (closing) return Promise.resolve(null);
  const controller = new AbortController();
  regionController = controller;
  const visible = [...trustedWindows].filter(view => !view.isDestroyed() && view.isVisible());
  const focused = BrowserWindow.getFocusedWindow();
  for (const view of visible) view.hide();
  let complete!: ScreenshotSession['complete'];
  const result = new Promise<Conversation | null>(resolve => { complete = resolve; });
  const discussion = discussionDirectory(service.store.state).find(item => item.id === discussionId);
  const draftSession: ScreenshotSession = { id: randomUUID(), views: new Map(), drafts: [], complete, ended: false,
    discussion: discussion && { id: discussion.id, title: discussionTitle(discussion), active: !!discussion.activeTurn } };
  screenshotSession = draftSession;
  const temporary = join(app.getPath('userData'), 'screenshot-drafts', draftSession.id);
  const end = () => { if (!draftSession.submitting) complete(null); };
  controller.signal.addEventListener('abort', end, { once: true });
  regionTask = (async () => {
    try {
      const target = await system.captureWindow(temporary);
      const bounds = target.visual?.bounds;
      if (!target.visual?.images[0] || !bounds) throw new Error('未取得原窗口截图');
      const display = screen.getDisplayMatching(bounds);
      const source = { app: target.app, bundleId: target.bundleId, document: target.document, url: target.url,
        text: target.visual.text, truncated: target.visual.truncated, filePath: target.visual.filePath };
      const draft = new ScreenshotDraft(draftSession.id, await readFile(target.visual.images[0]), bounds, source, target);
      draftSession.drafts = [draft];
      if (controller.signal.aborted || closing) return null;
      const view = new BrowserWindow({
        ...display.bounds, show: false, frame: false, alwaysOnTop: true, skipTaskbar: true,
        resizable: false, movable: false, hasShadow: false, backgroundColor: '#141619',
        webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
      });
      draftSession.views.set(view, draft);
      view.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      // Stay above app windows while allowing macOS input-method candidates above the editor.
      view.setAlwaysOnTop(true, 'floating');
      secureWindow(view, false);
      view.on('closed', end);
      view.webContents.on('render-process-gone', end);
      view.webContents.once('did-fail-load', end);
      view.once('ready-to-show', () => {
        if (draftSession.ended || controller.signal.aborted || closing) return;
        view.show(); view.focus();
      });
      loadSurface(view, 'screenshot');
      return await result;
    } finally {
      draftSession.ended = true;
      controller.signal.removeEventListener('abort', end);
      screenshotSession = undefined;
      regionController = undefined;
      for (const view of draftSession.views.keys()) if (!view.isDestroyed()) view.destroy();
      await Promise.all(draftSession.drafts.map(draft => draft.cleanup()));
      await rm(temporary, { recursive: true, force: true });
      if (!closing) {
        for (const view of visible) if (!view.isDestroyed() && view !== bubble) view.showInactive();
        if (focused && !focused.isDestroyed() && focused !== bubble) focused.focus();
      }
    }
  })().finally(() => { regionTask = undefined; });
  return regionTask;
}
function screenshotEditor(event: Electron.IpcMainInvokeEvent) {
  const active = screenshotSession;
  const view = BrowserWindow.fromWebContents(event.sender);
  const draft = view && active?.views.get(view);
  if (!trusted(event) || !active || active.ended || !draft) throw new Error('截图编辑请求已失效');
  return { active, draft };
}
function submitScreenshot(event: Electron.IpcMainInvokeEvent, input: ScreenshotCommit): Promise<void> {
  const { active, draft } = screenshotEditor(event);
  if (active.submitting) return active.submitting;
  const work = (async () => {
    const target = await draft.prepare(screenshotDirectory, input);
    if (input.discussionId !== undefined && input.discussionId !== active.discussion?.id) throw new Error('目标讨论已变化，请重新截图');
    if (closing) { active.complete(null); return; }
    let item: Conversation;
    try { item = await service.submitScreenshot(target, input.question.trim(), input.discussionId); }
    catch (error: any) {
      console.error('Unable to save screenshot discussion', error);
      throw new Error(`保存截图讨论失败：${error.message}。内容已保留，可重试或选择新讨论`);
    }
    draft.retain();
    active.complete(item);
    await regionTask;
    if (closing) return;
    await showPanel(item.id);
    if (input.question.trim()) {
      try {
        await service.send({ id: item.id, text: input.question.trim() });
        await service.saveSystemDraft({ id: item.id, text: '' }).catch(() => {});
      } catch (error: any) {
        const report = () => broadcast({ type: 'notice', text: `问题未发送，已保留草稿：${error.message}` });
        if (panel?.webContents.isLoading()) panel.webContents.once('did-finish-load', report);
        else report();
      }
    }
  })().finally(() => {
    active.submitting = undefined;
    if (closing) active.complete(null);
  });
  active.submitting = work;
  return work;
}
function requestScreenshot() {
  void captureScreenshot().catch(async error => {
    await showPanel().catch(() => {});
    const report = () => broadcast({ type: 'notice', text: error.message });
    if (panel?.webContents.isLoading()) panel.webContents.once('did-finish-load', report);
    else report();
  });
}
function discussSelection(input: { selectionId: string; discussionId?: string }): Promise<Conversation> {
  if (!input || typeof input.selectionId !== 'string' || (input.discussionId !== undefined && typeof input.discussionId !== 'string')) return Promise.reject(new Error('选区请求无效'));
  const id = input.selectionId, key = JSON.stringify([id, input.discussionId]);
  const pending = openingSelections.get(key);
  if (pending) return pending;
  if (!currentSelection || currentSelection.id !== id || !system.status.enabled) return Promise.reject(new Error('选区已变化，请重新选择'));
  const work = (async () => {
    const target = await system.pin(id);
    const conversation = await service.createSystemDiscussion(target, input.discussionId);
    await showPanel(conversation.id);
    return conversation;
  })().catch(async error => {
    await showPanel().catch(() => {});
    const report = () => broadcast({ type: 'notice', text: error.message });
    if (panel?.webContents.isLoading()) panel.webContents.once('did-finish-load', report);
    else report();
    throw error;
  }).finally(() => { openingSelections.delete(key); });
  openingSelections.set(key, work);
  return work;
}
function updateSelection(selection?: SystemSelection) {
  if (selection?.id !== currentSelection?.id) bubble?.hide();
  currentSelection = selection;
  broadcast({ type: 'system-status', system: system.status });
}
function showSelectionChoice(selection: SystemSelection) {
  if (!system.status.enabled) return;
  const width = currentSystemDiscussion(service.store.state) ? 340 : 220;
  const height = 62;
  if (!bubble) {
    bubble = new BrowserWindow({
      width, height, show: false, frame: false, transparent: true,
      alwaysOnTop: true, skipTaskbar: true, resizable: false,
      webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    secureWindow(bubble); loadSurface(bubble, 'bubble');
    bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    bubble.on('blur', () => bubble?.hide());
    bubble.on('closed', () => { bubble = undefined; });
  }
  const bounds = selection.bounds ?? { ...screen.getCursorScreenPoint(), width: 0, height: 0 };
  const area = screen.getDisplayNearestPoint({ x: Math.round(bounds.x), y: Math.round(bounds.y) }).workArea;
  bubble.setSize(width, height);
  bubble.setPosition(Math.round(Math.max(area.x, Math.min(bounds.x + bounds.width, area.x + area.width - width))),
    Math.round(Math.max(area.y, Math.min(bounds.y + bounds.height + 5, area.y + area.height - height))));
  directory?.hide();
  bubble.show();
  bubble.focus();
}
async function enableSystem(enabled: boolean) {
  const status = await system.enable(enabled);
  await system.follow(status.enabled && !!panel?.isVisible() && !panel.isMinimized());
  await shortcuts.setAssistantEnabled(status.enabled);
  if (!enabled) { bubble?.hide(); panel?.hide(); }
  service.publish(); return status;
}
async function openDocument(path: string) {
  if (/\.(docx|xlsx|pptx)$/i.test(path)) {
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
    await enableSystem(true);
    return null;
  }
  const workspace = await service.addWorkspace(dirname(path));
  return service.openDocument(workspace.id, path);
}

function flushUI() {
  if (!uiDirty || uiState === null) return;
  const file = join(app.getPath('userData'), 'ui-state.json');
  const fd = openSync(`${file}.tmp`, 'w', 0o600);
  try { writeFileSync(fd, uiState); fsyncSync(fd); }
  finally { closeSync(fd); }
  renameSync(`${file}.tmp`, file);
  uiDirty = false;
}

async function safePath(workspaceId: string, input: string) {
  return workspacePath(service.store.state.workspaces, workspaceId, input);
}
async function external(url: string) {
  const parsed = new URL(url);
  if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('只能打开 HTTP(S) 链接');
  await shell.openExternal(parsed.href);
}

function registerIPC() {
  ipcMain.on('aside:state-request', event => {
    if (!trusted(event)) return;
    const view = BrowserWindow.fromWebContents(event.sender);
    if (view) snapshotDeliveries.get(view)?.request();
  });
  ipcMain.on('aside:snapshotAck', (event, id: unknown) => {
    if (!trusted(event) || typeof id !== 'number') return;
    const view = BrowserWindow.fromWebContents(event.sender);
    if (view) snapshotDeliveries.get(view)?.acknowledge(id);
  });
  ipcMain.handle('aside:screenshotSnapshot', event => {
    const { active, draft } = screenshotEditor(event);
    return { ...draft.snapshot, discussion: active.discussion };
  });
  ipcMain.handle('aside:screenshotCommit', submitScreenshot);
  ipcMain.handle('aside:screenshotCancel', event => {
    const { active } = screenshotEditor(event);
    if (active.submitting) throw new Error('正在发送截图，请稍候');
    active.complete(null);
  });
  ipcMain.handle('aside:systemRecordShortcut', (event, enabled: unknown) => {
    if (!trusted(event) || event.sender === bubble?.webContents || [...screenshotSession?.views.keys() ?? []].some(view => view.webContents === event.sender) || typeof enabled !== 'boolean') throw new Error('快捷键录制请求无效');
    if (enabled) shortcutRecorder = event.sender;
    else if (shortcutRecorder === event.sender) shortcutRecorder = undefined;
  });
  // Acknowledge each UI snapshot in memory; synchronous disk I/O is only done at quit.
  ipcMain.on('aside:uiState', (event, input?: unknown) => {
    try {
      if (!trusted(event) || event.sender !== window?.webContents) throw new Error('IPC 来源无效');
      if (input !== undefined) {
        if (typeof input !== 'string') throw new Error('UI 状态无效');
        const parsed = JSON.parse(input);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('UI 状态无效');
        uiDirty ||= uiState !== input;
        uiState = input;
      }
      event.returnValue = { value: uiState };
    } catch (error: any) { event.returnValue = { error: error.message }; }
  });
  const methods: Record<string, (input: any) => any> = {
    snapshot: () => service.rendererSnapshot(),
    toolOutputs: ids => service.toolOutputs(ids),
    connect: path => service.connect(path),
    configureProvider: input => service.configureProvider(input),
    testProvider: () => service.testProvider(),
    chooseWorkspace: async () => {
      const result = await dialog.showOpenDialog(window!, { title: '选择 Aside 工作目录', properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? null : service.addWorkspace(result.filePaths[0]);
    },
    createConversation: id => service.createConversation(id),
    createComment: input => service.createComment(input),
    chooseDocument: async () => {
      const result = await dialog.showOpenDialog(window!, { title: '打开文档', properties: ['openFile'], filters: [{ name: 'Office / CSV / HTML', extensions: ['docx', 'xlsx', 'pptx', 'csv', 'html', 'htm'] }] });
      if (result.canceled) return null;
      return openDocument(result.filePaths[0]);
    },
    openDocument: async input => openDocument(await safePath(input.workspaceId, input.path)),
    document: input => service.documents.view(input.id, input.revision),
    systemEnable: enabled => enableSystem(enabled === true),
    systemShortcuts: async input => {
      if (closing) throw new Error('Aside 正在退出');
      if (process.platform !== 'darwin') throw new Error('系统助手快捷键目前仅支持 macOS');
      await shortcuts.update(input);
      updateMenus(); service.publish();
    },
    systemRefresh: () => system.refresh(),
    systemPermission: async () => {
      const status = await system.permission();
      if (!status.trusted) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      return status;
    },
    systemCapture: captureDiscussion,
    systemScreenshot: input => captureScreenshot(input?.discussionId),
    systemFocus: input => service.saveSystemFocus(input),
    systemImage: input => {
      if (!input || typeof input.id !== 'string' || (input.messageId !== undefined && typeof input.messageId !== 'string')) throw new Error('讨论无效');
      const item = service.store.state.conversations.find(item => item.id === input.id);
      const message = input.messageId ? item?.messages.find(value => value.id === input.messageId && value.role === 'user') : undefined;
      // Older screenshot messages already saved their original image paths and focus.
      const target = input.messageId ? message?.systemTarget ?? (message?.screenshot && item?.systemTarget?.visual ? {
        ...item.systemTarget, visual: { ...item.systemTarget.visual, images: message.images ?? [],
          capturedAt: message.screenshot.capturedAt, focus: message.screenshot.focus,
          annotatedImage: message.screenshot.focus.length && (message.images?.length ?? 0) > 1 ? message.images!.at(-1) : undefined }
      } : undefined) : item?.systemTarget;
      const previewTarget = input.messageId && target?.visual?.annotatedImage
        ? { ...target, visual: { ...target.visual, images: [target.visual.annotatedImage] } } : target;
      return screenshotPreview([screenshotDirectory, join(app.getPath('userData'), 'window-context')], previewTarget);
    },
    systemCreate: () => service.createSystemDiscussion(),
    systemDirectory: showDirectory,
    systemDirectoryHide: () => directory?.hide(),
    systemView: input => service.saveSystemView(input),
    showMain: () => { if (regionController) return; bubble?.hide(); directory?.hide(); if (!window) createWindow(); window?.show(); window?.focus(); },
    systemDiscuss: discussSelection,
    systemChoiceHide: () => bubble?.hide(),
    systemShow: showPanel,
    systemHide: () => panel?.hide(),
    systemDraft: input => service.saveSystemDraft(input),
    applySystemProposal: input => service.applySystemProposal(input),
    refreshSystemFile: input => service.refreshSystemFile(input),
    createDocumentComment: input => service.createDocumentComment(input),
    applyDocumentProposal: input => service.applyDocumentProposal(input),
    restoreDocument: input => service.restoreDocument(input),
    deleteComment: async id => {
      const deleted = await service.deleteComment(id);
      if (uiState) {
        uiState = JSON.stringify(forgetDiscussion(JSON.parse(uiState), deleted)); uiDirty = true;
        try { flushUI(); }
        catch (error: any) { window?.webContents.send('aside:event', { type: 'notice', text: `讨论已删除，界面状态保存失败：${error.message}` }); }
      }
      return deleted;
    },
    deleteConversation: async id => {
      const deleted = await service.deleteConversation(id);
      if (uiState) {
        uiState = JSON.stringify(forgetConversation(JSON.parse(uiState), deleted)); uiDirty = true;
        try { flushUI(); }
        catch (error: any) { window?.webContents.send('aside:event', { type: 'notice', text: `会话已删除，界面状态保存失败：${error.message}` }); }
      }
      return deleted;
    },
    send: input => service.send(input),
    access: input => service.access(input),
    applyRewrite: input => service.applyRewrite(input),
    restoreAnswer: input => service.restoreAnswer(input),
    interrupt: id => service.interrupt(id),
    resolve: input => service.resolve(input.id, input.resolved),
    reply: input => service.reply(input),
    preferences: input => service.preferences(input),
    login: () => service.login(),
    pickImages: async () => {
      const result = await dialog.showOpenDialog(window!, { properties: ['openFile', 'multiSelections'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] });
      return result.canceled ? [] : result.filePaths;
    },
    files: async ({ workspaceId, directory }) => {
      const path = await safePath(workspaceId, directory || '.');
      const entries = await readdir(path, { withFileTypes: true });
      return entries.filter(item => !['node_modules', '.git', '.DS_Store'].includes(item.name))
        .map(item => ({ name: item.name, path: join(path, item.name), directory: item.isDirectory() }))
        .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
    },
    readFile: async ({ workspaceId, path }) => {
      const actual = await safePath(workspaceId, path);
      const metadata = await stat(actual);
      if (!metadata.isFile() || metadata.size > 1000000) throw new Error('仅预览 1 MB 以内的文本文件');
      const bytes = await readFile(actual);
      if (bytes.includes(0)) throw new Error('此文件不是文本文件');
      return bytes.toString('utf8');
    },
    saveFile: ({ workspaceId, path }) => saveWorkspaceFile(service.store.state.workspaces, workspaceId, path, async name => {
      const result = await dialog.showSaveDialog(window!, { title: '保存文件', defaultPath: join(app.getPath('downloads'), name) });
      return result.canceled ? null : result.filePath ?? null;
    }),
    terminal: input => service.terminal(input),
    stopTerminal: () => service.stopTerminal(),
    exportConversation: async id => {
      const conversation = service.store.state.conversations.find(item => item.id === id);
      if (!conversation) throw new Error('会话不存在');
      const comments = service.store.state.conversations.filter(item => item.parentId === id);
      const text = `# ${conversation.title}\n\n${conversation.messages.map(item => `## ${item.role === 'user' ? '你' : `Aside · v${item.version}`}\n\n${item.text}`).join('\n\n')}${comments.map(comment => `\n\n## 段落讨论 · 原文 v${comment.answerVersion}\n\n> ${comment.quote?.replace(/\n/g, '\n> ')}\n\n${comment.messages.map(item => `${item.role === 'user' ? '**你**' : '**Aside**'}\n\n${item.text}`).join('\n\n')}`).join('')}\n`;
      const result = await dialog.showSaveDialog(window!, { defaultPath: `${conversation.title.replace(/[/\\:]/g, '-')}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (result.canceled || !result.filePath) return null;
      await writeFile(result.filePath, text); return result.filePath;
    },
    openExternal: external
  };
  for (const [name, handler] of Object.entries(methods)) ipcMain.handle(`aside:${name}`, async (event, input) => {
    if (!trusted(event)) throw new Error('IPC 来源无效');
    if ([...screenshotSession?.views.keys() ?? []].some(view => view.webContents === event.sender)) throw new Error('截图浮层不能调用此操作');
    if (event.sender === bubble?.webContents && !['snapshot', 'systemDiscuss', 'systemChoiceHide'].includes(name)) throw new Error('悬浮入口不能调用此操作');
    return handler(input);
  });
}
function createWindow() {
  if (regionController || closing) return;
  window = new BrowserWindow({
    width: 1420, height: 940, minWidth: 1060, minHeight: 650,
    title: 'Aside', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 },
    backgroundColor: '#fafafa',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  secureWindow(window);
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  if (process.env.ASIDE_DEV_URL) void window.loadURL(process.env.ASIDE_DEV_URL);
  else void window.loadFile(join(__dirname, '../../dist/index.html'));
  window.on('closed', () => { window = undefined; });
}
async function showShortcutSettings() {
  await showPanel();
  if (!panel || regionController || closing) return;
  const report = () => panel?.webContents.send('aside:event', { type: 'shortcut-settings' });
  if (panel.webContents.isLoading()) panel.webContents.once('did-finish-load', report);
  else report();
}
function updateMenus() {
  const values = shortcuts.status.values;
  trayMenu = Menu.buildFromTemplate([
    { label: '我的讨论', click: () => { void showDirectory(); } },
    { label: `讨论原应用选区  ${shortcutLabel(values.assistant, true)}`, click: () => { void enableSystem(true).then(captureDiscussion).catch(error => { broadcast({ type: 'notice', text: error.message }); showPanel(); }); } },
    { label: '系统助手', click: () => { void showPanel(); } },
    { label: `截图  ${shortcutLabel(values.screenshot, true)}`, click: requestScreenshot },
    { label: '修改快捷键…', click: () => { void showShortcutSettings(); } },
    { label: '打开 Aside', click: () => { if (!window) createWindow(); window?.show(); } },
    { label: '暂停选区跟随', click: () => { void enableSystem(false); } },
    { type: 'separator' }, { role: 'quit' }
  ]);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Aside', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '显示', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])] },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] },
    { label: '助手', submenu: [
      { label: `讨论原应用选区  ${shortcutLabel(values.assistant, true)}`, click: () => { void enableSystem(true).then(captureDiscussion).catch(error => { broadcast({ type: 'notice', text: error.message }); showPanel(); }); } },
      { label: '系统助手', click: () => { void showPanel(); } },
      { label: `截图  ${shortcutLabel(values.screenshot, true)}`, enabled: process.platform === 'darwin', click: requestScreenshot },
      { label: '修改快捷键…', click: () => { void showShortcutSettings(); } }
    ] }
  ]));
}
app.whenReady().then(async () => {
  const store = new Store(app.getPath('userData'));
  await store.load();
  await rm(join(app.getPath('userData'), 'screenshot-drafts'), { recursive: true, force: true });
  try { uiState = readFileSync(join(app.getPath('userData'), 'ui-state.json'), 'utf8'); }
  catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  shortcuts = new ShortcutsManager(globalShortcut, shortcutValues(store.state.preferences.shortcuts), process.platform === 'darwin', (action, key) => {
    if (shortcutRecorder && !shortcutRecorder.isDestroyed() && BrowserWindow.getFocusedWindow()?.webContents === shortcutRecorder) {
      shortcutRecorder.send('aside:event', { type: 'shortcut-recorded', accelerator: key }); return;
    }
    if (action === 'screenshot') requestScreenshot();
    else void captureDiscussion().catch(error => { broadcast({ type: 'notice', text: error.message }); showPanel(); });
  }, async values => {
    const previous = store.state.preferences.shortcuts;
    store.state.preferences.shortcuts = { ...values };
    try { await store.save(); }
    catch (error) { store.state.preferences.shortcuts = previous; throw error; }
  });
  const credentials = new Credentials(store.directory, {
    encrypt: async value => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('系统密钥加密暂不可用，请解锁系统钥匙串后重试');
      return safeStorage.encryptStringAsync(value);
    },
    decrypt: async value => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('系统密钥加密暂不可用，请解锁系统钥匙串后重试');
      return (await safeStorage.decryptStringAsync(value)).result;
    }
  });
  service = new Service(store, system, () => shortcuts.status, credentials);
  await service.initialize();
  service.on('event', broadcast);
  system.on('selection', updateSelection);
  system.on('status', () => broadcast({ type: 'system-status', system: system.status }));
  // Start the native activation tracker before the floating panel takes focus.
  if (process.platform === 'darwin') await enableSystem(true);
  service.on('open-url', url => external(url).catch(() => {}));
  registerIPC();
  if (process.platform === 'darwin') {
    const image = nativeImage.createFromPath(app.isPackaged
      ? join(process.resourcesPath, 'trayTemplate.png')
      : join(app.getAppPath(), 'desktop/trayTemplate.png'));
    image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setToolTip('Aside · 系统助手');
    tray.on('click', () => { if (directory?.isVisible()) directory.hide(); else void showDirectory(); });
    tray.on('right-click', () => { directory?.hide(); if (trayMenu) tray?.popUpContextMenu(trayMenu); });
  }
  updateMenus();
  createWindow();
  void service.connect().catch(() => {});
}).catch(error => { dialog.showErrorBox('Aside 启动失败', error.message); app.quit(); });
app.on('activate', () => { if (!regionController && !window && service) createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (closing || !service) return;
  event.preventDefault(); closing = true;
  regionController?.abort();
  Promise.resolve(regionTask).catch(() => {}).then(() => shortcuts.flush()).then(() => service.close()).then(() => {
    system.close(); globalShortcut.unregisterAll(); tray?.destroy();
    try { session.defaultSession.flushStorageData(); }
    finally { app.quit(); }
  }).catch(error => { closing = false; dialog.showErrorBox('Aside 保存未完成', error.message); });
});
app.on('will-quit', event => {
  // Commit the acknowledged UI snapshot after pagehide, independently of DOMStorage.
  try { flushUI(); }
  catch (error: any) {
    event.preventDefault(); closing = false;
    dialog.showErrorBox('Aside 界面状态保存失败', error.message);
    return;
  }
  if (app.isReady()) session.defaultSession.flushStorageData();
});
