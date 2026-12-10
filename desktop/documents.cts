import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, stat, rm } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as XLSX from 'xlsx';
import calculate from 'xlsx-calc';
import * as functions from '@formulajs/formulajs';
import { Store } from './store.cjs';
import { workspacePath } from './files.cjs';
import type { DocumentBlock, DocumentChart, DocumentKind, DocumentRecord, DocumentSelection, DocumentTarget, DocumentView } from '../shared/documents.js';

calculate.import_functions(functions);
type Saved = { bytes: string; blocks: DocumentBlock[] };
type Book = ReturnType<typeof XLSX.read>;
export class DocumentConflict extends Error {}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const xml = (text: string) => new DOMParser().parseFromString(text, 'application/xml');
const serialize = (node: any) => new XMLSerializer().serializeToString(node);
const elements = (node: any, local: string): any[] => Array.from(node.getElementsByTagName('*')).filter((item: any) => item.localName === local);
const first = (node: any, local: string) => elements(node, local)[0];
const text = (node: any, local: string) => first(node, local)?.textContent ?? '';
const cellKey = (sheet: string, address: string) => JSON.stringify([sheet, address]);
const canonical = (cell?: XLSX.CellObject) => JSON.stringify(cell?.f ? { formula: cell.f } : { value: cell?.v ?? null });
const cellValue = (cell?: XLSX.CellObject): string | number | boolean | null =>
  typeof cell?.v === 'number' || typeof cell?.v === 'boolean' || typeof cell?.v === 'string' ? cell.v : null;

