import type { DocumentRecord, DocumentSelection, DocumentView, DocumentProposal } from './documents.js';
import type { SystemSelection, SystemStatus, SystemProposal, SystemFileContext, SystemFileEdit, ScreenshotFocus, ScreenshotSnapshot, ScreenshotCommit } from './system.js';
import type { Shortcuts, ShortcutStatus } from './shortcuts.js';
import type { ModelProvider, ProviderInput } from './providers.js';
import type { AccessMode, AccessEffective } from './access.js';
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
  systemTarget?: SystemSelection; systemFile?: SystemFileContext;
  screenshot?: { capturedAt: number; focus: ScreenshotFocus[] };
  delivery?: 'async';
  questions?: { title: string; options: string[] | null }[];
  answeredBy?: string;
};
export type PlanStep = { step: string; status: 'pending' | 'in_progress' | 'completed' };
export type Tool = {
  id: string; turnId: string; type: string; title: string; status: string;
  detail: string; output: string; outputRevision?: number; outputLength?: number;
  plan?: PlanStep[];
};
export type Conversation = {
  id: string; workspaceId: string; title: string; kind: 'main' | 'comment';
  parentId?: string; quote?: string; answerId?: string; answerVersion?: number;
  anchors: Anchor[]; resolved: boolean; threadId?: string; syncedTurnIds: string[];
  messages: Message[]; tools: Tool[]; diff: string; createdAt: number;
  activeTurn?: string; error?: string; tokenUsage?: { used: number; limit: number | null };
  sourceRange?: SourceRange;
  documentId?: string; documentSelection?: DocumentSelection; documentReference?: { revision: number; original: string };
  systemTarget?: SystemSelection; systemAssistant?: boolean;
  systemFile?: SystemFileContext;
  accessMode?: AccessMode; accessApplied?: AccessMode; accessEffective?: AccessEffective;
};
export type Workspace = { id: string; path: string; name: string; kind?: 'chat' };
export type State = {
  version: 2; workspaces: Workspace[]; conversations: Conversation[];
  documents?: DocumentRecord[];
  systemDrafts?: Record<string, string>;
  systemView?: { selectedId?: string; positions: Record<string, number> };
  preferences: { model: string; effort: string; codexPath: string; shortcuts?: Shortcuts; provider?: ModelProvider };
};
export type Question = {
  id: string; header: string; question: string; isSecret?: boolean;
  options?: { label: string; description: string }[] | null;
};
export type PendingRequest = {
  id: string; conversationId: string; method: string; title: string; detail: string;
  questions?: Question[]; schema?: unknown; url?: string;
  cwd?: string; permissions?: unknown; network?: { host: string; protocol: string }; grantRoot?: string;
  availableDecisions?: ApprovalDecision[];
  mcpApprovalScopes?: McpApprovalScope[];
};
export type McpApprovalScope = 'session' | 'always';
export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel'
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } }
  | { applyNetworkPolicyAmendment: { network_policy_amendment: { host: string; action: 'allow' | 'deny' } } };
