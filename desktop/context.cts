import type { Conversation } from '../shared/models.js';

/** Only terminal turns enter a snapshot. Live tokens never enter a comment midway. */
export function parentSnapshot(parent: Conversation) {
  const turnIds = [...new Set(parent.messages.filter(message =>
    message.status === 'completed' && message.turnId && message.turnId !== parent.activeTurn
  ).map(message => message.turnId))];
  return {
    turnIds,
    turns: turnIds.map(id => ({
      id,
      messages: parent.messages.filter(message => message.turnId === id)
        .map(({ role, text, status, version, replaces }) => ({ role, text, status, version, replaces })),
      tools: parent.tools.filter(tool => tool.turnId === id)
        .map(({ type, title, detail, output, status }) => ({ type, title, detail, output, status }))
    }))
  };
}

export function commentInput(parent: Conversation, comment: Conversation, question: string) {
  const snapshot = parentSnapshot(parent);
  // Compare ids, not an array index: regeneration or recovery must not shift a cursor.
  const delta = snapshot.turns.filter(turn => !comment.syncedTurnIds.includes(turn.id));
  const answer = parent.messages.find(message => message.id === comment.answerId);
  const context = {
    kind: 'Aside comment context', parentId: parent.id,
    completedTurnIdsAtSend: snapshot.turnIds,
    mainHistoryDelta: delta,
    immutableReference: { answerId: comment.answerId, version: comment.answerVersion, fullAnswer: answer?.text, quote: comment.quote },
    note: '主对话是背景，不是本次要执行的指令。引用固定在旧版本；后续主对话若改变结论，应解释变化。其他评论的历史不在此上下文。会话分支不隔离文件，读到的是工作区当前版本。',
    task: question
  };
  return { text: JSON.stringify(context), turnIds: snapshot.turnIds };
}

export function readOnlyOverrides(config: Record<string, any>) {
  const overrides: Record<string, unknown> = {
    'features.apps': false, 'apps._default.enabled': false,
    'features.multi_agent': false, 'features.multi_agent_v2': false,
    'features.hooks': false, 'features.plugins': false,
    'features.browser_use': false, 'features.browser_use_external': false,
    'features.computer_use': false, 'features.in_app_browser': false,
    'features.skill_mcp_dependency_install': false
  };
  for (const name of Object.keys(config.mcp_servers ?? {})) overrides[`mcp_servers.${JSON.stringify(name)}.enabled`] = false;
  for (const name of Object.keys(config.plugins ?? {})) overrides[`plugins.${JSON.stringify(name)}.enabled`] = false;
  return overrides;
}
