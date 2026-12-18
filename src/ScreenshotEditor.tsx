import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ScreenshotFocus, ScreenshotSnapshot } from '../shared/system';
import { DiscussionChoice } from './DiscussionChoice';
import './screenshot-editor.css';

export function ScreenshotEditor() {
  const [snapshot, setSnapshot] = useState<ScreenshotSnapshot>();
  const [region, setRegion] = useState<ScreenshotFocus>();
  const [focus, setFocus] = useState<ScreenshotFocus[]>([]);
  const [mode, setMode] = useState<'select' | 'focus'>('select');
  const [drawing, setDrawing] = useState<ScreenshotFocus>();
  const [question, setQuestion] = useState('');
  const [discussionId, setDiscussionId] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState({ left: 12, top: 12 });
  const svg = useRef<SVGSVGElement>(null), toolbar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; pointer: number; mode: 'select' | 'focus' }>();
  const box = useRef<ScreenshotFocus>();
  const locked = useRef(false);
  const composing = useRef(false);
  useEffect(() => {
    let live = true;
    window.aside!.screenshotSnapshot().then(value => {
      if (!live) return;
      setSnapshot(value); setRegion(value.initialRegion); setDiscussionId(value.discussion?.active ? undefined : value.discussion?.id);
    }).catch(error => { if (live) setError(error.message); });
    return () => { live = false; };
  }, []);
  const cancel = async () => {
    if (locked.current) return;
    try { await window.aside!.screenshotCancel(); } catch (error: any) { setError(error.message); }
  };
  const submit = async () => {
    if (!snapshot || !region || drag.current || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try { await window.aside!.screenshotCommit({ id: snapshot.id, sourceId: snapshot.sourceId, region, focus, question, discussionId }); }
    catch (error: any) { setError(error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); locked.current = false; setBusy(false); }
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      // macOS can end composition before the confirming keydown; that key still has code 229.
      if (composing.current || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); void cancel(); }
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  useLayoutEffect(() => {
    const place = () => {
      const matrix = svg.current?.getScreenCTM(), bounds = toolbar.current?.getBoundingClientRect();
      if (!region || !matrix || !bounds) return;
      const a = new DOMPoint(region.x, region.y).matrixTransform(matrix);
      const b = new DOMPoint(region.x + region.width, region.y + region.height).matrixTransform(matrix);
      const below = b.y + 12 + bounds.height <= innerHeight - 12;
      const above = a.y - bounds.height - 12 >= 12;
      const beside = !below && !above;
      const left = beside && b.x + bounds.width + 24 <= innerWidth ? b.x + 12
        : beside && a.x - bounds.width - 12 >= 12 ? a.x - bounds.width - 12 : b.x - bounds.width;
      const top = below ? b.y + 12 : above ? a.y - bounds.height - 12 : a.y + 12;
      setPosition({
        left: Math.max(12, Math.min(left, innerWidth - bounds.width - 12)),
        top: Math.max(12, Math.min(top, innerHeight - bounds.height - 12))
      });
    };
    place(); window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [region, snapshot, error, busy]);
  function coordinates(event: React.PointerEvent<SVGSVGElement>) {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix || !snapshot) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const limit = (drag.current?.mode ?? mode) === 'focus' && region ? region : { x: 0, y: 0, ...snapshot.size };
    if (!drag.current && (point.x < limit.x || point.y < limit.y || point.x > limit.x + limit.width || point.y > limit.y + limit.height)) return;
    return { x: Math.round(Math.max(limit.x, Math.min(limit.x + limit.width, point.x))),
      y: Math.round(Math.max(limit.y, Math.min(limit.y + limit.height, point.y))) };
  }
  const selection = drag.current?.mode === 'select' ? drawing : region;
  const shownFocus = region ? focus.map(item => ({ ...item, x: region.x + item.x, y: region.y + item.y })) : [];
  if (drawing && drag.current?.mode === 'focus') shownFocus.push(drawing);
  return <main className="screenshot-editor">
    {snapshot && <svg ref={svg} className="capture-canvas" viewBox={`0 0 ${snapshot.size.width} ${snapshot.size.height}`}
      preserveAspectRatio={snapshot.scope === 'region' ? 'none' : 'xMidYMid meet'}
      role="img" aria-label="截图编辑区域"
      onPointerDown={event => {
        if (locked.current || event.button !== 0) return;
        const point = coordinates(event);
        if (!point) return;
        event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { ...point, pointer: event.pointerId, mode: region ? mode : 'select' };
        box.current = undefined; setDrawing(undefined);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (!start || start.pointer !== event.pointerId) return;
        const point = coordinates(event);
        if (!point) return;
        box.current = { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
          width: Math.abs(start.x - point.x), height: Math.abs(start.y - point.y) };
        setDrawing(box.current);
      }}
      onPointerUp={event => {
        const start = drag.current;
        if (!start || start.pointer !== event.pointerId) return;
        const next = box.current;
        drag.current = undefined; box.current = undefined; setDrawing(undefined);
        if (!next?.width || !next.height) return;
        if (start.mode === 'select') { setRegion(next); setFocus([]); }
        else if (region) setFocus(value => [...value, { ...next, x: next.x - region.x, y: next.y - region.y }]);
      }}
      onLostPointerCapture={() => { drag.current = undefined; box.current = undefined; setDrawing(undefined); }}>
      <defs><mask id="capture-mask"><rect width="100%" height="100%" fill="white" />{selection && <rect {...selection} fill="black" />}</mask></defs>
      <image href={snapshot.image} width={snapshot.size.width} height={snapshot.size.height} />
      <rect width="100%" height="100%" fill="#000" fillOpacity=".52" mask="url(#capture-mask)" pointerEvents="none" />
      {selection && <rect {...selection} className="capture-region" fill="none" vectorEffect="non-scaling-stroke" />}
      {shownFocus.map((item, index) => <g key={index} pointerEvents="none">
        <rect {...item} fill="none" stroke="#e83131" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <text x={item.x + 5} y={item.y + 20} fontSize="18" fontWeight="700" fill="#e83131" stroke="white" strokeWidth="2" paintOrder="stroke">{index + 1}</text>
      </g>)}
    </svg>}
    {!region && <div className="capture-instruction">
      <strong>拖动选择截图区域</strong><span>框选后可画红框，发送到 AI 助手 · Esc 取消</span>
      <button disabled={busy} onClick={() => void cancel()}>取消截图</button>
      {error && <p role="alert">{error}</p>}
    </div>}
    {region && <div ref={toolbar} className="capture-toolbar" style={position}>
      <div className="capture-tools">
        <span className="capture-size">{region.width} × {region.height}</span>
        <button disabled={busy} aria-pressed={mode === 'focus'} onClick={() => setMode(value => value === 'focus' ? 'select' : 'focus')}><span className="capture-redbox" />红框</button>
        <button disabled={busy || !focus.length} onClick={() => setFocus(value => value.slice(0, -1))}>撤销</button>
        <button disabled={busy || !focus.length} onClick={() => setFocus([])}>清除</button>
        <button disabled={busy} onClick={() => { setRegion(undefined); setFocus([]); setMode('select'); }}>重选</button>
        <button disabled={busy} onClick={() => void cancel()}>取消</button>
        <button className="capture-send" disabled={busy || !!drawing} onClick={() => void submit()}>{busy ? '正在发送…' : '发送到 AI 助手'}</button>
      </div>
      <div className="capture-discussion"><DiscussionChoice discussion={snapshot?.discussion} focusKey={snapshot?.id}
        disabled={busy} selected={{ id: discussionId }} onChoose={setDiscussionId} /></div>
      <textarea rows={2} disabled={busy} aria-label="截图问题" placeholder="可以附一句问题；留空则到助手里再问" value={question}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onChange={event => setQuestion(event.target.value)} />
      <div className="capture-caption">{focus.length ? `${focus.length} 个重点 · ` : ''}{mode === 'focus' ? '在截图内拖动红框标出重点' : '点击「红框」标重点，或直接发送'}<span>⌘ Enter 发送</span></div>
      {error && <p className="capture-error" role="alert">{error} · 可重试发送</p>}
    </div>}
  </main>;
}
