export type SystemFileContext = {
  path: string; format: 'docx' | 'xlsx' | 'pptx';
  app: string; bundleId: string; capturedAt: number;
  selection: {
    kind: 'word' | 'excel' | 'powerpoint'; label: string;
    sheet?: string; ranges?: string[]; usedRange?: string;
    story?: string; start?: number; end?: number;
    slideIds?: number[]; shapeNames?: string[]; text?: string;
    offset?: number; length?: number; type?: string;
  };
};
export type SystemFileRefresh = {
  status: 'refreshed' | 'pending' | 'error';
  method?: 'reopened' | 'closed';
  reason?: 'read' | 'conflict' | 'refresh';
  error?: string;
};
export type SystemFileEdit = Omit<SystemFileRefresh, 'status'> & {
  path: string; changed: boolean; status: 'unchanged' | SystemFileRefresh['status'];
};
export type ExcelInspection = {
  path: string; saved: boolean;
  sheets: { name: string; range: string; values: unknown; formulas: unknown; charts: {
    name: string; type: string; title: string; left: number; top: number; width: number; height: number;
    series: { name: unknown; formula: unknown; x: unknown; y: unknown }[];
    axes: { type: string; group: string; exists: boolean; title: string }[];
  }[] }[];
};
export type ScreenshotFocus = { x: number; y: number; width: number; height: number };
export type ScreenshotWindow = {
  app: string; bundleId: string; document: string; url?: string; text?: string;
  truncated?: boolean; filePath?: string;
};
export type ScreenshotSnapshot = {
  id: string; sourceId: string; image: string; size: { width: number; height: number };
  scope: 'window' | 'region'; initialRegion?: ScreenshotFocus;
  discussion?: { id: string; title: string; active?: boolean };
};
export type ScreenshotCommit = {
  id: string; sourceId: string; region: ScreenshotFocus; focus: ScreenshotFocus[]; question: string;
  discussionId?: string;
};
export type SystemSelection = {
  id: string; app: string; bundleId: string; document: string; text: string;
  adapter: 'accessibility' | 'browser' | 'word' | 'excel' | 'powerpoint' | 'screenshot';
  label: string; capturedAt: number; writable: boolean;
  url?: string;
  page?: { text: string; capturedAt: number; truncated?: boolean };
  bounds?: { x: number; y: number; width: number; height: number };
  file?: SystemFileContext;
  window?: { id: number; pid: number; startedAt: number };
  visual?: {
    capturedAt: number; images: string[];
    bounds?: { x: number; y: number; width: number; height: number };
    size?: { width: number; height: number };
    text?: string; truncated?: boolean; filePath?: string;
    scope?: 'window' | 'region';
    focus?: ScreenshotFocus[];
    annotatedImage?: string;
    sourceWindow?: ScreenshotWindow;
  };
};
export type SystemStatus = {
  supported: boolean; enabled: boolean; trusted: boolean; error?: string;
  selection?: SystemSelection;
  following?: boolean; selectionState?: 'selected' | 'empty' | 'unknown'; selectionError?: string;
};
export type SystemProposal = {
  id: string; target: SystemSelection; replacement: string;
  status: 'ready' | 'applying' | 'applied' | 'conflict' | 'uncertain';
  error?: string; appliedAt?: number;
};
export interface SystemBridge {
  status: SystemStatus;
  capture(): Promise<SystemSelection>;
  pin(id: string): Promise<SystemSelection>;
  readWindow(target?: SystemSelection): Promise<SystemSelection>;
  captureWindow(root: string): Promise<SystemSelection>;
  visualContext(target: SystemSelection): Promise<SystemSelection>;
  apply(target: SystemSelection, replacement: string): Promise<void>;
  fileContext(target?: SystemFileContext, save?: boolean): Promise<SystemFileContext | undefined>;
  refreshFile(target: SystemFileContext): Promise<SystemFileRefresh>;
  inspectWorkbook(target: SystemFileContext): Promise<ExcelInspection>;
}
