import React, { useState } from 'react';
import { blocks } from './blocks';
import { AnnotatedText } from './AnnotatedText';
import type { RewriteProposal } from '../shared/models';

export function RewriteCard({ proposal, value, onChange, onApply, onLocate, onRetry, onLink }: {
  proposal: RewriteProposal; value: string; onChange: (text: string) => void;
  onApply: () => Promise<void>; onLocate: () => void; onRetry: () => void; onLink: (href: string) => void;
}) {
  const [applying, setApplying] = useState(false), [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  async function apply() {
    setApplying(true); setError('');
    try { await onApply(); } catch (error: any) { setError(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { setApplying(false); }
  }
  return <div className="rewrite-card">
    <div className="rewrite-heading"><strong>改写建议</strong><span>{proposal.status === 'applied' ? '已应用' : proposal.status === 'conflict' ? '原文已变化' : '待应用'}</span></div>
    <label>修改前</label><pre className="rewrite-original">{proposal.original}</pre>
    <div className="rewrite-preview-label"><label htmlFor={editing ? `rewrite-${proposal.id}` : undefined}>建议正文</label>
      {proposal.status !== 'applied' && <button disabled={applying} onClick={() => setEditing(!editing)}>{editing ? '完成调整' : '调整文字'}</button>}</div>
    {editing && proposal.status !== 'applied'
      ? <textarea id={`rewrite-${proposal.id}`} aria-label="改写候选文字" value={value} disabled={applying} onChange={event => onChange(event.target.value)} />
      : <div className="rewrite-preview answer">{blocks(value, proposal.id).map(block => <div key={block.id} className={`answer-block ${block.kind}`}>
        <AnnotatedText block={block} threads={[]} activeId={null} onOpen={() => {}} onLink={onLink} />
      </div>)}{!value && <span>删除这段文字</span>}</div>}
    {(error || proposal.error) && <p className="rewrite-error" role="alert">{error || proposal.error}</p>}
    <div className="rewrite-actions">{proposal.status === 'applied'
      ? <button onClick={onLocate}>查看应用版本</button>
      : proposal.status === 'conflict' ? <button onClick={onRetry}>在最新原文上重新选中改写</button>
        : <button className="primary" disabled={applying} onClick={() => void apply()}>{applying ? '正在保存…' : '应用到原文'}</button>}</div>
  </div>;
}
