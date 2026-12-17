import React, { useEffect, useRef, useState } from 'react';
import type { Tool } from '../shared/models';
import { Icon } from './Icon';
import './tools.css';

const api = window.aside;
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
  const [outputs, setOutputs] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const stamp = JSON.stringify(tools.map(tool => [tool.id, tool.outputRevision ?? 0]));
  const latest = useRef({ ids: tools.map(tool => tool.id), stamp });
  latest.current = { ids: tools.map(tool => tool.id), stamp };
  const refresh = useRef<() => void>();
  useEffect(() => {
    let active = true, busy = false;
    const update = async () => {
      if (!api || busy) return;
      busy = true;
      let requested: typeof latest.current;
      do {
        requested = latest.current;
        try {
          const value = await api.toolOutputs(requested.ids);
          if (active && requested.stamp === latest.current.stamp) { setOutputs(value); setError(''); }
        } catch (error: any) {
          if (active && requested.stamp === latest.current.stamp) setError(error.message);
        }
      } while (active && requested.stamp !== latest.current.stamp);
      busy = false;
    };
    refresh.current = () => { void update(); };
    return () => { active = false; refresh.current = undefined; };
  }, []);
  useEffect(() => { refresh.current?.(); }, [stamp]);
  return <div className="drawer-backdrop" onClick={onClose}><section className="tool-drawer" role="dialog" aria-label={title}
    onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <div className="modal-title"><h2>{title}</h2><button title="关闭工具详情" onClick={onClose}><Icon name="close" size={17} /></button></div>
    {error && <p role="status">{error}</p>}
    {tools.map(tool => <div className="tool-detail" key={tool.id}>
      <div><strong>{tool.title}</strong><span>{tool.status}</span></div>
      {tool.plan !== undefined ? <PlanProgress tools={[tool]} /> : <pre>{tool.detail}</pre>}
      {(api ? outputs[tool.id] : tool.output) && <pre className="tool-output">{api ? outputs[tool.id] : tool.output}</pre>}
      {api && tool.outputLength && outputs[tool.id] === undefined && !error ? <small>正在读取输出…</small> : null}
    </div>)}
  </section></div>;
}
