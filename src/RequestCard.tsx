import React, { useState } from 'react';
import { Icon } from './Icon';
import { isEmptyMcpForm } from '../shared/mcp';
import type { ApprovalDecision, McpApprovalScope, PendingRequest, RequestReply } from '../shared/models';

function decisionLabel(decision: ApprovalDecision) {
  if (typeof decision !== 'string') return 'acceptWithExecpolicyAmendment' in decision
    ? '允许并记住命令规则' : `${decision.applyNetworkPolicyAmendment.network_policy_amendment.action === 'allow' ? '允许' : '拒绝'}并记住网络规则`;
  return { accept: '仅允许本次', acceptForSession: '本会话允许', decline: '拒绝', cancel: '取消任务' }[decision];
}

export function RequestCard({ request, onReply, onOpen }: { request: PendingRequest; onReply: (input: RequestReply) => void; onOpen: (url: string) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [content, setContent] = useState('{}');
  const [error, setError] = useState('');
  const emptyForm = isEmptyMcpForm(request.schema);
  function accept(persist?: McpApprovalScope) {
    let data: unknown;
    if (request.schema) { try { data = emptyForm ? {} : JSON.parse(content); } catch { setError('请填写有效 JSON'); return; } }
    if (request.questions?.some(question => !answers[question.id]?.trim())) { setError('请回答每个问题'); return; }
    onReply({ id: request.id, accept: true, answers, content: data, persist });
  }
  return <div className="request-card"><div className="request-title"><Icon name="warning" size={15} /><strong>{request.title}</strong><span>待处理</span></div><pre>{request.detail}</pre>
    {request.cwd && <p>工作目录：{request.cwd}</p>}
    {request.grantRoot && <p>请求写入目录：{request.grantRoot}</p>}
    {request.network && <p>网络访问：{request.network.protocol} · {request.network.host}</p>}
    {request.permissions != null && <><strong>请求的权限范围</strong><pre>{JSON.stringify(request.permissions, null, 2)}</pre></>}
    {request.questions?.map(question => <div className="request-question" key={question.id}><label>{question.question}</label>{question.options?.map(option => <button type="button" key={option.label} title={option.description} className={answers[question.id] === option.label ? 'chosen' : ''} onClick={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))}>{option.label}</button>)}<input aria-label={question.header} type={question.isSecret ? 'password' : 'text'} value={answers[question.id] ?? ''} placeholder="输入你的回答" onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} /></div>)}
    {request.schema && !emptyForm ? <><details><summary>所需信息格式</summary><pre>{JSON.stringify(request.schema, null, 2)}</pre></details><textarea aria-label="MCP 请求信息 JSON" value={content} onChange={event => setContent(event.target.value)} /></> : null}
    {request.url && <button onClick={() => onOpen(request.url!)}>打开验证链接</button>}
    {error && <p>{error}</p>}
    <div className="request-actions">{request.availableDecisions ? request.availableDecisions.map((decision, index) => <button key={index}
      title={typeof decision === 'object' ? JSON.stringify(decision, null, 2) : undefined}
      className={decision === 'accept' ? 'primary' : undefined}
      onClick={() => onReply({ id: request.id, accept: decision !== 'decline' && decision !== 'cancel', decision })}>{decisionLabel(decision)}</button>)
      : <><button onClick={() => onReply({ id: request.id, accept: false })}>拒绝 / 取消</button><button className="primary" onClick={() => accept()}>{request.questions ? '提交回答' : '仅允许本次'}</button>
        {request.mcpApprovalScopes?.map(scope => <button key={scope} onClick={() => accept(scope)}>{scope === 'session' ? '本会话允许' : '永久允许'}</button>)}</>}</div>
  </div>;
}
