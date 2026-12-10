import React, { useEffect, useMemo, useRef, useState } from 'react';
import './documents.css';
import type { DocumentSelection, DocumentView } from '../shared/documents';

function coordinate(address: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  if (!match) return { row: 1, column: 1 };
  let column = 0;
  for (const char of match[1]) column = column * 26 + char.charCodeAt(0) - 64;
  return { row: Number(match[2]), column };
}
function columnName(column: number) {
  let result = '';
  while (column > 0) { column--; result = String.fromCharCode(65 + column % 26) + result; column = Math.floor(column / 26); }
  return result;
}
function area(first: string, last: string) {
  const a = coordinate(first), b = coordinate(last);
  return `${columnName(Math.min(a.column, b.column))}${Math.min(a.row, b.row)}:${columnName(Math.max(a.column, b.column))}${Math.max(a.row, b.row)}`;
}
/** Page content runs without origin access; only this injected selection script is permitted. */
function previewHTML(view: DocumentView, nonce: string, scroll: number) {
  let source = view.html ?? '';
  for (const block of [...view.blocks].sort((a, b) => b.start - a.start)) {
    const end = source.indexOf('>', block.start);
    if (end > block.start) source = source.slice(0, end) + ` data-aside-block="${block.id}"` + source.slice(end);
  }
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('script,iframe,object,embed,base,link,meta[http-equiv],audio,video,source').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(element => {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name) || ['srcdoc', 'action', 'formaction', 'nonce', 'integrity', 'srcset', 'background', 'ping'].includes(attribute.name)) element.removeAttribute(attribute.name);
      if (['src', 'href', 'xlink:href', 'poster'].includes(attribute.name) && !/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(attribute.value)) element.removeAttribute(attribute.name);
    }
    if (element.hasAttribute('style')) element.setAttribute('style', element.getAttribute('style')!.replace(/url\s*\([^)]*\)|@import[^;]*;/gi, ''));
  });
  parsed.querySelectorAll('style').forEach(element => { element.textContent = element.textContent?.replace(/url\s*\([^)]*\)|@import[^;]*;/gi, '') ?? ''; });
  const policy = parsed.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'`;
  parsed.head.prepend(policy);
  const style = parsed.createElement('style');
  style.textContent = '[data-aside-block]{cursor:pointer} [data-aside-selected]{outline:2px solid #39795c!important;outline-offset:3px!important}';
  parsed.head.append(style);
  const script = parsed.createElement('script'); script.setAttribute('nonce', nonce);
  script.textContent = `const token=${JSON.stringify(nonce)};let selected;
    document.addEventListener('click',event=>{event.preventDefault();const block=event.target.closest('[data-aside-block]');if(!block)return;
      if(selected)selected.removeAttribute('data-aside-selected');selected=block;selected.setAttribute('data-aside-selected','');
      parent.postMessage({type:'aside-block',token,id:block.dataset.asideBlock,scroll:scrollY},'*');},true);
    document.addEventListener('submit',event=>event.preventDefault(),true);
    addEventListener('scroll',()=>parent.postMessage({type:'aside-scroll',token,scroll:scrollY},'*'));
    addEventListener('message',event=>{if(event.source!==parent||event.data?.token!==token||!event.data.id)return;
      const block=[...document.querySelectorAll('[data-aside-block]')].find(item=>item.dataset.asideBlock===event.data.id);
      if(!block)return;if(selected)selected.removeAttribute('data-aside-selected');selected=block;block.setAttribute('data-aside-selected','');
      block.scrollIntoView({block:'nearest'});});
    addEventListener('load',()=>scrollTo(0,${Math.max(0, scroll)}));`;
  parsed.body.append(script);
  return '<!doctype html>' + parsed.documentElement.outerHTML;
}

