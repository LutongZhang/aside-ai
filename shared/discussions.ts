import type { DeletedComment, UIState } from './models.js';

export function forgetDiscussion(state: UIState, deleted: DeletedComment): UIState {
  const drafts = { ...state.drafts }, positions = { ...state.positions }, rewriteDrafts = { ...state.rewriteDrafts };
  delete drafts[deleted.id]; delete positions[deleted.id];
  for (const id of deleted.proposalIds) delete rewriteDrafts[id];
  return { ...state, comment: state.comment === deleted.id ? undefined : state.comment, drafts, positions, rewriteDrafts };
}
