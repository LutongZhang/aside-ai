import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, DesktopEvent, Snapshot } from '../shared/models.js';
const invoke = (method: string, input?: unknown) => ipcRenderer.invoke(`aside:${method}`, input);
const listeners = new Set<(event: DesktopEvent) => void>();
let latestSnapshot: Snapshot | undefined;
// The main process can finish loading before React subscribes.
ipcRenderer.on('aside:event', (_event, value: DesktopEvent) => {
  if (value.type === 'snapshot') latestSnapshot = value.snapshot;
  for (const listener of listeners) listener(value);
});
const uiState = (content?: string): string | null => {
  const result = ipcRenderer.sendSync('aside:uiState', content);
  if (result.error) throw new Error(result.error);
  return result.value;
};
const api: DesktopAPI = {
  loadUI: () => uiState(),
  saveUI: content => { uiState(content); },
  snapshot: () => invoke('snapshot'),
  snapshotAck: id => ipcRenderer.send('aside:snapshotAck', id),
  toolOutputs: ids => invoke('toolOutputs', ids),
  connect: path => invoke('connect', path),
  configureProvider: input => invoke('configureProvider', input),
  testProvider: () => invoke('testProvider'),
  chooseWorkspace: () => invoke('chooseWorkspace'),
  createConversation: id => invoke('createConversation', id),
  createComment: input => invoke('createComment', input),
  chooseDocument: () => invoke('chooseDocument'),
  openDocument: (workspaceId, path) => invoke('openDocument', { workspaceId, path }),
  document: (id, revision) => invoke('document', { id, revision }),
  systemEnable: enabled => invoke('systemEnable', enabled),
  systemShortcuts: input => invoke('systemShortcuts', input),
  systemRecordShortcut: enabled => invoke('systemRecordShortcut', enabled),
  systemPermission: () => invoke('systemPermission'),
  systemRefresh: () => invoke('systemRefresh'),
  systemCapture: () => invoke('systemCapture'),
  systemScreenshot: input => invoke('systemScreenshot', input),
  screenshotSnapshot: () => invoke('screenshotSnapshot'),
  screenshotCommit: input => invoke('screenshotCommit', input),
  screenshotCancel: () => invoke('screenshotCancel'),
  systemFocus: input => invoke('systemFocus', input),
  systemImage: input => invoke('systemImage', input),
  systemCreate: () => invoke('systemCreate'),
  systemDiscuss: input => invoke('systemDiscuss', input),
  systemChoiceHide: () => invoke('systemChoiceHide'),
  systemShow: id => invoke('systemShow', id),
  systemHide: () => invoke('systemHide'),
  systemDraft: input => invoke('systemDraft', input),
  systemView: input => invoke('systemView', input),
  systemDirectory: () => invoke('systemDirectory'),
  systemDirectoryHide: () => invoke('systemDirectoryHide'),
  showMain: () => invoke('showMain'),
  applySystemProposal: input => invoke('applySystemProposal', input),
  refreshSystemFile: input => invoke('refreshSystemFile', input),
  createDocumentComment: input => invoke('createDocumentComment', input),
  applyDocumentProposal: input => invoke('applyDocumentProposal', input),
  restoreDocument: input => invoke('restoreDocument', input),
  deleteComment: id => invoke('deleteComment', id),
  deleteConversation: id => invoke('deleteConversation', id),
  send: input => invoke('send', input),
  access: input => invoke('access', input),
  applyRewrite: input => invoke('applyRewrite', input),
  restoreAnswer: input => invoke('restoreAnswer', input),
  interrupt: id => invoke('interrupt', id),
  resolve: (id, resolved) => invoke('resolve', { id, resolved }),
  reply: input => invoke('reply', input),
  preferences: input => invoke('preferences', input),
  login: () => invoke('login'),
  pickImages: () => invoke('pickImages'),
  files: (workspaceId, directory) => invoke('files', { workspaceId, directory }),
  readFile: (workspaceId, path) => invoke('readFile', { workspaceId, path }),
  saveFile: (workspaceId, path) => invoke('saveFile', { workspaceId, path }),
  terminal: input => invoke('terminal', input),
  stopTerminal: () => invoke('stopTerminal'),
  exportConversation: id => invoke('exportConversation', id),
  openExternal: url => invoke('openExternal', url),
  subscribe: listener => {
    listeners.add(listener);
    if (latestSnapshot) listener({ type: 'snapshot', snapshot: latestSnapshot });
    ipcRenderer.send('aside:state-request');
    return () => { listeners.delete(listener); };
  }
};
contextBridge.exposeInMainWorld('aside', api);
