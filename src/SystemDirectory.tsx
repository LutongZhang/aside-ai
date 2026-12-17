import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Snapshot } from '../shared/models';
import { discussionDirectory, discussionLocation, discussionPath, discussionStatus, discussionTime, discussionTitle, fileName } from '../shared/system-discussions';
import { Icon } from './Icon';
import { shortcutLabel, shortcutValues } from '../shared/shortcuts';
import './system.css';

const api = window.aside;
function displayTime(time: number) {
  const now = new Date(), date = new Date(time);
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  now.setDate(now.getDate() - 1);
  return date.toDateString() === now.toDateString() ? '昨天' : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}
export function SystemDirectory() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [path, setPath] = useState<string>();
  const [query, setQuery] = useState('');
  const [current, setCurrent] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const all = snapshot ? discussionDirectory(snapshot.state) : [];
  const matching = snapshot ? discussionDirectory(snapshot.state, query, current ? path : undefined) : [];
  const groups = !current && path ? [
    { title: '当前文档', items: matching.filter(item => discussionPath(item) === path) },
    { title: '其他讨论', items: matching.filter(item => discussionPath(item) !== path) }
  ] : [{ title: current ? fileName(path) : '最近讨论', items: matching }];
  const act = async (work: () => Promise<unknown>) => {
    if (!api || busy) return;
    setBusy(true); setNotice('');
    try { await work(); } catch (error: any) { setNotice(error.message); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!api) return;
    const off = api.subscribe(event => {
      if (event.type === 'snapshot') setSnapshot(event.snapshot);
      if (event.type === 'system-status') setSnapshot(previous => previous && { ...previous, system: event.system });
      if (event.type === 'system-directory') { setPath(event.path); setCurrent(false); search.current?.focus(); }
      if (event.type === 'notice') setNotice(event.text);
    });
    return off;
  }, []);
  useLayoutEffect(() => {
    if (snapshot?.deliveryId !== undefined) api?.snapshotAck(snapshot.deliveryId);
  }, [snapshot?.deliveryId]);
  return <div className="system-directory" onKeyDown={event => {
    if (event.key === 'Escape') void api?.systemDirectoryHide();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.current?.focus(); }
  }}>
    <header><h1>我的讨论</h1><button title="新建讨论" disabled={!api || busy} onClick={() => void act(async () => {
      const item = await api!.systemCreate(); await api!.systemShow(item.id);
    })}><Icon name="plus" size={17} /></button></header>
    <div className="directory-search"><Icon name="search" size={16} /><input ref={search} aria-label="搜索主题或文件" placeholder="搜索主题或文件" value={query} onChange={event => setQuery(event.target.value)} autoFocus /><kbd>⌘ K</kbd></div>
    <div className="directory-filters">
      <button aria-pressed={current} disabled={!path} title={path ?? '尚未读取到当前 Office 文档'} onClick={() => setCurrent(true)}>当前文档 · {path ? all.filter(item => discussionPath(item) === path).length : 0}</button>
      <button aria-pressed={!current} onClick={() => setCurrent(false)}>全部 · {all.length}</button>
    </div>
    <div className="directory-list">
      {groups.map(group => group.items.length > 0 && <section key={group.title}><h2>{group.title}</h2>{group.items.map(item => {
        const file = discussionPath(item), format = item.systemFile?.format ?? item.systemTarget?.file?.format, status = discussionStatus(item);
        return <button key={item.id} className={`directory-row ${snapshot?.state.systemView?.selectedId === item.id ? 'selected' : ''}`} disabled={busy} onClick={() => void act(() => api!.systemShow(item.id))}>
          <span className={`directory-file ${format ?? 'chat'}`}>{({ xlsx: 'X', docx: 'W', pptx: 'P' })[format!] ?? <Icon name="chat" size={16} />}</span>
          <span className="directory-content"><strong>{discussionTitle(item)}{snapshot?.state.systemView?.selectedId === item.id && <Icon name="check" size={15} />}</strong>
            <span className="directory-meta" title={`${file ?? item.systemTarget?.document ?? ''} · ${discussionLocation(item)}`}>{file ? fileName(file) : item.systemTarget?.document || '通用讨论'} · {discussionLocation(item)}</span>
            <span className="directory-detail"><i className={status === '进行中' ? 'working' : status === '未完成' ? 'failed' : ''} />{status}{snapshot?.state.systemDrafts?.[item.id]?.trim() && <span className="directory-draft">有草稿</span>}<time>{displayTime(discussionTime(item))}</time></span>
          </span>
        </button>;
      })}</section>)}
      {!matching.length && <div className="directory-empty"><Icon name="chat" size={28} /><p>{query ? '没有找到匹配的讨论' : current ? '当前文档还没有讨论' : '还没有讨论'}</p><small>{query ? '试试主题、文件名或选区' : `在原文选中内容，按 ${shortcutLabel(snapshot?.shortcuts?.values.assistant ?? shortcutValues(snapshot?.state.preferences.shortcuts).assistant)} 开始`}</small></div>}
    </div>
    {notice && <div className="system-notice" role="status">{notice}</div>}
    <footer><button onClick={() => { setCurrent(false); setQuery(''); }}>查看所有讨论 <Icon name="chevron" size={13} /></button><button onClick={() => void act(() => api!.showMain())}>打开 Aside</button></footer>
  </div>;
}
