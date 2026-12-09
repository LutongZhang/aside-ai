import { blocks } from './blocks';
import { mapSourceOffset } from '../shared/revisions.cjs';
import type { Conversation } from '../shared/models';

export type ReadingAnchor = { rootId: string; answerId: string; blockIndex: number; sourceOffset: number; top: number; scrollTop: number; caret: boolean };

function textOffset(element: HTMLElement, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(element); range.setEnd(node, offset);
  return range.toString().length;
}
function characterRange(element: HTMLElement, offset: number) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const length = node.textContent?.length ?? 0;
    if (offset < length) {
      const range = document.createRange();
      range.setStart(node, offset); range.setEnd(node, Math.min(offset + 1, length));
      return range;
    }
    offset -= length;
  }
}
export function captureReading(reader: HTMLElement, parent?: Conversation): ReadingAnchor | undefined {
  const bounds = reader.getBoundingClientRect();
  const element = [...reader.querySelectorAll<HTMLElement>('[data-selectable]')].find(item => {
    const rect = item.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
  if (!element || !parent) return;
  const answerId = element.dataset.answer!, answer = parent.messages.find(item => item.id === answerId);
  if (!answer) return;
  const content = blocks(answer.text, answerId);
  const index = content.findIndex(item => item.id === element.dataset.selectable);
  if (index < 0) return;
  const block = content[index];
  let sourceOffset = block.source.start, top = element.getBoundingClientRect().top, caret = false;
  const caretRange = (document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null })
    .caretRangeFromPoint?.(element.getBoundingClientRect().left + 4, Math.max(bounds.top + 8, top + 4));
  if (caretRange && element.contains(caretRange.startContainer) && block.offsets) {
    const offset = textOffset(element, caretRange.startContainer, caretRange.startOffset);
    const position = block.offsets[Math.min(offset, block.offsets.length - 1)];
    const range = characterRange(element, offset);
    if (position && range) { sourceOffset = position.start; top = range.getBoundingClientRect().top; caret = true; }
  }
  return { rootId: element.closest<HTMLElement>('[data-answer-root]')!.dataset.answerRoot!, answerId, blockIndex: index, sourceOffset, top: top - bounds.top, scrollTop: reader.scrollTop, caret };
}
export function restoreReading(reader: HTMLElement, parent: Conversation | undefined, anchor: ReadingAnchor) {
  const section = [...reader.querySelectorAll<HTMLElement>('[data-answer-root]')].find(item => item.dataset.answerRoot === anchor.rootId);
  const answerId = section?.dataset.messageId, answer = parent?.messages.find(item => item.id === answerId);
  if (!section || !answer || !parent) { reader.scrollTop = anchor.scrollTop; return; }
  const sourceOffset = mapSourceOffset(parent.messages, anchor.answerId, answer.id, anchor.sourceOffset);
  const content = blocks(answer.text, answer.id);
  const block = sourceOffset === undefined ? content[anchor.blockIndex] :
    content.find(item => item.source.start <= sourceOffset && item.source.end > sourceOffset) ??
    content.find(item => item.source.start >= sourceOffset) ?? content.at(-1);
  const element = [...section.querySelectorAll<HTMLElement>('[data-selectable]')].find(item => item.dataset.selectable === block?.id);
  if (!element || !block) { reader.scrollTop = anchor.scrollTop; return; }
  let top = element.getBoundingClientRect().top;
  if (anchor.caret && sourceOffset !== undefined && block.offsets) {
    const offset = block.offsets.findIndex(item => item.end > sourceOffset);
    const range = offset >= 0 ? characterRange(element, offset) : undefined;
    if (range) top = range.getBoundingClientRect().top;
  }
  reader.scrollTop += top - reader.getBoundingClientRect().top - anchor.top;
}
