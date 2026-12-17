import React, { useState } from 'react';
import type { Message, SendInput } from '../shared/models';

export function AsyncQuestions({ conversationId, message, onSend, disabled }: {
  conversationId: string; message: Message; onSend: (input: SendInput) => Promise<void>; disabled: boolean;
}) {
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  if (message.delivery !== 'async' || !message.questions?.length) return null;
  if (message.answeredBy) return <small className="question-answered">已提交回答</small>;
  return <form className="request-card async-questions" onSubmit={async event => {
    event.preventDefault();
    if (sending || disabled) return;
    if (message.questions!.some((_, index) => !answers[index]?.trim())) { setError('请回答每个问题'); return; }
    setSending(true); setError('');
    try {
      await onSend({ id: conversationId, answerMessageId: message.id,
        text: message.questions!.map((question, index) => `${question.title}：${answers[index].trim()}`).join('\n') });
    } catch (error: any) { setError(error.message); }
    finally { setSending(false); }
  }}>
    <strong>Codex 需要你的回答</strong>
    {message.questions.map((question, index) => <div className="request-question" key={index}>
      <label>{question.title}</label>
      {question.options?.map(option => <button type="button" key={option} disabled={disabled || sending}
        className={answers[index] === option ? 'chosen' : ''} onClick={() => setAnswers(previous => ({ ...previous, [index]: option }))}>{option}</button>)}
      <input aria-label={question.title} value={answers[index] ?? ''} placeholder="选择选项或输入你的回答" disabled={disabled || sending}
        onChange={event => setAnswers(previous => ({ ...previous, [index]: event.target.value }))} />
    </div>)}
    {error && <p role="alert">{error}</p>}
    <div className="request-actions"><button className="primary" disabled={disabled || sending}>{sending ? '正在提交…' : '提交回答'}</button></div>
  </form>;
}
