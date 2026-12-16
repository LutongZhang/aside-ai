import React, { useLayoutEffect, useRef } from 'react';
import { Icon } from './Icon';
import './discussion-choice.css';

export function DiscussionChoice({ discussion, focusKey, disabled, error, selected, onChoose }: {
  discussion?: { id: string; title: string; active?: boolean };
  focusKey?: string;
  disabled?: boolean;
  error?: string;
  selected?: { id?: string };
  onChoose: (id?: string) => void;
}) {
  const choices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    (choices.current?.querySelector<HTMLButtonElement>('button[aria-pressed=true]:not(:disabled)') ??
      choices.current?.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
  }, [focusKey, discussion?.id, discussion?.active]);
  return <div className="discussion-choices" ref={choices} role="group" aria-label="选择讨论" onKeyDown={event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const index = buttons.findIndex(button => button === document.activeElement);
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  }}>
    {discussion && <button className="discussion-continue"
      title={error || (discussion.active ? '当前讨论正在回答，请等待或新建讨论' : `继续：${discussion.title}`)}
      disabled={disabled || discussion.active} aria-pressed={selected && selected.id === discussion.id}
      onClick={() => onChoose(discussion.id)}>
      <Icon name="chat" size={14} /><span>继续：{discussion.title}</span>
    </button>}
    <button className="discussion-new" title={error || '新讨论'} disabled={disabled}
      aria-pressed={selected && selected.id === undefined} onClick={() => onChoose()}>
      <Icon name="plus" size={13} />新讨论
    </button>
  </div>;
}
