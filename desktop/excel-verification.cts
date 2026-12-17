import * as XLSX from 'xlsx';
import type { ExcelInspection } from '../shared/system.js';

export type ExcelCheck = { sheet: string; address: string; expected: string | number | boolean; tolerance?: number };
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
function cellValue(inspection: ExcelInspection, sheet: string, address: string) {
  const ws = inspection.sheets.find(item => item.name === sheet);
  if (!ws) return undefined;
  const bounds = XLSX.utils.decode_range(ws.range.replaceAll('$', '')), cell = XLSX.utils.decode_cell(address);
  if (cell.r < bounds.s.r || cell.c < bounds.s.c || cell.r > bounds.e.r || cell.c > bounds.e.c) return undefined;
  return ws.values instanceof Array ? ws.values[cell.r - bounds.s.r]?.[cell.c - bounds.s.c] : ws.values;
}
export function verifyExcel(inspection: ExcelInspection, checks: ExcelCheck[]) {
  const errors: string[] = [], warnings: string[] = [];
  if (!inspection.saved) errors.push('Excel 未确认保存工作簿');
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
    const actual = cellValue(inspection, check.sheet, check.address);
    const passed = typeof actual === 'number' && typeof check.expected === 'number'
      ? Math.abs(actual - check.expected) <= (check.tolerance ?? 0.000001) : actual === check.expected;
    if (!passed) errors.push(`${check.sheet}!${check.address}: 预期 ${check.expected}，Excel 实际 ${actual ?? '未返回值'}`);
    return { ...check, actual, passed };
  });
  return { errors, warnings, checks: results };
}
