import React, { useEffect, useRef, useState } from 'react';
import type { ScreenshotFocus } from '../shared/system';

export function ScreenshotPreview({ src, size, focus = [], disabled, onChange, onBusy, onError }: {
  src: string; size?: { width: number; height: number }; focus?: ScreenshotFocus[]; disabled: boolean;
  onChange: (focus: ScreenshotFocus[]) => Promise<void>; onBusy: (busy: boolean) => void; onError: (text: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [loadedSize, setLoadedSize] = useState<{ width: number; height: number }>();
  const dimensions = size ?? loadedSize;
  const [saving, setSaving] = useState(false);
  const [drawing, setDrawing] = useState<ScreenshotFocus>();
  const start = useRef<{ x: number; y: number; pointer: number }>();
  const box = useRef<ScreenshotFocus>();
  const locked = disabled || saving;
  useEffect(() => () => onBusy(false), [onBusy]);
  useEffect(() => {
    if (size) return;
    let active = true;
    const image = new Image();
    image.onload = () => { if (active) setLoadedSize({ width: image.naturalWidth, height: image.naturalHeight }); };
    image.src = src;
    return () => { active = false; };
  }, [src, size]);
  const change = async (next: ScreenshotFocus[]) => {
    setSaving(true); onBusy(true);
    try { await onChange(next); }
    catch (error: any) { onError(error.message); }
    finally { setSaving(false); onBusy(false); }
  };
  const picture = (large: boolean) => dimensions ? <svg className={`screenshot-canvas${large ? ' expanded' : ''}`}
    style={large ? { width: `${zoom * 100}%` } : undefined}
    viewBox={`0 0 ${dimensions.width} ${dimensions.height}`} role="img" aria-label="截图预览，可拖动框选重点"
    onPointerDown={event => {
      if (locked || event.button !== 0) return;
      const point = coordinates(event);
      if (!point) return;
      event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
      start.current = { ...point, pointer: event.pointerId }; box.current = undefined; onBusy(true);
    }}
    onPointerMove={event => {
      if (!start.current || start.current.pointer !== event.pointerId) return;
      const point = coordinates(event);
      if (!point) return;
      const a = start.current;
      box.current = { x: Math.min(a.x, point.x), y: Math.min(a.y, point.y), width: Math.abs(a.x - point.x), height: Math.abs(a.y - point.y) };
      setDrawing(box.current);
    }}
    onPointerUp={event => {
      if (!start.current || start.current.pointer !== event.pointerId) return;
      const next = box.current;
      start.current = undefined; box.current = undefined; setDrawing(undefined);
      if (next && next.width && next.height) void change([...focus, next]);
      else onBusy(false);
    }}
    onLostPointerCapture={() => {
      if (!start.current) return;
      start.current = undefined; box.current = undefined; setDrawing(undefined); onBusy(false);
    }}>
    <image href={src} width={dimensions.width} height={dimensions.height} />
    {[...focus, ...(drawing ? [drawing] : [])].map((item, index) => <g key={index}>
      <rect {...item} fill="none" stroke="#e83131" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <text x={item.x + 4} y={item.y + Math.max(16, dimensions.width / 30)} fill="#e83131" stroke="white" strokeWidth="2" paintOrder="stroke" fontWeight="700" fontSize={Math.max(16, dimensions.width / 30)}>{index + 1}</text>
    </g>)}
  </svg> : <img className="system-screenshot" src={src} alt="原始截图" />;
  function coordinates(event: React.PointerEvent<SVGSVGElement>) {
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix || !dimensions) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    if (!start.current && (p.x < 0 || p.y < 0 || p.x > dimensions.width || p.y > dimensions.height)) return;
    return { x: Math.round(Math.max(0, Math.min(dimensions.width, p.x))), y: Math.round(Math.max(0, Math.min(dimensions.height, p.y))) };
  }
  const controls = <div className="screenshot-actions">
    <span>{saving ? '正在保存…' : focus.length ? `${focus.length} 个重点` : '可直接提问，也可拖动框选重点'}</span>
    <button disabled={locked} onClick={() => { setZoom(1); setExpanded(value => !value); }}>{expanded ? '收起大图' : '放大标注'}</button>
    {expanded && <><button disabled={locked || zoom <= 1} aria-label="缩小截图" onClick={() => setZoom(value => Math.max(1, value - 1))}>−</button><button disabled={locked} aria-label="放大截图" onClick={() => setZoom(value => value + 1)}>+</button><span className="screenshot-scale">{zoom * 100}%</span></>}
    <button disabled={locked || !focus.length} onClick={() => void change(focus.slice(0, -1))}>撤销红框</button>
    <button disabled={locked || !focus.length} onClick={() => void change([])}>清除</button>
  </div>;
  return <div className="screenshot-preview">
    {picture(false)}{!expanded && controls}
    {expanded && <div className="screenshot-backdrop" onKeyDown={event => {
      if (event.key === 'Escape' && !saving) setExpanded(false);
    }} onMouseDown={event => { if (event.target === event.currentTarget && !saving) setExpanded(false); }}>
      <section className="screenshot-dialog" role="dialog" aria-modal="true" aria-label="截图重点标注">
        <header><strong>拖动红框标出重点</strong><button autoFocus disabled={saving} onClick={() => setExpanded(false)}>完成</button></header>
        <div className="screenshot-zoom">{picture(true)}</div>{controls}
        <small>红框自动保存，原图保持完整。输入问题并发送后，Aside 才开始分析。</small>
      </section>
    </div>}
  </div>;
}