function archive(bytes: Uint8Array) {
  let size = 0;
  return unzipSync(bytes, { filter: entry => {
    size += entry.originalSize;
    if (size > 100 * 1024 * 1024) throw new Error('解压后的表格超过 100 MB');
    return true;
  } });
}
function readBook(bytes: Uint8Array) {
  const book = XLSX.read(bytes, { type: 'buffer', cellFormula: true, cellNF: true, cellText: true, codepage: 65001 });
  let count = 0;
  for (const sheet of Object.values(book.Sheets)) {
    count += Object.keys(sheet).filter(key => !key.startsWith('!')).length;
    if (count > 50000) throw new Error('目前支持最多 50,000 个已用单元格的表格');
  }
  return book;
}
function sheetPaths(files: Record<string, Uint8Array>) {
  const workbook = xml(strFromU8(files['xl/workbook.xml']));
  const rels = xml(strFromU8(files['xl/_rels/workbook.xml.rels']));
  return elements(workbook, 'sheet').map(sheet => {
    const rel = elements(rels, 'Relationship').find(item => item.getAttribute('Id') === sheet.getAttribute('r:id'));
    const target = rel?.getAttribute('Target');
    if (!target || rel.getAttribute('TargetMode') === 'External') throw new Error('工作表关系无效');
    return { name: sheet.getAttribute('name') as string, id: target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('xl', target)) };
  });
}
function rangeAddresses(range: string, limit = 2000) {
  if (!/^[A-Z]+[1-9]\d*(?::[A-Z]+[1-9]\d*)?$/.test(range)) throw new Error('请输入有效选区，例如 A1:C8');
  const area = XLSX.utils.decode_range(range);
  if (area.e.r < area.s.r || area.e.c < area.s.c || area.e.r >= 1048576 || area.e.c >= 16384 ||
    (area.e.r - area.s.r + 1) * (area.e.c - area.s.c + 1) > limit) throw new Error(`选区最多包含 ${limit} 个单元格`);
  const addresses: string[] = [];
  for (let r = area.s.r; r <= area.e.r; r++) for (let c = area.s.c; c <= area.e.c; c++) addresses.push(XLSX.utils.encode_cell({ r, c }));
  return addresses;
}
/** Static references are sufficient for ordinary A1 formulas. Dynamic/structured references are rejected on apply. */
function references(formula: string, sheet: string, book: Book) {
  const refs = new Set<string>();
  const stripped = formula.replace(/"(?:[^"]|"")*"/g, '""');
  if (/\[|\]|\b(?:INDIRECT|OFFSET)\s*\(|\b[A-Z]+:[A-Z]+\b|\b\d+:\d+\b|(?:'[^']+'|[\w]+):(?:'[^']+'|[\w]+)!/i.test(stripped)) throw new Error('暂不支持修改带动态、结构化、整行列或外部引用的表格');
  const pattern = /(?:(?:'((?:[^']|'')+)'|([A-Za-z_\u0080-\uffff][\w.\u0080-\uffff]*))!)?(\$?[A-Z]{1,3}\$?[1-9]\d*)(?::(\$?[A-Z]{1,3}\$?[1-9]\d*))?(?![\w.(])/gi;
  for (const match of stripped.matchAll(pattern)) {
    const name = match[1]?.replace(/''/g, "'") ?? match[2] ?? sheet;
    if (!book.Sheets[name]) throw new Error(`公式引用了不存在的工作表：${name}`);
    const range = (match[3] + (match[4] ? ':' + match[4] : '')).replace(/\$/g, '').toUpperCase();
    for (const address of rangeAddresses(range, 50000)) refs.add(cellKey(name, address));
  }
  if (/#REF!/i.test(stripped)) throw new Error('公式包含无效的 #REF! 引用');
  return refs;
}
function dependencyGraph(book: Book) {
  const graph = new Map<string, Set<string>>();
  for (const [name, sheet] of Object.entries(book.Sheets)) for (const [address, cell] of Object.entries(sheet)) {
    if (!address.startsWith('!') && cell.f) graph.set(cellKey(name, address), references(cell.f, name, book));
  }
  return graph;
}
function affectedBy(graph: Map<string, Set<string>>, seeds: Set<string>) {
  const affected = new Set(seeds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [key, refs] of graph) if (!affected.has(key) && [...refs].some(ref => affected.has(ref))) { affected.add(key); changed = true; }
  }
  return affected;
}
function dependencies(book: Book, seeds: Set<string>) {
  const graph = dependencyGraph(book), all = affectedBy(graph, seeds);
  const pending = [...all];
  while (pending.length) for (const ref of graph.get(pending.pop()!) ?? []) if (!all.has(ref)) { all.add(ref); pending.push(ref); }
  return Object.fromEntries([...all].map(key => {
    const [sheet, address] = JSON.parse(key);
    return [key, canonical(book.Sheets[sheet]?.[address])];
  }));
}
function charts(files: Record<string, Uint8Array>): DocumentChart[] {
  return Object.entries(files).filter(([path]) => /^xl\/charts\/chart\d+\.xml$/.test(path)).map(([id, bytes]) => {
    const document = xml(strFromU8(bytes));
    const series = first(document, 'ser');
    const numeric = first(series ?? document, 'val') ?? first(series ?? document, 'yVal');
    const plotChildren = Array.from(first(document, 'plotArea')?.childNodes ?? []) as any[];
    return {
      id, title: elements(first(document, 'title') ?? xml('<empty/>'), 't').map(item => item.textContent).join('') || basename(id, '.xml'),
      type: plotChildren.find(item => item.localName?.endsWith('Chart'))?.nodeName ?? 'chart',
      references: elements(document, 'f').map(item => item.textContent),
      values: elements(numeric ?? xml('<empty/>'), 'pt').map(item => Number(text(item, 'v'))),
      labels: elements(first(series ?? document, 'cat') ?? xml('<empty/>'), 'pt').map(item => text(item, 'v'))
    };
  });
}
function setCell(document: any, address: string, cell: XLSX.CellObject) {
  const sheetData = first(document, 'sheetData');
  if (!sheetData) throw new Error('工作表缺少 sheetData');
  const ns = sheetData.namespaceURI;
  const rowNumber = XLSX.utils.decode_cell(address).r + 1;
  let row = elements(sheetData, 'row').find(item => Number(item.getAttribute('r')) === rowNumber);
  if (!row) {
    row = document.createElementNS(ns, 'row'); row.setAttribute('r', String(rowNumber));
    sheetData.insertBefore(row, elements(sheetData, 'row').find(item => Number(item.getAttribute('r')) > rowNumber) ?? null);
  }
  let node = elements(row, 'c').find(item => item.getAttribute('r') === address);
  if (!node) {
    node = document.createElementNS(ns, 'c'); node.setAttribute('r', address);
    row.insertBefore(node, elements(row, 'c').find(item => XLSX.utils.decode_cell(item.getAttribute('r')).c > XLSX.utils.decode_cell(address).c) ?? null);
  }
  for (const child of Array.from(node.childNodes) as any[]) if (['f', 'v', 'is'].includes(child.localName)) node.removeChild(child);
  node.removeAttribute('t');
  const append = (local: string, value: string, parent = node) => {
    const element = document.createElementNS(ns, local); element.appendChild(document.createTextNode(value)); parent.appendChild(element); return element;
  };
  if (cell.f) append('f', cell.f);
  if (cell.v == null) return;
  if (typeof cell.v === 'string' && !cell.f) {
    node.setAttribute('t', 'inlineStr');
    const inline = document.createElementNS(ns, 'is'); node.appendChild(inline);
    const value = append('t', cell.v, inline); value.setAttribute('xml:space', 'preserve');
  } else {
    if (cell.t === 'e') node.setAttribute('t', 'e');
    else if (typeof cell.v === 'boolean') node.setAttribute('t', 'b');
    else if (typeof cell.v === 'string') node.setAttribute('t', 'str');
    append('v', typeof cell.v === 'boolean' ? (cell.v ? '1' : '0') : String(cell.v));
  }
}
function updateChartCaches(files: Record<string, Uint8Array>, book: Book) {
  for (const chart of charts(files)) {
    const document = xml(strFromU8(files[chart.id]));
    for (const reference of [...elements(document, 'numRef'), ...elements(document, 'strRef')]) {
      const formula = text(reference, 'f');
      const match = /^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/.exec(formula);
      if (!match) continue;
      const sheet = book.Sheets[(match[1]?.replace(/''/g, "'") ?? match[2])];
      if (!sheet) throw new Error('图表引用了不存在的工作表');
      const addresses = rangeAddresses(match[3].replace(/\$/g, ''), 50000);
      const cache = first(reference, 'numCache') ?? first(reference, 'strCache');
      if (!cache) continue;
      for (const node of [...elements(cache, 'pt'), ...elements(cache, 'ptCount')]) cache.removeChild(node);
      const count = document.createElementNS(cache.namespaceURI, 'c:ptCount'); count.setAttribute('val', String(addresses.length)); cache.appendChild(count);
      addresses.forEach((address, i) => {
        const value = sheet[address]?.v;
        if (value == null) return;
        const point = document.createElementNS(cache.namespaceURI, 'c:pt'); point.setAttribute('idx', String(i));
        const node = document.createElementNS(cache.namespaceURI, 'c:v'); node.appendChild(document.createTextNode(String(value))); point.appendChild(node); cache.appendChild(point);
      });
    }
    files[chart.id] = strToU8(serialize(document));
  }
}
async function htmlBlocks(source: string, previous?: { source: string; blocks: DocumentBlock[]; start: number; end: number; replacement: string }) {
  const { parse } = await import('parse5');
  const root: any = parse(source, { sourceCodeLocationInfo: true });
  const found: DocumentBlock[] = [];
  const collect = (node: any) => {
    const location = node.sourceCodeLocation;
    if (location && /^(section|article|header|footer|nav|main|aside|div|h[1-6]|p|ul|ol|table|figure|form|button)$/.test(node.tagName)) {
      const explicit = node.attrs?.find((item: any) => item.name === 'id')?.value;
      let prior: DocumentBlock | undefined;
      if (previous) {
        const shift = previous.replacement.length - (previous.end - previous.start);
        prior = previous.blocks.find(block => {
          if (block.start === previous.start && block.end === previous.end) return location.startOffset === previous.start && location.endOffset === previous.start + previous.replacement.length;
          const newStart = block.start >= previous.end ? block.start + shift : block.start;
          const newEnd = block.end >= previous.end ? block.end + shift : block.end;
          return newStart === location.startOffset && newEnd === location.endOffset && block.tag === node.tagName;
        });
      }
      const content = source.slice(location.startOffset, location.endOffset).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      found.push({ id: prior?.id ?? randomUUID(), start: location.startOffset, end: location.endOffset, tag: node.tagName, title: (explicit ? `#${explicit} · ` : '') + content.slice(0, 65) });
    }
    for (const child of node.childNodes ?? []) collect(child);
  };
  collect(root);
  if (found.length > 2000) throw new Error('HTML 超过 2,000 个可选区块');
  return found;
}