export function DocumentViewer({ view, onDiscuss, onVersion, onRestore, onSave, onRefresh, writable }: {
  view: DocumentView; onDiscuss(selection: DocumentSelection): void; onVersion(revision: number): void;
  onRestore(): void; onSave(): void; onRefresh(): void; writable: boolean;
}) {
  const [sheetId, setSheetId] = useState('');
  const [range, setRange] = useState('A1');
  const [rowStart, setRowStart] = useState(1);
  const [columnStart, setColumnStart] = useState(1);
  const [selectedBlock, setSelectedBlock] = useState('');
  const [selectedChart, setSelectedChart] = useState('');
  const [error, setError] = useState('');
  const firstCell = useRef('');
  const dragging = useRef(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const scroll = useRef(0);
  const nonce = useMemo(() => crypto.randomUUID().replace(/-/g, ''), [view.document.id]);
  const preview = useMemo(() => view.html !== undefined ? previewHTML(view, nonce, scroll.current) : '', [view.html, view.revision, nonce]);
  const sheet = view.sheets.find(item => item.id === sheetId) ?? view.sheets[0];
  const cells = useMemo(() => new Map(sheet?.cells.map(cell => [cell.address, cell])), [sheet]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.token !== nonce) return;
      if (typeof event.data.scroll === 'number' && Number.isFinite(event.data.scroll)) scroll.current = Math.max(0, event.data.scroll);
      if (event.data.type === 'aside-block' && view.blocks.some(block => block.id === event.data.id)) { setSelectedBlock(event.data.id); setSelectedChart(''); }
    };
    const release = () => { dragging.current = false; };
    window.addEventListener('message', receive); window.addEventListener('mouseup', release);
    return () => { window.removeEventListener('message', receive); window.removeEventListener('mouseup', release); };
  }, [nonce, view.blocks]);
  const bounds = coordinate(sheet?.range.split(':').at(-1) ?? 'A1');
  const rows = Array.from({ length: Math.min(100, Math.max(20, bounds.row - rowStart + 1)) }, (_, i) => rowStart + i);
  const columns = Array.from({ length: Math.min(40, Math.max(8, bounds.column - columnStart + 1)) }, (_, i) => columnStart + i);
  const ends = range.toUpperCase().split(':').map(coordinate), start = ends[0], end = ends.at(-1)!;
  const selected = (address: string) => {
    const point = coordinate(address);
    return point.row >= start.row && point.row <= end.row && point.column >= start.column && point.column <= end.column;
  };
  function discuss() {
    setError('');
    if (selectedChart) { onDiscuss({ kind: 'chart', chartId: selectedChart }); return; }
    if (view.document.kind === 'html') {
      if (!selectedBlock) { setError('点击页面中的区块，或从区块列表选择'); return; }
      onDiscuss({ kind: 'block', blockId: selectedBlock }); return;
    }
    const normalized = range.trim().toUpperCase().replace(/\$/g, '');
    if (!/^[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?$/.test(normalized) || !sheet) { setError('请输入选区，例如 A1:C8'); return; }
    onDiscuss({ kind: 'range', sheetId: sheet.id, range: normalized });
  }
  return <div className="document-viewer">
    <div className="document-toolbar">
      <strong>{view.document.name}</strong>
      <select aria-label="文档版本" value={view.revision} onChange={event => onVersion(Number(event.target.value))}>
        {[...view.document.versions].reverse().map(version => <option key={version.revision} value={version.revision}>v{version.revision}{version.revision === view.document.revision ? ' · 当前' : ' · 历史'} · {version.label}</option>)}
      </select>
      {view.revision !== view.document.revision && <button disabled={!writable} onClick={onRestore}>恢复此版本</button>}
      <button onClick={onRefresh} title="重新打开并导入外部修改">刷新</button><button onClick={onSave}>当前文件另存为</button>
    </div>
    <div className="document-selection">
      {sheet && <><select aria-label="工作表" value={sheet.id} onChange={event => { setSheetId(event.target.value); setRange('A1'); setRowStart(1); setColumnStart(1); setSelectedChart(''); }}>{view.sheets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <input aria-label="单元格选区" value={range} onChange={event => { setRange(event.target.value); setSelectedChart(''); }} />
        <span className="document-selection-hint">拖选或 Shift 点击</span></>}
      {view.document.kind === 'html' && <select aria-label="HTML 区块" value={selectedBlock} onChange={event => {
        setSelectedBlock(event.target.value); frame.current?.contentWindow?.postMessage({ token: nonce, id: event.target.value }, '*');
      }}><option value="">点击页面选择区块</option>{view.blocks.map(block => <option key={block.id} value={block.id}>{`<${block.tag}> ${block.title}`}</option>)}</select>}
      <button className="primary" onClick={discuss}>讨论此{selectedChart ? '图表' : sheet ? '选区' : '区块'}</button>
    </div>
    {error && <p className="document-error">{error}</p>}
    {sheet && <>
      <div className="spreadsheet-scroll"><table className="spreadsheet" aria-label={sheet.name}>
        <thead><tr><th /><>{columns.map(column => <th key={column}>{columnName(column)}</th>)}</></tr></thead>
        <tbody>{rows.map(row => <tr key={row}><th>{row}</th>{columns.map(column => {
          const address = `${columnName(column)}${row}`, cell = cells.get(address);
          return <td key={address} data-cell={address} className={selected(address) && !selectedChart ? 'selected-cell' : ''} title={cell?.formula ? `=${cell.formula}` : cell?.display ?? ''} onMouseDown={event => {
            if (event.button !== 0) return; event.preventDefault(); dragging.current = true;
            if (!event.shiftKey || !firstCell.current) firstCell.current = address;
            setRange(area(firstCell.current, address)); setSelectedChart('');
          }} onMouseEnter={event => { if (dragging.current && event.buttons === 1) setRange(area(firstCell.current, address)); }}>{cell?.display}{cell?.formula && <span className="formula-dot">ƒ</span>}</td>;
        })}</tr>)}</tbody>
      </table></div>
      <div className="sheet-pagination"><button disabled={rowStart === 1} onClick={() => setRowStart(Math.max(1, rowStart - 100))}>上一组行</button><span>起始行</span><input type="number" min="1" max="1048576" aria-label="表格起始行" value={rowStart} onChange={event => setRowStart(Math.max(1, Math.min(1048576, Number(event.target.value) || 1)))} /><button onClick={() => setRowStart(Math.min(1048477, rowStart + 100))}>下一组行</button><span>起始列</span><input type="number" min="1" max="16384" aria-label="表格起始列" value={columnStart} onChange={event => setColumnStart(Math.max(1, Math.min(16384, Number(event.target.value) || 1)))} /></div>
      {selectedChart ? <div className="formula-bar">已选图表：{view.charts.find(item => item.id === selectedChart)?.title}</div> : <div className="formula-bar"><b>{range}</b> {cells.get(range.split(':')[0])?.formula ? '=' + cells.get(range.split(':')[0])!.formula : cells.get(range.split(':')[0])?.display}</div>}
    </>}
    {view.html !== undefined && <iframe ref={frame} title="HTML 页面预览" className="html-preview" sandbox="allow-scripts" srcDoc={preview} />}
    {view.charts.length > 0 && <div className="document-charts">{view.charts.map(chart => <button key={chart.id} className={`document-chart ${selectedChart === chart.id ? 'selected-chart' : ''}`} onClick={() => setSelectedChart(chart.id)}>
      <strong>{chart.title}</strong><span>{chart.type.replace(/^.*:/, '')} · 首组数据预览</span>
      <svg viewBox="0 0 300 120" role="img" aria-label={`图表数据：${chart.title}`}>
        {chart.values.slice(0, 24).map((value, i, values) => {
          const max = Math.max(1, ...values.map(Math.abs)), width = 270 / Math.max(1, values.length), height = Math.abs(value) / max * 78;
          return <g key={i}><rect x={15 + i * width} y={90 - height} width={Math.max(2, width - 5)} height={height} fill={value < 0 ? '#b56c61' : '#448769'} /><text x={15 + i * width} y="109" fontSize="9" fill="currentColor">{chart.labels[i]?.slice(0, 6) ?? i + 1}</text></g>;
        })}
      </svg><small>{chart.references.join(' · ')}</small>
    </button>)}</div>}
    <div className="document-notes">{view.warnings.join(' ')}{sheet?.merges.length ? ` 合并单元格：${sheet.merges.join('、')}。` : ''}</div>
  </div>;
}
