import type { Conversation, Message, RewriteTarget, SourceRange } from './models.js';

export function answerRoot(messages: Message[], answer: Message): Message {
  const seen = new Set<string>();
  while (answer.replaces && !seen.has(answer.id)) {
    seen.add(answer.id);
    const previous = messages.find(item => item.id === answer.replaces);
    if (!previous) break;
    answer = previous;
  }
  return answer;
}

export function answerVersions(messages: Message[], answer: Message): Message[] {
  const root = answerRoot(messages, answer).id;
  return messages.filter(item => item.role === 'assistant' && answerRoot(messages, item).id === root);
}

export function latestAnswer(messages: Message[], answer: Message): Message {
  return answerVersions(messages, answer).filter(item => item.status === 'completed').at(-1) ?? answer;
}

// Move an exact source interval through the known edits. Never locate by searching for a quote.
export function rebaseTarget(messages: Message[], target: RewriteTarget): RewriteTarget {
  const base = messages.find(item => item.id === target.baseAnswerId);
  if (!base || base.role !== 'assistant' || base.status !== 'completed') throw new Error('找不到改写所依据的原文版本');
  const latest = latestAnswer(messages, base);
  const path: Message[] = [];
  let cursor = latest;
  while (cursor.id !== base.id) {
    if (!cursor.replaces || path.some(item => item.id === cursor.id)) throw new Error('原文版本已变化，请基于最新版本重新改写');
    path.push(cursor);
    const previous = messages.find(item => item.id === cursor.replaces);
    if (!previous) throw new Error('原文版本链不完整');
    cursor = previous;
  }
  let { start, end } = target.range;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start ||
    end > base.text.length || base.text.slice(start, end) !== target.original) throw new Error('改写的原文范围无效');
  for (const version of path.reverse()) {
    const patch = version.revision?.patch;
    if (!patch) throw new Error('回答已重新生成，请基于最新版本重新改写');
    if (patch.end <= start) {
      const delta = patch.replacement.length - (patch.end - patch.start);
      start += delta; end += delta;
    } else if (patch.start < end) {
      throw new Error('这段原文已被修改，请基于最新版本重新改写');
    }
  }
  if (latest.text.slice(start, end) !== target.original) throw new Error('这段原文已变化，请重新改写');
  return { baseAnswerId: latest.id, range: { start, end }, original: target.original };
}

export function commentTarget(parent: Conversation, comment: Conversation): RewriteTarget {
  // Further refinements follow the last adopted edit from this discussion, while its quote stays fixed.
  const applied = [...parent.messages].reverse().find(item => item.revision?.kind === 'rewrite' && item.revision.commentId === comment.id);
  if (applied) {
    const patch = applied.revision!.patch;
    return rebaseTarget(parent.messages, {
      baseAnswerId: applied.id, range: { start: patch.start, end: patch.start + patch.replacement.length },
      original: patch.replacement
    });
  }
  const answer = parent.messages.find(item => item.id === comment.answerId);
  if (!answer || !comment.sourceRange) throw new Error('这段选文暂不能准确映射到原文，请重新选中完整段落后改写');
  return rebaseTarget(parent.messages, {
    baseAnswerId: answer.id, range: comment.sourceRange,
    original: answer.text.slice(comment.sourceRange.start, comment.sourceRange.end)
  });
}

export function currentAnswers(parent: Conversation) {
  return parent.messages.filter(item => item.role === 'assistant' && item.status === 'completed' &&
    latestAnswer(parent.messages, item).id === item.id &&
    answerVersions(parent.messages, item).some(version => version.revision))
    .map(item => ({ answerId: item.id, rootId: answerRoot(parent.messages, item).id, version: item.version, text: item.text }));
}

// Display anchors can move both ways between versions, but cannot cross an edit to their text.
export function mapSourceRange(messages: Message[], fromId: string, toId: string, range: SourceRange): SourceRange | undefined {
  const from = messages.find(item => item.id === fromId), to = messages.find(item => item.id === toId);
  if (!from || !to || !Number.isInteger(range.start) || !Number.isInteger(range.end) ||
    range.start < 0 || range.end <= range.start || range.end > from.text.length) return;
  const path = (base: Message, tip: Message): Message[] | undefined => {
    const result: Message[] = [], seen = new Set<string>();
    while (tip.id !== base.id) {
      if (!tip.replaces || seen.has(tip.id)) return;
      seen.add(tip.id); result.push(tip);
      const previous = messages.find(item => item.id === tip.replaces);
      if (!previous) return;
      tip = previous;
    }
    return result;
  };
  const forward = path(from, to);
  const edits = forward?.reverse() ?? path(to, from);
  if (!edits) return;
  let { start, end } = range;
  for (const version of edits) {
    const patch = version.revision?.patch;
    if (!patch) return;
    const removed = forward ? patch.end - patch.start : patch.replacement.length;
    const inserted = forward ? patch.replacement.length : patch.end - patch.start;
    if (patch.start + removed <= start) { start += inserted - removed; end += inserted - removed; }
    else if (patch.start < end) return;
  }
  if (to.text.slice(start, end) !== from.text.slice(range.start, range.end)) return;
  return { start, end };
}

export function mapSourceOffset(messages: Message[], fromId: string, toId: string, offset: number): number | undefined {
  const from = messages.find(item => item.id === fromId), to = messages.find(item => item.id === toId);
  if (!from || !to) return;
  const versions = answerVersions(messages, from);
  const start = versions.indexOf(from), end = versions.indexOf(to);
  if (end < 0) return;
  const path = start < end ? versions.slice(start + 1, end + 1) : versions.slice(end + 1, start + 1).reverse();
  for (const version of path) {
    const patch = version.revision?.patch;
    if (!patch) return;
    const removed = start < end ? patch.end - patch.start : patch.replacement.length;
    const inserted = start < end ? patch.replacement.length : patch.end - patch.start;
    if (offset >= patch.start + removed) offset += inserted - removed;
    else if (offset > patch.start) offset = patch.start + Math.min(offset - patch.start, inserted);
  }
  return offset;
}
