import { blocks, rangeAnchors, selectionRange } from './markdown.js';
import { mapSourceRange } from './revisions.cjs';
import type { Anchor, Conversation, Message } from './models.js';

// Only rendering anchors change; the original answer, quote and discussion history remain immutable.
export function commentAnchors(parent: Conversation, comment: Conversation, displayed: Message): Anchor[] {
  const original = parent.messages.find(item => item.id === comment.answerId);
  if (!original || displayed.role !== 'assistant') return [];
  if (displayed.id === original.id) return comment.anchors;
  const ancestors = new Set<string>();
  let cursor: Message | undefined = displayed;
  while (cursor && !ancestors.has(cursor.id)) {
    ancestors.add(cursor.id);
    cursor = parent.messages.find(item => item.id === cursor?.replaces);
  }
  const applied = [...parent.messages].reverse().find(item =>
    ancestors.has(item.id) && item.revision?.kind === 'rewrite' && item.revision.commentId === comment.id);
  if (applied) {
    const patch = applied.revision!.patch;
    const range = mapSourceRange(parent.messages, applied.id, displayed.id,
      { start: patch.start, end: patch.start + patch.replacement.length });
    return range ? rangeAnchors(displayed.text, displayed.id, range) : [];
  }
  let source = comment.sourceRange;
  if (!source) {
    try { source = selectionRange(original.text, original.id, comment.anchors); } catch { /* Legacy partial Markdown blocks. */ }
  }
  if (source) {
    const range = mapSourceRange(parent.messages, original.id, displayed.id, source);
    return range ? rangeAnchors(displayed.text, displayed.id, range) : [];
  }
  const before = blocks(original.text, original.id), after = blocks(displayed.text, displayed.id);
  const mapped: Anchor[] = [];
  for (const anchor of comment.anchors) {
    const block = before.find(item => item.id === anchor.blockId);
    if (!block) return [];
    const range = mapSourceRange(parent.messages, original.id, displayed.id, block.source);
    const target = range && after.find(item => item.source.start === range.start && item.source.end === range.end);
    if (!target || anchor.start < 0 || anchor.end <= anchor.start || anchor.end > target.text.length) return [];
    mapped.push({ ...anchor, blockId: target.id });
  }
  return mapped;
}
