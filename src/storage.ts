export type UIState = {
  selected?: string; comment?: string; drafts: Record<string, string>;
  positions: Record<string, number>; panel: 'discussion' | 'files' | 'diff';
  panelOpen: boolean; dark: boolean; showVersions: Record<string, boolean>;
};
export function loadUI(): UIState {
  try {
    const stored = JSON.parse(window.aside?.loadUI() ?? localStorage.getItem('aside-ui-v2') ?? '{}');
    return { drafts: {}, positions: {}, panel: 'discussion', panelOpen: true, dark: false, showVersions: {}, ...stored };
  } catch { return { drafts: {}, positions: {}, panel: 'discussion', panelOpen: true, dark: false, showVersions: {} }; }
}
export function saveUI(state: UIState) {
  const content = JSON.stringify(state);
  window.aside?.saveUI(content);
  try { localStorage.setItem('aside-ui-v2', content); } catch { /* Desktop UI state has its own durable store. */ }
}
