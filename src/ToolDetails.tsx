import React from 'react';
import type { Tool } from '../shared/models';
import { Icon } from './Icon';
import './tools.css';

export function PlanProgress({ tools }: { tools: Tool[] }) {
  return <>{tools.filter(tool => tool.plan !== undefined).map(tool => <section className="plan-progress" key={tool.id} aria-label="任务计划">
    <strong>任务计划</strong>
    {tool.detail && <p>{tool.detail}</p>}
    <ol>{tool.plan!.map((step, index) => <li key={index} data-status={step.status}>
      <span>{({ completed: '已完成', in_progress: '进行中', pending: '待执行' })[step.status]}</span>{step.step}
    </li>)}</ol>
  </section>)}</>;
}

export function ToolDetails({ title, tools, onClose }: { title: string; tools: Tool[]; onClose: () => void }) {
  return <div className="drawer-backdrop" onClick={onClose}><section className="tool-drawer" role="dialog" aria-label={title}
    onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <div className="modal-title"><h2>{title}</h2><button title="关闭工具详情" onClick={onClose}><Icon name="close" size={17} /></button></div>
    {tools.map(tool => <div className="tool-detail" key={tool.id}>
      <div><strong>{tool.title}</strong><span>{tool.status}</span></div>
      {tool.plan !== undefined ? <PlanProgress tools={[tool]} /> : <pre>{tool.detail}</pre>}
      {tool.output && <pre className="tool-output">{tool.output}</pre>}
    </div>)}
  </section></div>;
}
