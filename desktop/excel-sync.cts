import { posix } from 'node:path';
import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import * as XLSX from 'xlsx';
import type { ExcelCellValue, ExcelSync } from '../shared/system.js';

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const formulaQuotes = /"(?:[^"]|"")*"|'(?:[^']|'')*'/g;
function modernFormula(cell: ExcelCellValue) {
  // AppleScript's legacy formula property can change array evaluation (for example,
  // inserting @). Let Excel load modern formulas from OOXML without this conversion.
  return cell.kind === 'formula' && /(?<![A-Za-z0-9_.])(?:_(?:xlfn|xlws|xlpm)\.|(?:LET|LAMBDA|XLOOKUP|FILTER|UNIQUE|SORT|SORTBY|SEQUENCE|RANDARRAY)\s*\()/i
    .test(cell.value.replace(formulaQuotes, ''));
}
const children = (node: Node): Element[] => Array.from(node.childNodes).filter(item => item.nodeType === 1) as Element[];
const direct = (node: Node, name: string) => children(node).filter(item => item.namespaceURI === spreadsheet && item.localName === name);
function xml(bytes: Uint8Array) {
  return new DOMParser({ onError: (level, message) => { if (level !== 'warning') throw new Error(message); } })
    .parseFromString(strFromU8(bytes), 'application/xml').documentElement!;
}
/** Compare expanded names, not serializer-specific namespace prefixes or indentation. */
function canonical(node: Node): string {
  if (node.nodeType === 1) {
    const element = node as Element;
    const attributes = Array.from(element.attributes).filter(item => item.namespaceURI !== xmlns)
      .map(item => [item.namespaceURI ?? '', item.localName, item.value]).sort();
    return JSON.stringify([element.namespaceURI, element.localName, attributes, Array.from(node.childNodes)
      .filter(item => item.nodeType === 1 || ((item.nodeType === 3 || item.nodeType === 4) && (item.nodeValue?.trim() || element.localName === 't')))
      .map(canonical)]);
  }
  return JSON.stringify(node.nodeValue);
}
function textValue(node: Element): string {
  return direct(node, 't').map(item => item.textContent ?? '').join('')
    + direct(node, 'r').map(item => direct(item, 't').map(text => text.textContent ?? '').join('')).join('');
}
function plainText(node: Element) {
  // Rich runs, phonetics and other text metadata require a full file refresh.
  return children(node).every(item => item.namespaceURI === spreadsheet && item.localName === 't'
    && Array.from(item.attributes).every(attribute => attribute.namespaceURI === 'http://www.w3.org/XML/1998/namespace' && attribute.localName === 'space'));
}
function sheets(files: Record<string, Uint8Array>) {
  const workbook = xml(files['xl/workbook.xml']);
  const relationships = children(xml(files['xl/_rels/workbook.xml.rels']));
  return direct(workbook, 'sheets').flatMap(node => direct(node, 'sheet')).map(sheet => {
    const id = sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const relation = relationships.find(item => item.getAttribute('Id') === id);
    if (!relation || relation.getAttribute('TargetMode') === 'External') throw new Error('工作表关系无效');
    const target = relation.getAttribute('Target') ?? '';
    const path = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('xl', target));
    if (!files[path]) throw new Error('工作表文件不存在');
    return { name: sheet.getAttribute('name')!, path };
  });
}
function sheetContent(bytes: Uint8Array, strings: Element[], worksheet: XLSX.WorkSheet) {
  const root = xml(bytes), cells = new Map<string, ExcelCellValue>();
  const richText = new Map<string, string>();
  const shared = new Map<string, string>();
  for (const formula of Array.from(root.getElementsByTagNameNS(spreadsheet, 'f'))) {
    if (formula.getAttribute('t') !== 'shared' || !formula.textContent?.trim()) continue;
    const id = formula.getAttribute('si') ?? '', expression = formula.textContent;
    if (shared.has(id)) throw new Error('共享公式定义重复');
    // SheetJS shifts A1 cell references; whole row/column and structured references need a full refresh.
    const references = expression.replace(formulaQuotes, '');
    if (/\[|\$?[A-Z]{1,3}:\$?[A-Z]{1,3}|\$?\d+:\$?\d+|[A-Z]{1,3}\d+!|[a-z][A-Za-z]*\$?\d+/.test(references)) {
      throw new Error('此共享公式引用需要完整刷新');
    }
    shared.set(id, expression);
  }
  for (const data of direct(root, 'sheetData')) {
    for (const row of direct(data, 'row')) {
      row.removeAttribute('spans'); // Derived bounds of populated cells.
      for (const cell of direct(row, 'c')) {
        const address = cell.getAttribute('r') ?? '';
        if (!/^[A-Z]{1,3}[1-9]\d*$/.test(address) || cells.has(address)) throw new Error('单元格地址无效');
        const formula = direct(cell, 'f')[0], value = direct(cell, 'v')[0], inline = direct(cell, 'is')[0];
        const type = cell.getAttribute('t') ?? 'n', raw = value?.textContent ?? '';
        let content: ExcelCellValue = { kind: 'empty' };
        if (formula) {
          let expression = formula.textContent;
          if (formula.getAttribute('t') === 'shared') {
            if (!/^\d+$/.test(formula.getAttribute('si') ?? '') || Array.from(formula.attributes)
              .some(attribute => attribute.namespaceURI || !['t', 'si', 'ref'].includes(attribute.name))) {
              throw new Error('共享公式属性无效');
            }
            // SheetJS expands each follower with Excel's relative/absolute reference rules.
            expression = worksheet?.[address]?.f ?? null;
            const master = shared.get(formula.getAttribute('si') ?? '');
            if (!master || !expression) throw new Error('共享公式定义缺失');
            // Its translator also shifts references inside quotes. Restore literals and quoted sheet names.
            const quotes = master.match(formulaQuotes) ?? [];
            let index = 0;
            expression = expression.replace(formulaQuotes, () => {
              if (index >= quotes.length) throw new Error('共享公式引号无效');
              return quotes[index++];
            });
            if (index !== quotes.length) throw new Error('共享公式引号无效');
          } else if (formula.attributes.length) throw new Error('此公式类型需要完整刷新');
          if (!expression?.trim()) throw new Error('单元格公式无效');
          content = { kind: 'formula', value: `=${expression}` };
        } else if (type === 's' || type === 'inlineStr' || type === 'str') {
          const text = type === 's' ? strings[Number(raw)] : inline;
          if (type !== 'str' && !text) throw new Error('文字单元格无效');
          // Unchanged rich text/phonetics must not block other cells; any change still requires full refresh.
          if (text && !plainText(text)) richText.set(address, JSON.stringify(children(text).map(canonical)));
          content = { kind: 'text', value: type === 'str' ? raw : textValue(text!) };
          if (content.value === '') content = { kind: 'empty' };
        } else if (type === 'b' && value) {
          if (raw !== '0' && raw !== '1') throw new Error('布尔值无效');
          content = { kind: 'boolean', value: raw === '1' };
        } else if (type === 'n' && value && raw !== '') {
          const number = Number(raw);
          if (!Number.isFinite(number)) throw new Error('数值无效');
          content = { kind: 'number', value: number };
        } else if (type !== 'n') throw new Error('此单元格类型需要完整刷新');
        cells.set(address, content);
        for (const item of [...direct(cell, 'f'), ...direct(cell, 'v'), ...direct(cell, 'is')]) cell.removeChild(item);
        cell.removeAttribute('t');
        // Retain all style/metadata shells, including styled empty cells.
        if (cell.attributes.length === 1 && cell.hasAttribute('r') && children(cell).length === 0) row.removeChild(cell);
      }
      if (row.attributes.length === 1 && row.hasAttribute('r') && children(row).length === 0) data.removeChild(row);
    }
  }
  for (const dimension of direct(root, 'dimension')) root.removeChild(dimension);
  return { structure: JSON.stringify([canonical(root), [...richText].sort()]), cells };
}
function packageStructure(name: string, bytes: Uint8Array) {
  const root = xml(bytes);
  if (name === '[Content_Types].xml' || name === 'xl/_rels/workbook.xml.rels') {
    for (const item of children(root)) {
      const type = item.getAttribute('ContentType') ?? item.getAttribute('Type') ?? '';
      if (/(?:\/(?:sharedStrings|calcChain)|\.(?:sharedStrings|calcChain)\+xml)$/.test(type)) root.removeChild(item);
    }
  }
  if (name === 'xl/workbook.xml') {
    for (const calculation of direct(root, 'calcPr')) {
      for (const attribute of ['calcId', 'fullCalcOnLoad', 'forceFullCalc', 'calcCompleted']) calculation.removeAttribute(attribute);
      if (!calculation.attributes.length && !children(calculation).length) root.removeChild(calculation);
    }
  }
  if (name === 'docProps/core.xml') {
    for (const item of children(root)) if (item.namespaceURI === 'http://purl.org/dc/terms/' && item.localName === 'modified') root.removeChild(item);
  }
  return canonical(root);
}
/** Only use native sync if EVERY changed package part is accounted for. */
export function excelSync(before: Uint8Array, after: Uint8Array): ExcelSync | undefined {
  try {
    const original = unzipSync(before), edited = unzipSync(after);
    const originalSheets = sheets(original), editedSheets = sheets(edited);
    if (JSON.stringify(originalSheets) !== JSON.stringify(editedSheets)) return undefined;
    const sheetPaths = new Set(originalSheets.map(sheet => sheet.path));
    for (const name of new Set([...Object.keys(original), ...Object.keys(edited)])) {
      if (sheetPaths.has(name) || name === 'xl/sharedStrings.xml') continue;
      if (name === 'xl/calcChain.xml' && !edited[name]) continue; // Excel rebuilds this derived dependency cache.
      const left = original[name], right = edited[name];
      if (!left || !right) return undefined;
      if (Buffer.from(left).equals(Buffer.from(right))) continue;
      if (!name.endsWith('.xml') && !name.endsWith('.rels')) return undefined;
      if (packageStructure(name, left) !== packageStructure(name, right)) return undefined;
    }
    const strings = (files: Record<string, Uint8Array>) => files['xl/sharedStrings.xml'] ? direct(xml(files['xl/sharedStrings.xml']), 'si') : [];
    const oldStrings = strings(original), newStrings = strings(edited);
    const oldBook = XLSX.read(before, { type: 'array', cellFormula: true, cellText: false, sheetStubs: true, xlfn: true });
    const newBook = XLSX.read(after, { type: 'array', cellFormula: true, cellText: false, sheetStubs: true, xlfn: true });
    const changes: ExcelSync['changes'] = [];
    for (const sheet of originalSheets) {
      const left = sheetContent(original[sheet.path], oldStrings, oldBook.Sheets[sheet.name]);
      const right = sheetContent(edited[sheet.path], newStrings, newBook.Sheets[sheet.name]);
      if (left.structure !== right.structure) return undefined;
      for (const address of new Set([...left.cells.keys(), ...right.cells.keys()])) {
        const before = left.cells.get(address) ?? { kind: 'empty' } as const;
        const after = right.cells.get(address) ?? { kind: 'empty' } as const;
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          if (modernFormula(before) || modernFormula(after)) return undefined;
          changes.push({ sheet: sheet.name, address, before, after });
        }
      }
    }
    return { changes };
  } catch { return undefined; } // Unsupported or malformed packages use the existing full refresh.
}
