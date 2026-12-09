export type Mode = 'read' | 'write';
export type Anchor = { blockId: string; start: number; end: number };
export type TextLink = { start: number; end: number; href: string };
export type Block = { id: string; kind: 'paragraph' | 'heading' | 'code' | 'callout' | 'table'; text: string; links?: TextLink[] };
export type Message = {
  id: string; role: 'user' | 'assistant'; text: string; turnId: string;
  status: 'streaming' | 'completed' | 'interrupted' | 'failed'; createdAt: number;
  version: number; replaces?: string; images?: string[];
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
};
export type Workspace = { id: string; path: string; name: string; kind?: 'chat' };
export type State = {
  version: 2; workspaces: Workspace[]; conversations: Conversation[];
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
export type Snapshot = { state: State; runtime: Runtime; pending: PendingRequest[] };
export type SendInput = { id: string; text: string; mode: Mode; images?: string[]; regenerate?: string };
export type CommentInput = { parentId: string; answerId: string; quote: string; anchors: Anchor[] };
export type RequestReply = { id: string; accept: boolean; answers?: Record<string, string>; content?: unknown };
export type DesktopAPI = {
  loadUI(): string | null;
  saveUI(content: string): void;
  snapshot(): Promise<Snapshot>;
  connect(codexPath?: string): Promise<void>;
  chooseWorkspace(): Promise<Workspace | null>;
  createConversation(workspaceId?: string): Promise<Conversation>;
  createComment(input: CommentInput): Promise<Conversation>;
  send(input: SendInput): Promise<void>;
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
  | { type: 'terminal'; text: string; running: boolean }
  | { type: 'notice'; text: string };
