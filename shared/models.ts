import type { DocumentRecord, DocumentSelection, DocumentView, DocumentProposal } from './documents.js';
import type { SystemSelection, SystemStatus, SystemProposal, SystemFileContext, SystemFileEdit } from './system.js';
export type Mode = 'read' | 'write';
export type Anchor = { blockId: string; start: number; end: number };
export type TextLink = { start: number; end: number; href: string };
export type SourceRange = { start: number; end: number };
export type RewriteTarget = { baseAnswerId: string; range: SourceRange; original: string };
export type RewriteProposal = RewriteTarget & {
  id: string; replacement: string; status: 'ready' | 'applied' | 'conflict';
  appliedAnswerId?: string; error?: string;
};
export type Revision = {
  kind: 'rewrite' | 'restore'; patch: SourceRange & { replacement: string };
  commentId?: string; proposalId?: string; restoredFrom?: string;
};
export type Block = { id: string; kind: 'paragraph' | 'heading' | 'code' | 'callout' | 'table'; text: string; links?: TextLink[] };
export type Message = {
  id: string; role: 'user' | 'assistant'; text: string; turnId: string;
  status: 'streaming' | 'completed' | 'interrupted' | 'failed'; createdAt: number;
  version: number; replaces?: string; images?: string[];
  revision?: Revision; rewriteRequest?: boolean; rewrite?: RewriteProposal; documentProposal?: DocumentProposal; systemProposal?: SystemProposal;
  fileEdit?: SystemFileEdit;
};
export type Tool = {
  id: string; turnId: string; type: string; title: string; status: string;
  detail: string; output: string;
};
export type Conversation = {
  id: string; workspaceId: string; title: string; kind: 'main' | 'comment';
  parentId?: string; quote?: string; answerId?: string; answerVersion?: number;
  anchors: Anchor[]; resolved: boolean; threadId?: string; syncedTurnIds: string[];
  messages: Message[]; tools: Tool[]; diff: string; mode: Mode; createdAt: number;
  activeTurn?: string; error?: string; tokenUsage?: { used: number; limit: number | null };
  sourceRange?: SourceRange;
  documentId?: string; documentSelection?: DocumentSelection; documentReference?: { revision: number; original: string };
  systemTarget?: SystemSelection; systemAssistant?: boolean;
  systemFile?: SystemFileContext; fileRefreshPending?: string;
};
export type Workspace = { id: string; path: string; name: string; kind?: 'chat' };
export type State = {
  version: 2; workspaces: Workspace[]; conversations: Conversation[];
  documents?: DocumentRecord[];
  systemDrafts?: Record<string, string>;
  systemView?: { selectedId?: string; positions: Record<string, number> };
  preferences: { model: string; effort: string; codexPath: string };
};
export type Question = {
  id: string; header: string; question: string; isSecret?: boolean;
  options?: { label: string; description: string }[] | null;
};
export type PendingRequest = {
  id: string; conversationId: string; method: string; title: string; detail: string;
  questions?: Question[]; schema?: unknown; url?: string;
};
export type Runtime = {
  status: 'disconnected' | 'connecting' | 'ready' | 'error';
  version: string; account: string; error?: string;
  models: { id: string; name: string; efforts: string[]; defaultEffort: string; images: boolean }[];
};
export type Snapshot = { state: State; runtime: Runtime; pending: PendingRequest[]; system?: SystemStatus };
export type SendInput = { id: string; text: string; mode: Mode; images?: string[]; regenerate?: string };
export type CommentInput = { parentId: string; answerId: string; quote: string; anchors: Anchor[] };
export type DeletedComment = { id: string; proposalIds: string[] };
export type DeletedConversation = DeletedComment & { conversationIds: string[]; messageIds: string[] };
export type UIState = {
  selected?: string; comment?: string; drafts: Record<string, string>;
  positions: Record<string, number>; panel: 'discussion' | 'files' | 'diff';
  panelOpen: boolean; dark: boolean; showVersions: Record<string, boolean>;
  viewedVersions: Record<string, string>; rewriteDrafts: Record<string, string>;
};
export type RequestReply = { id: string; accept: boolean; answers?: Record<string, string>; content?: unknown };
export type DesktopAPI = {
  loadUI(): string | null;
  saveUI(content: string): void;
  snapshot(): Promise<Snapshot>;
  connect(codexPath?: string): Promise<void>;
  chooseWorkspace(): Promise<Workspace | null>;
  createConversation(workspaceId?: string): Promise<Conversation>;
  createComment(input: CommentInput): Promise<Conversation>;
  chooseDocument(): Promise<Conversation | null>;
  openDocument(workspaceId: string, path: string): Promise<Conversation | null>;
  document(id: string, revision?: number): Promise<DocumentView>;
  systemEnable(enabled: boolean): Promise<SystemStatus>;
  systemPermission(): Promise<SystemStatus>;
  systemRefresh(): Promise<SystemStatus>;
  systemCapture(): Promise<Conversation>;
  systemCaptureRegion(): Promise<Conversation | null>;
  systemImage(id: string): Promise<string>;
  systemCreate(): Promise<Conversation>;
  systemDiscuss(id: string): Promise<Conversation>;
  systemShow(id?: string): Promise<void>;
  systemHide(): Promise<void>;
  systemDraft(input: { id: string; text: string }): Promise<void>;
  systemView(input: { selectedId?: string; id?: string; position?: number }): Promise<void>;
  systemDirectory(): Promise<void>;
  systemDirectoryHide(): Promise<void>;
  systemReturn(id: string): Promise<void>;
  showMain(): Promise<void>;
  applySystemProposal(input: { conversationId: string; proposalId: string; mode: Mode }): Promise<void>;
  createDocumentComment(input: { parentId: string; selection: DocumentSelection; revision: number }): Promise<Conversation>;
  applyDocumentProposal(input: { commentId: string; proposalId: string; mode: Mode }): Promise<DocumentView>;
  restoreDocument(input: { id: string; revision: number; mode: Mode }): Promise<DocumentView>;
  deleteComment(id: string): Promise<DeletedComment>;
  deleteConversation(id: string): Promise<DeletedConversation>;
  send(input: SendInput): Promise<void>;
  applyRewrite(input: { commentId: string; proposalId: string; replacement: string }): Promise<Message>;
  restoreAnswer(input: { conversationId: string; answerId: string }): Promise<Message>;
  interrupt(id: string): Promise<void>;
  resolve(id: string, resolved: boolean): Promise<void>;
  reply(input: RequestReply): Promise<void>;
  preferences(input: Partial<State['preferences']>): Promise<void>;
  login(): Promise<void>;
  pickImages(): Promise<string[]>;
  files(workspaceId: string, directory: string): Promise<{ name: string; path: string; directory: boolean }[]>;
  readFile(workspaceId: string, path: string): Promise<string>;
  saveFile(workspaceId: string, path: string): Promise<string | null>;
  terminal(input: { workspaceId: string; command: string; mode: Mode }): Promise<void>;
  stopTerminal(): Promise<void>;
  exportConversation(id: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  subscribe(listener: (event: DesktopEvent) => void): () => void;
};
export type DesktopEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'system-discussion'; id: string }
  | { type: 'system-directory'; path?: string }
  | { type: 'terminal'; text: string; running: boolean }
  | { type: 'notice'; text: string };
