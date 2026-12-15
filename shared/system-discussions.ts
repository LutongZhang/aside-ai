import type { Conversation, State } from './models.js';
import type { SystemSelection } from './system.js';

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

// Office comments remain anchored to their file selection; other entries use the selected discussion.
export function selectionDiscussion(state: State, target?: SystemSelection) {
  return target?.file
    ? discussionDirectory(state).find(item => sameSystemSelection(item, target))
    : currentSystemDiscussion(state);
}

export function sameSystemSelection(item: Conversation, target: SystemSelection) {
  if (!isSystemDiscussion(item)) return false;
  const file = item.systemFile ?? item.systemTarget?.file;
  if (file || target.file) {
    if (!file || !target.file || file.path !== target.file.path || file.bundleId !== target.file.bundleId) return false;
    const key = (selection: typeof file.selection) => {
      switch (selection.kind) {
        case 'excel': return [selection.kind, selection.sheet, [...(selection.ranges ?? [])].sort()];
        case 'word': return [selection.kind, selection.story, selection.start, selection.end];
        case 'powerpoint': return [selection.kind, [...(selection.slideIds ?? [])].sort(), [...(selection.shapeNames ?? [])].sort(), selection.offset, selection.length];
      }
    };
    return JSON.stringify(key(file.selection)) === JSON.stringify(key(target.file.selection));
  }
  const old = item.systemTarget;
  if (old?.adapter === 'screenshot' || target.adapter === 'screenshot') return old?.adapter === target.adapter && old?.id === target.id;
  if (old?.window || target.window) {
    if (!old?.window || !target.window || JSON.stringify(old.window) !== JSON.stringify(target.window)) return false;
  }
  return !!old && old.bundleId === target.bundleId && old.document === target.document && old.url === target.url && old.label === target.label && old.text === target.text;
}
