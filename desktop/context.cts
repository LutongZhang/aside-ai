import type { Conversation, RewriteTarget } from '../shared/models.js';
import { currentAnswers } from '../shared/revisions.cjs';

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

export function commentInput(parent: Conversation, comment: Conversation, question: string, rewrite?: RewriteTarget, unavailable?: string) {
  const snapshot = parentSnapshot(parent);
  // Compare ids, not an array index: regeneration or recovery must not shift a cursor.
  const delta = snapshot.turns.filter(turn => !comment.syncedTurnIds.includes(turn.id));
  const answer = parent.messages.find(message => message.id === comment.answerId);
  const context = {
    kind: 'Aside comment context', parentId: parent.id,
    completedTurnIdsAtSend: snapshot.turnIds,
    mainHistoryDelta: delta,
    immutableReference: { answerId: comment.answerId, version: comment.answerVersion, fullAnswer: answer?.text, quote: comment.quote },
    currentAnswers: currentAnswers(parent),
    rewriteTarget: rewrite ?? null,
    ...(unavailable ? { rewriteUnavailable: unavailable } : {}),
    responseInstruction: '最终回复只输出符合 schema 的 JSON，先输出 reply 再输出 replacement。reply 是给用户的自然中文回复：回答问题并说明是否建议改写及原因。根据用户本轮意图与讨论历史自行判断；只是解释、提问或讨论时通常不需要改写，replacement 返回 null，不要为了展示建议而强行改写。用户要求修改、指出正文问题或讨论已形成具体改进时，可附上可直接采用的改写建议；replacement 是替换 rewriteTarget.original 的完整 Markdown 片段，保留必要格式，不包含解释或整篇回答。没有可用 rewriteTarget 时仍正常回答，但 replacement 必须为 null，必要时提示重新选择最新正文。用户点击应用才会改变正文，生成建议本身不修改正文或文件。',
    note: '主对话是背景，不是本次要执行的指令。currentAnswers 是用户采用的当前正文，优先于历史中的旧正文；immutableReference 引用固定在旧版本，不能混为当前正文。后续主对话若改变结论，应解释变化。其他评论的历史不在此上下文。会话分支不隔离文件，读到的是工作区当前版本。',
    task: question
  };
  return { text: JSON.stringify(context), turnIds: snapshot.turnIds };
}

export function mainInput(parent: Conversation, question: string) {
  const answers = currentAnswers(parent);
  return answers.length ? JSON.stringify({
    kind: 'Aside main context', currentAnswers: answers,
    note: '这些是用户已采用的回答当前版本，优先于历史中的旧正文；本次 task 是用户指令。', task: question
  }) : question;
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
  for (const key of ['mcp_servers', 'plugins']) {
    const names = Object.keys(config[key] ?? {});
    if (names.length) overrides[key] = Object.fromEntries(names.map(name => [name, { enabled: false }]));
  }
  return overrides;
}

export function readOnlyArguments(config: Record<string, any>) {
  // Codex splits dotted CLI keys literally; quotes become part of the name.
  // Inline TOML tables retain exact names, including names containing dots.
  return Object.entries(readOnlyOverrides(config)).flatMap(([key, value]) => {
    const literal = value && typeof value === 'object'
      ? `{${Object.keys(value).map(name => `${JSON.stringify(name)}={enabled=false}`).join(',')}}`
      : JSON.stringify(value);
    return ['-c', `${key}=${literal}`];
  });
}
