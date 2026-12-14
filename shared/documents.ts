export type DocumentKind = 'docx' | 'xlsx' | 'pptx' | 'csv' | 'html';
export type DocumentSelection =
  | { kind: 'range'; sheetId: string; range: string }
  | { kind: 'block'; blockId: string }
  | { kind: 'chart'; chartId: string };
export type DocumentRecord = {
  id: string; workspaceId: string; path: string; name: string; kind: DocumentKind;
  revision: number; versions: { revision: number; createdAt: number; label: string }[];
};
export type DocumentCell = { address: string; value: string | number | boolean | null; formula?: string; display: string };
export type DocumentSheet = { id: string; name: string; range: string; cells: DocumentCell[]; merges: string[] };
export type DocumentBlock = { id: string; start: number; end: number; tag: string; title: string };
export type DocumentChart = { id: string; title: string; type: string; references: string[]; values: number[]; labels: string[] };
export type DocumentView = {
  document: DocumentRecord; revision: number; sheets: DocumentSheet[]; blocks: DocumentBlock[];
  charts: DocumentChart[]; html?: string; warnings: string[];
};
export type DocumentTarget = {
  documentId: string; revision: number; selection: DocumentSelection;
  original: string; dependencies: Record<string, string>; label: string;
};
export type DocumentProposal = DocumentTarget & {
  id: string; replacement: string; status: 'ready' | 'applied' | 'conflict';
  appliedRevision?: number; error?: string;
};
