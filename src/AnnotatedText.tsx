import React from 'react';
import type { Block, Thread } from './types';
import { linkTarget } from './links';

export function AnnotatedText({ block, threads, activeId, onOpen, onLink }: {
  block: Block; threads: Thread[]; activeId: string | null; onOpen: (id: string) => void; onLink: (href: string) => void;
}) {
  const ranges = threads.flatMap(thread => thread.anchors.filter(anchor => anchor.blockId === block.id)
    .map(anchor => ({ ...anchor, thread })));
  const links = (block.links ?? []).filter(link => linkTarget(link.href));
  const cuts = [...new Set([0, block.text.length, ...links.flatMap(link => [link.start, link.end]), ...ranges.flatMap(range =>
    [Math.max(0, Math.min(block.text.length, range.start)), Math.max(0, Math.min(block.text.length, range.end))])])].sort((a, b) => a - b);
  return <>{cuts.slice(0, -1).map((start, index) => {
    const end = cuts[index + 1];
    const owners = ranges.filter(range => range.start <= start && range.end >= end);
    const owner = owners.find(range => range.thread.id === activeId) ?? owners[0];
    const text = block.text.slice(start, end);
    const link = links.find(link => link.start <= start && link.end >= end);
    const content = link ? <a className="answer-link" href={link.href} title={link.href} draggable={false}
      onClick={event => {
        event.preventDefault(); event.stopPropagation();
        if (window.getSelection()?.isCollapsed !== false) onLink(link.href);
      }}>{text}</a> : text;
    if (!owner) return <React.Fragment key={start}>{content}</React.Fragment>;
    return <mark key={start} role={link ? undefined : 'button'} tabIndex={link ? undefined : 0}
      className={`annotation ${owner.thread.id === activeId ? 'is-active' : ''} ${owner.thread.resolved ? 'is-resolved' : ''}`}
      data-thread-id={owner.thread.id} aria-label={`打开讨论：${owner.thread.title}`}
      onClick={link ? undefined : () => { if (window.getSelection()?.isCollapsed !== false) onOpen(owner.thread.id); }}
      onKeyDown={link ? undefined : event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(owner.thread.id); } }}>
      {content}
    </mark>;
  })}</>;
}
