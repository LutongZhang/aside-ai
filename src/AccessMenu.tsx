import React, { useEffect, useRef, useState } from 'react';
import type { Conversation } from '../shared/models';
import { accessOptions, type AccessMode } from '../shared/access';
import { Icon } from './Icon';
import './access-menu.css';

export function AccessMenu({ conversation, disabled, onChange, onError }: {
  conversation: Conversation; disabled?: boolean;
  onChange: (mode: AccessMode | null) => Promise<void>; onError: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const option = accessOptions.find(item => item.mode === conversation.accessMode);
  const nextTurn = Boolean(conversation.activeTurn && conversation.accessApplied !== conversation.accessMode);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  async function choose(mode: AccessMode | null) {
    setSaving(true);
    try { await onChange(mode); setOpen(false); trigger.current?.focus(); }
    catch (error: any) { onError(error.message); }
    finally { setSaving(false); }
  }
  return <div className="access-menu" ref={root} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} type="button" className="access-trigger" aria-label="当前讨论权限" aria-expanded={open}
      disabled={disabled || saving} onClick={() => setOpen(value => !value)}>
      <Icon name="shield" size={14} /><span>{saving ? '保存中…' : option?.title ?? 'Codex 默认'}{nextTurn ? ' · 下轮' : ''}</span>
      <Icon name="chevron" size={11} />
    </button>
    {open && <div className="access-popover" role="group" aria-label="当前讨论权限选项">
      <div className="access-heading">当前讨论权限</div>
      {accessOptions.map(item => <button type="button" key={item.mode} className="access-option"
        aria-pressed={conversation.accessMode === item.mode} disabled={saving} onClick={() => void choose(item.mode)}>
        <span><strong>{item.title}</strong><small>{item.description}</small></span>
        {conversation.accessMode === item.mode && <Icon name="check" size={16} />}
      </button>)}
      <button type="button" className="access-default" aria-pressed={!conversation.accessMode} disabled={saving} onClick={() => void choose(null)}>跟随 Codex 配置{!conversation.accessMode && <Icon name="check" size={13} />}</button>
      <p>仅保存到这条讨论，重开 App 后保留。{conversation.activeTurn ? '下一轮生效，当前任务和已发出的审批继续沿用原设置。' : '下次任务使用此设置。'}{!conversation.accessMode && conversation.accessEffective && ` Codex 上次生效：${conversation.accessEffective.approvalPolicy} / ${conversation.accessEffective.reviewer} / ${conversation.accessEffective.sandbox}。`}</p>
    </div>}
  </div>;
}