export class Documents {
  constructor(private store: Store) {}
  record(id: string) {
    const record = this.store.state.documents?.find(item => item.id === id);
    if (!record) throw new Error('文档不存在');
    return record;
  }
  private versionPath(id: string, revision: number) { return join(this.store.directory, 'documents', id, `${revision}.json`); }
  private async saved(id: string, revision: number): Promise<Saved> {
    const record = this.record(id);
    if (!record.versions.some(item => item.revision === revision)) throw new Error('文档版本不存在');
    return JSON.parse(await readFile(this.versionPath(id, revision), 'utf8'));
  }
  async open(workspaceId: string, input: string) {
    const path = await workspacePath(this.store.state.workspaces, workspaceId, input);
    const extension = extname(path).toLowerCase();
    const kind: DocumentKind = ['.docx', '.xlsx', '.pptx', '.csv'].includes(extension) ? extension.slice(1) as DocumentKind : ['.html', '.htm'].includes(extension) ? 'html' : (() => { throw new Error('支持 DOCX、XLSX、PPTX、CSV 和 HTML'); })();
    if (!(await stat(path)).isFile()) throw new Error('请选择文档文件');
    const bytes = await readFile(path);
    // Legacy Office records are retained for history; new Office opens use native apps.
    if (['docx', 'xlsx', 'pptx'].includes(kind) && (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50)) throw new Error('不是有效的 Office 文档');
    if (kind === 'csv') { if (bytes.includes(0)) throw new Error('CSV 必须是 UTF-8 文本'); readBook(bytes); }
    if (kind === 'html' && bytes.includes(0)) throw new Error('HTML 必须是 UTF-8 文本');
    const existing = this.store.state.documents?.find(item => item.path === path && item.workspaceId === workspaceId);
    if (existing && hash(Buffer.from((await this.saved(existing.id, existing.revision)).bytes, 'base64')) === hash(bytes)) return existing;
    const record: DocumentRecord = existing ?? { id: randomUUID(), workspaceId, path, name: basename(path), kind, revision: 0, versions: [] };
    const saved: Saved = { bytes: bytes.toString('base64'), blocks: kind === 'html' ? await htmlBlocks(bytes.toString('utf8')) : [] };
    await mkdir(dirname(this.versionPath(record.id, 1)), { recursive: true });
    const revision = record.revision + 1;
    await writeFile(this.versionPath(record.id, revision), JSON.stringify(saved), { mode: 0o600 });
    const oldRevision = record.revision;
    record.revision = revision; record.versions.push({ revision, createdAt: Date.now(), label: existing ? '导入外部修改' : '导入原文件' });
    if (!existing) (this.store.state.documents ??= []).push(record);
    try { await this.store.save(); }
    catch (error) {
      record.revision = oldRevision; record.versions.pop();
      if (!existing) this.store.state.documents!.splice(this.store.state.documents!.indexOf(record), 1);
      throw error;
    }
    return record;
  }
  async view(id: string, revision?: number): Promise<DocumentView> {
    const record = this.record(id), selected = revision ?? record.revision, saved = await this.saved(id, selected);
    const bytes = Buffer.from(saved.bytes, 'base64');
    const result: DocumentView = { document: structuredClone(record), revision: selected, sheets: [], blocks: saved.blocks, charts: [], warnings: [] };
    if (record.kind === 'docx' || record.kind === 'pptx') return result;
    if (record.kind === 'html') {
      result.html = bytes.toString('utf8');
      result.warnings.push('静态预览：页面脚本、表单提交和外部资源已停用。');
    } else {
      const book = readBook(bytes);
      const paths = record.kind === 'xlsx' ? sheetPaths(archive(bytes)) : [{ id: 'csv', name: book.SheetNames[0] }];
      result.sheets = paths.map(({ id, name }) => ({
        id, name, range: book.Sheets[name]['!ref'] ?? 'A1',
        merges: (book.Sheets[name]['!merges'] ?? []).map(range => XLSX.utils.encode_range(range)),
        cells: Object.entries(book.Sheets[name]).filter(([key]) => !key.startsWith('!')).map(([address, cell]) => ({
          address, value: cellValue(cell), formula: cell.f, display: cell.w ?? String(cell.v ?? '')
        }))
      }));
      if (record.kind === 'xlsx') result.charts = charts(archive(bytes));
      result.warnings.push('保留原文件格式；高级公式须通过校验后才能应用。');
    }
    return result;
  }
  async target(id: string, revision: number, selection: DocumentSelection): Promise<DocumentTarget> {
    const view = await this.view(id, revision), saved = await this.saved(id, revision);
    let original: string, label: string, deps: Record<string, string> = {};
    if (selection.kind === 'block') {
      const block = view.blocks.find(item => item.id === selection.blockId);
      if (!block || !view.html) throw new Error('区块已删除，请在当前页面重新选择');
      original = view.html.slice(block.start, block.end); label = block.title;
      const shared = view.html.match(/<(?:head|style)[\s>][\s\S]*?<\/(?:head|style)>/gi)?.join('') ?? '';
      deps = { shared };
    } else if (selection.kind === 'chart') {
      const chart = view.charts.find(item => item.id === selection.chartId);
      if (!chart) throw new Error('图表不存在');
      original = JSON.stringify({ title: chart.title }); label = `图表：${chart.title}`;
      deps = { chart: hash(archive(Buffer.from(saved.bytes, 'base64'))[chart.id]) };
    } else {
      const sheet = view.sheets.find(item => item.id === selection.sheetId);
      if (!sheet) throw new Error('工作表不存在');
      const addresses = rangeAddresses(selection.range);
      original = JSON.stringify({ cells: addresses.map(address => {
        const cell = sheet.cells.find(item => item.address === address);
        return cell?.formula ? { address, formula: cell.formula } : { address, value: cell?.value ?? null };
      }) });
      label = `${sheet.name}!${selection.range}`;
      const book = readBook(Buffer.from(saved.bytes, 'base64'));
      try { deps = dependencies(book, new Set(addresses.map(address => cellKey(sheet.name, address)))); }
      catch {
        // Preserve discussion for advanced workbooks; apply still requires valid dependency analysis.
        deps = Object.fromEntries(Object.entries(book.Sheets).flatMap(([name, cells]) => Object.keys(cells).filter(key => !key.startsWith('!')).map(address => [cellKey(name, address), canonical(cells[address])])));
      }
    }
    return { documentId: id, revision, selection, original, label, dependencies: deps };
  }
  async context(target: DocumentTarget) {
    const record = this.record(target.documentId), view = await this.view(record.id, target.revision);
    return {
      file: { name: record.name, kind: record.kind, revision: target.revision },
      sheets: view.sheets.map(sheet => ({ id: sheet.id, name: sheet.name, range: sheet.range })),
      charts: view.charts, blocks: view.blocks.map(({ id, tag, title }) => ({ id, tag, title })),
      referencedCells: target.dependencies, selection: target
    };
  }
  async discussionDirectory(id: string) {
    const path = join(this.store.directory, 'document-discussions', id);
    await mkdir(path, { recursive: true }); return path;
  }
  private async assertFile(record: DocumentRecord, saved: Saved) {
    const path = await workspacePath(this.store.state.workspaces, record.workspaceId, record.path);
    if (hash(await readFile(path)) !== hash(Buffer.from(saved.bytes, 'base64'))) throw new DocumentConflict('文件已被外部修改，请重新打开文件导入最新版本');
    return path;
  }
  async apply(target: DocumentTarget, replacement: string, finalize?: (revision: number) => () => void) {
    const record = this.record(target.documentId), previous = await this.saved(record.id, record.revision);
    const current = await this.target(record.id, record.revision, target.selection);
    if (current.original !== target.original) throw new DocumentConflict('选区已被其他修改改变，请基于最新版本重新提问');
    for (const [key, value] of Object.entries(target.dependencies)) if (current.dependencies[key] !== value) throw new DocumentConflict('选区的公式依赖、图表或共享样式已变化，请基于最新版本重新提问');
    let saved: Saved;
    if (target.selection.kind === 'block') {
      if (!replacement.trim() || replacement.length > 1000000) throw new Error('HTML 修改为空或超过 1 MB');
      if (replacement === current.original) throw new Error('修改内容与当前区块相同');
      const { parseFragment } = await import('parse5');
      const fragment: any = parseFragment(replacement, { sourceCodeLocationInfo: true });
      const roots = fragment.childNodes.filter((node: any) => node.tagName);
      if (roots.length !== 1 || fragment.childNodes.some((node: any) => node.nodeName === '#text' && node.value.trim())) throw new Error('修改必须是一个完整的 HTML 区块');
      const source = Buffer.from(previous.bytes, 'base64').toString('utf8');
      const selected = previous.blocks.find(item => item.id === (target.selection as { blockId: string }).blockId)!;
      const next = source.slice(0, selected.start) + replacement + source.slice(selected.end);
      saved = { bytes: Buffer.from(next).toString('base64'), blocks: await htmlBlocks(next, { source, blocks: previous.blocks, start: selected.start, end: selected.end, replacement }) };
    } else {
      const bytes = Buffer.from(previous.bytes, 'base64'), book = readBook(bytes), beforeBook = structuredClone(book);
      const files = record.kind === 'xlsx' ? archive(bytes) : {};
      const data = JSON.parse(replacement);
      if (target.selection.kind === 'chart') {
        if (!data || typeof data.title !== 'string' || !data.title.trim() || data.title.length > 500) throw new Error('图表建议必须包含 title');
        const document = xml(strFromU8(files[target.selection.chartId]));
        const title = first(document, 'title'), parts = title && elements(title, 't');
        if (!parts?.length) throw new Error('暂不支持给没有文本标题的图表新增标题，请先在 Excel 中添加标题');
        parts[0].textContent = data.title;
        for (const part of parts.slice(1)) part.textContent = '';
        files[target.selection.chartId] = strToU8(serialize(document));
      } else {
        if (!data || !Array.isArray(data.cells) || !data.cells.length || data.cells.length > 2000) throw new Error('表格建议必须包含 cells 数组');
        const paths = record.kind === 'xlsx' ? sheetPaths(files) : [{ id: 'csv', name: book.SheetNames[0] }];
        const path = paths.find(item => item.id === (target.selection as { sheetId: string }).sheetId)!;
        const sheet = book.Sheets[path.name], allowed = new Set(rangeAddresses(target.selection.range)), edited = new Set<string>();
        for (const entry of data.cells) {
          if (!entry || !allowed.has(entry.address) || edited.has(entry.address)) throw new Error('建议包含选区之外或重复的单元格');
          edited.add(entry.address);
          if (sheet[entry.address]?.F) throw new Error('暂不支持修改数组公式所在的选区');
          if (entry.formula !== undefined) {
            if (record.kind === 'csv') throw new Error('CSV 不保存公式，请改用 XLSX');
            if (typeof entry.formula !== 'string' || !entry.formula.trim()) throw new Error('公式无效');
            const formula = entry.formula.replace(/^=/, '');
            references(formula, path.name, book);
            sheet[entry.address] = { ...sheet[entry.address], f: formula, t: 'n', v: undefined };
          } else {
            if (!('value' in entry) || !(entry.value === null || ['number', 'boolean', 'string'].includes(typeof entry.value)) ||
              (typeof entry.value === 'number' && !Number.isFinite(entry.value)) || String(entry.value ?? '').length > 32767) throw new Error('单元格值无效');
            sheet[entry.address] = { ...sheet[entry.address], f: undefined, v: entry.value ?? undefined, t: typeof entry.value === 'number' ? 'n' : typeof entry.value === 'boolean' ? 'b' : 's', w: undefined };
          }
        }
        const seeds = new Set([...edited].map(address => cellKey(path.name, address)));
        if ([...edited].every(address => canonical(sheet[address]) === canonical(beforeBook.Sheets[path.name][address]))) throw new Error('修改内容与当前单元格相同');
        const graph = dependencyGraph(book), affected = affectedBy(graph, seeds), needed = new Set(affected);
        const queue = [...needed];
        while (queue.length) for (const ref of graph.get(queue.pop()!) ?? []) if (!needed.has(ref)) { needed.add(ref); queue.push(ref); }
        const baseBook = readBook(Buffer.from((await this.saved(record.id, target.revision)).bytes, 'base64'));
        for (const key of needed) {
          const [name, address] = JSON.parse(key);
          if (!seeds.has(key) && canonical(baseBook.Sheets[name]?.[address]) !== canonical(beforeBook.Sheets[name]?.[address])) throw new DocumentConflict('新公式依赖的单元格已变化，请基于最新版本重新提问');
        }
        const calculation = structuredClone(book);
        for (const [name, cells] of Object.entries(calculation.Sheets)) for (const [address, cell] of Object.entries(cells)) {
          if (!address.startsWith('!') && cell.f && !needed.has(cellKey(name, address))) delete cell.f;
        }
        try { calculate(calculation); } catch (error: any) { throw new Error(`公式无法安全重算，未修改文件：${error.message}`); }
        for (const key of affected) {
          const [name, address] = JSON.parse(key), cell = calculation.Sheets[name]?.[address];
          if (book.Sheets[name]?.[address]?.F) throw new Error('修改影响了数组公式，暂不能安全应用');
          if (cell?.t === 'e' || (typeof cell?.v === 'number' && !Number.isFinite(cell.v))) throw new Error(`公式 ${name}!${address} 计算出错，未修改文件`);
          if (book.Sheets[name]?.[address]?.f && cell) Object.assign(book.Sheets[name][address], { v: cell.v, t: cell.t, w: undefined });
        }
        const extent = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
        for (const address of edited) { const cell = XLSX.utils.decode_cell(address); extent.s.r = Math.min(extent.s.r, cell.r); extent.s.c = Math.min(extent.s.c, cell.c); extent.e.r = Math.max(extent.e.r, cell.r); extent.e.c = Math.max(extent.e.c, cell.c); }
        sheet['!ref'] = XLSX.utils.encode_range(extent);
        if (record.kind === 'xlsx') {
          for (const info of paths) {
            const keys = [...affected].map(key => JSON.parse(key) as [string, string]).filter(([name]) => name === info.name);
            if (!keys.length) continue;
            const document = xml(strFromU8(files[info.id]));
            // Expand shared formulas before replacing any anchor, so untouched members keep valid formulas.
            for (const node of elements(document, 'c')) {
              const formula = first(node, 'f');
              const original = book.Sheets[info.name][node.getAttribute('r')];
              if (formula?.getAttribute('t') === 'shared' && original?.f) {
                formula.removeAttribute('t'); formula.removeAttribute('si'); formula.removeAttribute('ref'); formula.textContent = original.f;
              }
            }
            for (const [, address] of keys) if (book.Sheets[info.name][address]) setCell(document, address, book.Sheets[info.name][address]);
            const dimension = first(document, 'dimension'); if (dimension) dimension.setAttribute('ref', book.Sheets[info.name]['!ref'] ?? 'A1');
            files[info.id] = strToU8(serialize(document));
          }
          const workbook = xml(strFromU8(files['xl/workbook.xml'])), calc = first(workbook, 'calcPr');
          if (calc) { calc.setAttribute('fullCalcOnLoad', '1'); calc.setAttribute('forceFullCalc', '1'); }
          delete files['xl/calcChain.xml'];
          // Keep package relationships consistent when removing the optional calculation chain.
          for (const file of ['xl/_rels/workbook.xml.rels', '[Content_Types].xml']) {
            const document = xml(strFromU8(files[file]));
            for (const node of elements(document, file.endsWith('.rels') ? 'Relationship' : 'Override')) if (serialize(node).includes('calcChain')) node.parentNode.removeChild(node);
            files[file] = strToU8(serialize(document));
          }
          updateChartCaches(files, book);
        }
      }
      const output = record.kind === 'xlsx' ? Buffer.from(zipSync(files)) : Buffer.from('\uFEFF' + XLSX.utils.sheet_to_csv(book.Sheets[book.SheetNames[0]], { FS: this.csvSeparator(bytes.toString('utf8')), RS: bytes.toString('utf8').includes('\r\n') ? '\r\n' : '\n' }));
      readBook(output);
      saved = { bytes: output.toString('base64'), blocks: [] };
    }
    return this.commit(record, previous, saved, `修改 ${target.label}`, finalize);
  }
  private csvSeparator(source: string) {
    const line = source.split(/\r?\n/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
    return [';', '\t', ','].sort((a, b) => line.split(b).length - line.split(a).length)[0];
  }
  async restore(id: string, revision: number) {
    const record = this.record(id);
    if (revision === record.revision) throw new Error('已经是当前版本');
    return this.commit(record, await this.saved(id, record.revision), await this.saved(id, revision), `恢复 v${revision}`);
  }
  async bytes(id: string, revision?: number) {
    return Buffer.from((await this.saved(id, revision ?? this.record(id).revision)).bytes, 'base64');
  }
  private async commit(record: DocumentRecord, previous: Saved, saved: Saved, label: string, finalize?: (revision: number) => () => void) {
    const path = await this.assertFile(record, previous), revision = record.revision + 1;
    const oldRevision = record.revision, metadata = await stat(path), temporary = join(dirname(path), `.aside-${randomUUID()}${extname(path)}`);
    await writeFile(this.versionPath(record.id, revision), JSON.stringify(saved), { mode: 0o600 });
    try {
      await writeFile(temporary, Buffer.from(saved.bytes, 'base64'), { mode: metadata.mode });
      await this.assertFile(record, previous);
      await rename(temporary, path);
      record.revision = revision; record.versions.push({ revision, createdAt: Date.now(), label });
      const undo = finalize?.(revision);
      try { await this.store.save(); }
      catch (error) {
        record.revision = oldRevision; record.versions.pop();
        undo?.();
        await writeFile(temporary, Buffer.from(previous.bytes, 'base64'), { mode: metadata.mode });
        await rename(temporary, path); throw error;
      }
    } finally { await rm(temporary, { force: true }); }
    return this.view(record.id);
  }
}
