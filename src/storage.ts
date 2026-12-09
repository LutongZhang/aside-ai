import type { UIState } from '../shared/models';
export type { UIState } from '../shared/models';
export function loadUI(): UIState {
  try {
    const stored = JSON.parse(window.aside?.loadUI() ?? localStorage.getItem('aside-ui-v2') ?? '{}');
    return { drafts: {}, positions: {}, panel: 'discussion', panelOpen: true, dark: false, showVersions: {}, viewedVersions: {}, rewriteDrafts: {}, ...stored };
  } catch { return { drafts: {}, positions: {}, panel: 'discussion', panelOpen: true, dark: false, showVersions: {}, viewedVersions: {}, rewriteDrafts: {} }; }
}
export function saveUI(state: UIState) {
  const content = JSON.stringify(state);
  window.aside?.saveUI(content);
  try { localStorage.setItem('aside-ui-v2', content); } catch { /* Desktop UI state has its own durable store. */ }
}
