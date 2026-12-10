import React from 'react';
import type { DocumentProposal } from '../shared/documents';

export function DocumentProposalCard({ proposal, writable, onApply, onRead }: {
  proposal: DocumentProposal; writable: boolean; onApply(): Promise<void>; onRead(): void;
}) {
  const [applying, setApplying] = React.useState(false);
  return <div className="document-proposal">
    <div className="document-proposal-heading"><strong>修改建议</strong><span>{proposal.label} · 基于 v{proposal.revision}</span></div>
    <pre>{proposal.replacement}</pre>
    {proposal.status === 'applied' ? <button onClick={onRead}>已应用到 v{proposal.appliedRevision} · 查看</button> : <>
      {proposal.error && <p className="document-error">{proposal.error}</p>}
      <button className="primary" disabled={!writable || applying || proposal.status === 'conflict'} onClick={async () => {
        setApplying(true); try { await onApply(); } finally { setApplying(false); }
      }}>{applying ? '正在应用…' : '应用到文件'}</button>
      {!writable && <span>选择「执行」后可应用</span>}
      {proposal.status === 'conflict' && <span>请基于当前选区继续提问，生成新建议。</span>}
    </>}
  </div>;
}
