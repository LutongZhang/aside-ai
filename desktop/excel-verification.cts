import { DOMParser } from '@xmldom/xmldom';
import { strFromU8, unzipSync } from 'fflate';
import * as XLSX from 'xlsx';
import type { ExcelInspection } from '../shared/system.js';

export type ExcelCheck = { sheet: string; address: string; expected: string | number | boolean; tolerance?: number };
const readXML = (bytes: Uint8Array) => new DOMParser({ onError: (level, message) => {
  if (level !== 'warning') throw new Error(message);
} }).parseFromString(strFromU8(bytes), 'application/xml');
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const literals = /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\]/g;

/** LET's OOXML declaration names must be qualified; reject before Excel can repair/drop them. */
function letIssues(formula: string) {
  const issues: string[] = [], visible = formula.replace(literals, match => ' '.repeat(match.length));
  for (const match of visible.matchAll(/(?<![A-Za-z0-9_.])(?:_xlfn\.)?LET\s*\(/gi)) {
    const args: string[] = [];
    let start = match.index! + match[0].length, depth = 0, braces = 0;
    for (let i = start; i < visible.length; i++) {
      const token = visible[i];
      if (token === '(') depth++;
      if (token === '{') braces++;
      if (token === '}') braces--;
      if (token === ')' && depth === 0) { args.push(formula.slice(start, i).trim()); break; }
      if (token === ')') depth--;
      if (token === ',' && depth === 0 && braces === 0) { args.push(formula.slice(start, i).trim()); start = i + 1; }
    }
    for (let i = 0; i < args.length - 1; i += 2) {
      if (!/^_xlpm\.[A-Za-z_\\][A-Za-z0-9_.\\]*$/i.test(args[i])) {
        issues.push(`LET 局部变量 ${args[i]} 缺少正确的 _xlpm. 声明/引用；请修正 OOXML 后重试，尚未交给 Excel 打开`);
      }
    }
  }
  return issues;
}
export function excelPackage(bytes: Buffer, before?: Buffer) {
  const files = unzipSync(bytes), previous = before ? unzipSync(before) : {};
  const formulas: { sheet: string; address: string; formula: string }[] = [];
  const errors: string[] = [], warnings: string[] = [];
  const book = XLSX.read(bytes, { type: 'buffer', cellFormula: true });
  for (const sheet of book.SheetNames) {
    for (const [address, cell] of Object.entries(book.Sheets[sheet])) {
      if (!address.startsWith('!') && cell.f !== undefined) formulas.push({ sheet, address, formula: cell.f });
    }
  }
  for (const [path, content] of Object.entries(files)) {
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(path)) {
      const root = readXML(content);
      for (const f of Array.from(root.getElementsByTagNameNS(spreadsheet, 'f'))) {
        for (const issue of letIssues(f.textContent ?? '')) errors.push(`${path}: ${issue}`);
      }
    }
    if (/^xl\/charts\/chart\d+\.xml$/.test(path) && (!previous[path] || !Buffer.from(content).equals(Buffer.from(previous[path])))) {
      const root = readXML(content);
      for (const tag of ['catAx', 'valAx', 'dateAx']) {
        for (const axis of Array.from(root.getElementsByTagNameNS(chartNS, tag))) {
          const deleted = axis.getElementsByTagNameNS(chartNS, 'delete')[0]?.getAttribute('val');
          const labels = axis.getElementsByTagNameNS(chartNS, 'tickLblPos')[0]?.getAttribute('val');
          if (deleted === '1' || deleted === 'true' || labels === 'none') warnings.push(`${path}: ${tag} 隐藏了坐标轴或刻度标签；除非用户明确要求隐藏，请设置 delete=0、tickLblPos=nextTo 并复验`);
        }
      }
    }
  }
  return { formulas, errors, warnings };
}
export function excelChecks(input: unknown): ExcelCheck[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error('checks 必须是数组');
  for (const check of input) {
    if (!check || typeof check !== 'object' || Array.isArray(check) ||
      Object.keys(check).some(key => !['sheet', 'address', 'expected', 'tolerance'].includes(key)) ||
      typeof check.sheet !== 'string' || !check.sheet || !/^[A-Z]{1,3}[1-9]\d*$/.test(check.address) ||
      !['number', 'string', 'boolean'].includes(typeof check.expected) ||
      typeof check.expected === 'number' && !Number.isFinite(check.expected) ||
      check.tolerance !== undefined && (typeof check.tolerance !== 'number' || !Number.isFinite(check.tolerance) || check.tolerance < 0)) throw new Error('Excel 数值校验参数无效');
  }
  return input;
}
function cellValue(inspection: ExcelInspection, sheet: string, address: string, key: 'values' | 'formulas') {
  const ws = inspection.sheets.find(item => item.name === sheet);
  if (!ws) return undefined;
  const bounds = XLSX.utils.decode_range(ws.range.replaceAll('$', '')), cell = XLSX.utils.decode_cell(address);
  if (cell.r < bounds.s.r || cell.c < bounds.s.c || cell.r > bounds.e.r || cell.c > bounds.e.c) return undefined;
  const values = ws[key];
  if (!Array.isArray(values)) return cell.r === bounds.s.r && cell.c === bounds.s.c ? values : undefined;
  return values[cell.r - bounds.s.r]?.[cell.c - bounds.s.c];
}
export function verifyExcel(inspection: ExcelInspection, expectedFormulas: ReturnType<typeof excelPackage>['formulas'], checks: ExcelCheck[]) {
  const errors: string[] = [], warnings: string[] = [];
  for (const cell of expectedFormulas) {
    const actual = cellValue(inspection, cell.sheet, cell.address, 'formulas');
    if (typeof actual !== 'string' || !actual.startsWith('=')) errors.push(`${cell.sheet}!${cell.address}: Excel 未保留预期公式，可能在打开时修复了文件`);
  }
  for (const ws of inspection.sheets) {
    for (const [index, first] of ws.charts.entries()) {
      for (const second of ws.charts.slice(index + 1)) {
        if (first.left < second.left + second.width && second.left < first.left + first.width &&
            first.top < second.top + second.height && second.top < first.top + first.height) {
          warnings.push(`${ws.name}: 图表“${first.title || first.name}”与“${second.title || second.name}”重叠，请按真实位置尺寸检查布局`);
        }
      }
    }
    const bounds = XLSX.utils.decode_range(ws.range.replaceAll('$', ''));
    const rows = Array.isArray(ws.values) ? ws.values : [[ws.values]];
    for (const [r, row] of rows.entries()) {
      for (const [c, value] of (Array.isArray(row) ? row : [row]).entries()) {
        if (typeof value === 'string' && /^#(?:REF!|DIV\/0!|VALUE!|N\/A|NAME\?|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA|BUSY!|CONNECT!|BLOCKED!|UNKNOWN!|FIELD!)/.test(value)) {
          errors.push(`${ws.name}!${XLSX.utils.encode_cell({ r: bounds.s.r + r, c: bounds.s.c + c })}: ${value}`);
        }
      }
    }
  }
  const results = checks.map(check => {
    const actual = cellValue(inspection, check.sheet, check.address, 'values');
    const passed = typeof actual === 'number' && typeof check.expected === 'number'
      ? Math.abs(actual - check.expected) <= (check.tolerance ?? 0.000001) : actual === check.expected;
    if (!passed) errors.push(`${check.sheet}!${check.address}: 预期 ${check.expected}，Excel 实际 ${actual ?? '未返回值'}`);
    return { ...check, actual, passed };
  });
  return { errors, warnings, checks: results };
}
