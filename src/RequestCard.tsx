import React, { useState } from 'react';
import { Icon } from './Icon';
import type { PendingRequest, RequestReply } from '../shared/models';

export function RequestCard({ request, onReply, onOpen }: { request: PendingRequest; onReply: (input: RequestReply) => void; onOpen: (url: string) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [content, setContent] = useState('{}');
  const [error, setError] = useState('');
  function accept() {
    let data: unknown;
    if (request.schema) { try { data = JSON.parse(content); } catch { setError('请填写有效 JSON'); return; } }
    if (request.questions?.some(question => !answers[question.id]?.trim())) { setError('请回答每个问题'); return; }
    onReply({ id: request.id, accept: true, answers, content: data });
  }
  return <div className="request-card"><div className="request-title"><Icon name="warning" size={15} /><strong>{request.title}</strong><span>待处理</span></div><pre>{request.detail}</pre>
    {request.questions?.map(question => <div className="request-question" key={question.id}><label>{question.question}</label>{question.options?.map(option => <button type="button" key={option.label} title={option.description} className={answers[question.id] === option.label ? 'chosen' : ''} onClick={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))}>{option.label}</button>)}<input aria-label={question.header} type={question.isSecret ? 'password' : 'text'} value={answers[question.id] ?? ''} placeholder="输入你的回答" onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} /></div>)}
    {request.schema ? <><details><summary>所需信息格式</summary><pre>{JSON.stringify(request.schema, null, 2)}</pre></details><textarea aria-label="MCP 请求信息 JSON" value={content} onChange={event => setContent(event.target.value)} /></> : null}
    {request.url && <button onClick={() => onOpen(request.url!)}>打开验证链接</button>}
    {error && <p>{error}</p>}
    <div className="request-actions"><button onClick={() => onReply({ id: request.id, accept: false })}>拒绝 / 取消</button><button className="primary" onClick={accept}>{request.questions ? '提交回答' : '仅允许本次'}</button></div>
  </div>;
}
