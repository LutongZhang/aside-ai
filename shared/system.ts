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
export type SystemFileEdit = {
  path: string; changed: boolean; status: 'unchanged' | 'refreshed' | 'pending' | 'error';
  error?: string;
};
export type SystemSelection = {
  id: string; app: string; bundleId: string; document: string; text: string;
  adapter: 'accessibility' | 'word' | 'excel' | 'powerpoint';
  label: string; capturedAt: number; writable: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  file?: SystemFileContext;
};
export type SystemStatus = {
  supported: boolean; enabled: boolean; trusted: boolean; error?: string;
  selection?: SystemSelection;
};
export type SystemProposal = {
  id: string; target: SystemSelection; replacement: string;
  status: 'ready' | 'applying' | 'applied' | 'conflict' | 'uncertain';
  error?: string; appliedAt?: number;
};
export interface SystemBridge {
  status: SystemStatus;
  capture(): Promise<SystemSelection>;
  apply(target: SystemSelection, replacement: string): Promise<void>;
  fileContext(target?: SystemFileContext, save?: boolean): Promise<SystemFileContext | undefined>;
  refreshFile(target: SystemFileContext, retry?: boolean): Promise<{ status: 'refreshed' | 'pending'; error?: string }>;
}
