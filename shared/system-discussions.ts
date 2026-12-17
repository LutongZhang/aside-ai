import type { Conversation, State } from './models.js';

export const isSystemDiscussion = (item: Conversation) => !!(item.systemTarget || item.systemAssistant);
export const discussionTitle = (item: Conversation) => item.systemTarget?.adapter === 'browser' ? item.title : item.messages.find(message => message.role === 'user')?.text.trim().slice(0, 48) || item.title;
export const discussionPath = (item: Conversation) => item.systemFile?.path ?? item.systemTarget?.file?.path;
export const discussionLocation = (item: Conversation) => item.systemFile?.selection.label ?? item.systemTarget?.label ?? '独立讨论';
export const discussionTime = (item: Conversation) => Math.max(item.createdAt, ...item.messages.map(message => message.createdAt));
export const discussionStatus = (item: Conversation) => item.activeTurn ? '进行中' : item.error || item.messages.at(-1)?.status === 'failed' || item.messages.at(-1)?.status === 'interrupted' ? '未完成' : item.messages.length ? '已完成' : '待提问';
export const fileName = (path?: string) => path?.split(/[\\/]/).at(-1) || '通用讨论';

export function discussionDirectory(state: State, query = '', path?: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return state.conversations.filter(isSystemDiscussion).filter(item => {
    if (path && discussionPath(item) !== path) return false;
    const text = [discussionTitle(item), discussionPath(item), item.systemTarget?.document, item.systemTarget?.url, discussionLocation(item)].join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
  }).sort((a, b) => discussionTime(b) - discussionTime(a));
}

export function currentSystemDiscussion(state: State) {
  const items = discussionDirectory(state);
  return items.find(item => item.id === state.systemView?.selectedId) ?? items[0];
}
