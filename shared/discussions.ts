import type { DeletedComment, DeletedConversation, UIState } from './models.js';

export function forgetDiscussion(state: UIState, deleted: DeletedComment): UIState {
  const drafts = { ...state.drafts }, positions = { ...state.positions }, rewriteDrafts = { ...state.rewriteDrafts };
  delete drafts[deleted.id]; delete positions[deleted.id];
  for (const id of deleted.proposalIds) delete rewriteDrafts[id];
  return { ...state, comment: state.comment === deleted.id ? undefined : state.comment, drafts, positions, rewriteDrafts };
}

export function forgetConversation(state: UIState, deleted: DeletedConversation): UIState {
  const drafts = { ...state.drafts }, positions = { ...state.positions }, rewriteDrafts = { ...state.rewriteDrafts };
  const showVersions = { ...state.showVersions }, viewedVersions = { ...state.viewedVersions };
  for (const id of deleted.conversationIds) { delete drafts[id]; delete positions[id]; }
  for (const id of deleted.proposalIds) delete rewriteDrafts[id];
  const messages = new Set(deleted.messageIds);
  for (const id of deleted.messageIds) { delete showVersions[id]; delete viewedVersions[id]; }
  for (const [id, version] of Object.entries(viewedVersions)) if (messages.has(version)) delete viewedVersions[id];
  return {
    ...state, selected: deleted.conversationIds.includes(state.selected ?? '') ? undefined : state.selected,
    comment: deleted.conversationIds.includes(state.comment ?? '') ? undefined : state.comment,
    drafts, positions, rewriteDrafts, showVersions, viewedVersions
  };
}