export type Runtime = {
  status: 'disconnected' | 'connecting' | 'ready' | 'error';
  version: string; account: string; error?: string;
  credentialConfigured?: boolean;
  modelTest?: { status: 'testing' | 'passed' | 'failed'; error?: string };
  models: { id: string; name: string; efforts: string[]; defaultEffort: string; images: boolean }[];
};
export type Snapshot = { state: State; runtime: Runtime; pending: PendingRequest[]; terminal?: { workspaceId: string; output: string; running: boolean }; system?: SystemStatus; shortcuts?: ShortcutStatus; deliveryId?: number };
export type SendInput = { id: string; text: string; images?: string[]; regenerate?: string; answerMessageId?: string; followSelection?: boolean };
export type CommentInput = { parentId: string; answerId: string; quote: string; anchors: Anchor[] };
export type DeletedComment = { id: string; proposalIds: string[] };
export type DeletedConversation = DeletedComment & { conversationIds: string[]; messageIds: string[] };
export type UIState = {
  selected?: string; comment?: string; drafts: Record<string, string>;
  positions: Record<string, number>; panel: 'discussion' | 'files' | 'diff';
  panelOpen: boolean; dark: boolean; showVersions: Record<string, boolean>;
  viewedVersions: Record<string, string>; rewriteDrafts: Record<string, string>;
};
export type RequestReply = { id: string; accept: boolean; answers?: Record<string, string>; content?: unknown; decision?: ApprovalDecision; persist?: McpApprovalScope };
export type DesktopAPI = {
  loadUI(): string | null;
  saveUI(content: string): void;
  snapshot(): Promise<Snapshot>;
  snapshotAck(deliveryId: number): void;
  toolOutputs(ids: string[]): Promise<Record<string, string>>;
  connect(codexPath?: string): Promise<void>;
  configureProvider(input: ProviderInput): Promise<void>;
  testProvider(): Promise<void>;
  chooseWorkspace(): Promise<Workspace | null>;
  createConversation(workspaceId?: string): Promise<Conversation>;
  createComment(input: CommentInput): Promise<Conversation>;
  chooseDocument(): Promise<Conversation | null>;
  openDocument(workspaceId: string, path: string): Promise<Conversation | null>;
  document(id: string, revision?: number): Promise<DocumentView>;
  systemEnable(enabled: boolean): Promise<SystemStatus>;
  systemShortcuts(input: Shortcuts): Promise<void>;
  systemRecordShortcut(enabled: boolean): Promise<void>;
  systemPermission(): Promise<SystemStatus>;
  systemRefresh(): Promise<SystemStatus>;
  systemCapture(): Promise<void>;
  systemScreenshot(input?: { discussionId?: string }): Promise<Conversation | null>;
  screenshotSnapshot(): Promise<ScreenshotSnapshot>;
  screenshotCommit(input: ScreenshotCommit): Promise<void>;
  screenshotCancel(): Promise<void>;
  systemFocus(input: { id: string; focus: ScreenshotFocus[] }): Promise<void>;
  systemImage(input: { id: string; messageId?: string }): Promise<string>;
  systemCreate(): Promise<Conversation>;
  systemDiscuss(input: { selectionId: string; discussionId?: string }): Promise<Conversation>;
  systemChoiceHide(): Promise<void>;
  systemShow(id?: string): Promise<void>;
  systemHide(): Promise<void>;
  systemDraft(input: { id: string; text: string }): Promise<void>;
  systemView(input: { selectedId?: string; id?: string; position?: number }): Promise<void>;
  systemDirectory(): Promise<void>;
  systemDirectoryHide(): Promise<void>;
  showMain(): Promise<void>;
  applySystemProposal(input: { conversationId: string; proposalId: string }): Promise<void>;
  refreshSystemFile(input: { conversationId: string; messageId: string; action: 'retry' }): Promise<SystemFileEdit>;
  createDocumentComment(input: { parentId: string; selection: DocumentSelection; revision: number }): Promise<Conversation>;
  applyDocumentProposal(input: { commentId: string; proposalId: string }): Promise<DocumentView>;
  restoreDocument(input: { id: string; revision: number }): Promise<DocumentView>;
  deleteComment(id: string): Promise<DeletedComment>;
  deleteConversation(id: string): Promise<DeletedConversation>;
  send(input: SendInput): Promise<void>;
  access(input: { id: string; mode: AccessMode | null }): Promise<void>;
  applyRewrite(input: { commentId: string; proposalId: string; replacement: string }): Promise<Message>;
  restoreAnswer(input: { conversationId: string; answerId: string }): Promise<Message>;
  interrupt(id: string): Promise<void>;
  resolve(id: string, resolved: boolean): Promise<void>;
  reply(input: RequestReply): Promise<void>;
  preferences(input: Partial<Pick<State['preferences'], 'model' | 'effort' | 'codexPath'>>): Promise<void>;
  login(): Promise<void>;
  pickImages(): Promise<string[]>;
  files(workspaceId: string, directory: string): Promise<{ name: string; path: string; directory: boolean }[]>;
  readFile(workspaceId: string, path: string): Promise<string>;
  saveFile(workspaceId: string, path: string): Promise<string | null>;
  terminal(input: { workspaceId: string; command: string }): Promise<void>;
  stopTerminal(): Promise<void>;
  exportConversation(id: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  subscribe(listener: (event: DesktopEvent) => void): () => void;
};
export type DesktopEvent =
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'system-status'; system: SystemStatus }
  | { type: 'system-discussion'; id: string }
  | { type: 'system-directory'; path?: string }
  | { type: 'shortcut-recorded'; accelerator: string }
  | { type: 'shortcut-settings' }
  | { type: 'terminal'; text: string; running: boolean }
  | { type: 'notice'; text: string };
