import React from 'react';
import type { Block, Thread } from './types';

export function AnnotatedText({ block, threads, activeId, onOpen }: {
  block: Block; threads: Thread[]; activeId: string | null; onOpen: (id: string) => void;
}) {
  const ranges = threads.flatMap(thread => thread.anchors.filter(anchor => anchor.blockId === block.id)
    .map(anchor => ({ ...anchor, thread })));
  const cuts = [...new Set([0, block.text.length, ...ranges.flatMap(range =>
    [Math.max(0, Math.min(block.text.length, range.start)), Math.max(0, Math.min(block.text.length, range.end))])])].sort((a, b) => a - b);
  return <>{cuts.slice(0, -1).map((start, index) => {
    const end = cuts[index + 1];
    const owners = ranges.filter(range => range.start <= start && range.end >= end);
    const owner = owners.find(range => range.thread.id === activeId) ?? owners[0];
    const text = block.text.slice(start, end);
    if (!owner) return <React.Fragment key={start}>{text}</React.Fragment>;
    return <mark key={start} role="button" tabIndex={0}
      className={`annotation ${owner.thread.id === activeId ? 'is-active' : ''} ${owner.thread.resolved ? 'is-resolved' : ''}`}
      data-thread-id={owner.thread.id} aria-label={`打开讨论：${owner.thread.title}`}
      onClick={() => { if (window.getSelection()?.isCollapsed !== false) onOpen(owner.thread.id); }}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(owner.thread.id); } }}>
      {text}
    </mark>;
  })}</>;
}
