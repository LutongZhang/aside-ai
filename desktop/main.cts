import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { join, resolve } from 'node:path';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { Store } from './store.cjs';
import { Service } from './service.cjs';
import { saveWorkspaceFile, workspacePath } from './files.cjs';
import { forgetConversation, forgetDiscussion } from '../shared/discussions.js';

if (process.env.ASIDE_DATA_DIR) app.setPath('userData', resolve(process.env.ASIDE_DATA_DIR));
app.setName('Aside');
let window: BrowserWindow | undefined;
let service: Service;
let closing = false;
let uiState: string | null = null;
let uiDirty = false;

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
  // Acknowledge each UI snapshot in memory; synchronous disk I/O is only done at quit.
  ipcMain.on('aside:uiState', (event, input?: unknown) => {
    try {
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('IPC 来源无效');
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
    snapshot: () => service.snapshot(),
    connect: path => service.connect(path),
    chooseWorkspace: async () => {
      const result = await dialog.showOpenDialog(window!, { title: '选择 Aside 工作目录', properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? null : service.addWorkspace(result.filePaths[0]);
    },
    createConversation: id => service.createConversation(id),
    createComment: input => service.createComment(input),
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
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('IPC 来源无效');
    return handler(input);
  });
}
function createWindow() {
  window = new BrowserWindow({
    width: 1420, height: 940, minWidth: 1060, minHeight: 650,
    title: 'Aside', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 19 },
    backgroundColor: '#fafafa',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  window.webContents.setWindowOpenHandler(({ url }) => { external(url).catch(() => {}); return { action: 'deny' }; });
  window.webContents.on('will-navigate', (event, url) => {
    if (url === window?.webContents.getURL()) return;
    event.preventDefault(); external(url).catch(() => {});
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.on('did-finish-load', () => window?.webContents.send('aside:event', { type: 'snapshot', snapshot: service.snapshot() }));
  if (process.env.ASIDE_DEV_URL) void window.loadURL(process.env.ASIDE_DEV_URL);
  else void window.loadFile(join(__dirname, '../../dist/index.html'));
  window.on('closed', () => { window = undefined; });
}
app.whenReady().then(async () => {
  const store = new Store(app.getPath('userData'));
  await store.load();
  try { uiState = readFileSync(join(app.getPath('userData'), 'ui-state.json'), 'utf8'); }
  catch (error: any) { if (error.code !== 'ENOENT') throw error; }
  service = new Service(store);
  await service.initialize();
  service.on('event', event => { if (window && !window.isDestroyed()) window.webContents.send('aside:event', event); });
  service.on('open-url', url => external(url).catch(() => {}));
  registerIPC();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Aside', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '显示', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }])] },
    { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] }
  ]));
  createWindow();
  void service.connect().catch(() => {});
}).catch(error => { dialog.showErrorBox('Aside 启动失败', error.message); app.quit(); });
app.on('activate', () => { if (!window && service) createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (closing || !service) return;
  event.preventDefault(); closing = true;
  service.close().finally(() => {
    try { session.defaultSession.flushStorageData(); }
    finally { app.quit(); }
  });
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
