import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import type { ExcelInspection, SystemFileContext } from '../shared/system.js';

const exec = promisify(execFile);
const directory = join(__dirname, '../excel').replace(/app\.asar([/\\])/, 'app.asar.unpacked$1');
export const excelPython = join(directory, 'python/bin/aside-python');

export async function inspectExcel(target: SystemFileContext): Promise<ExcelInspection> {
  const { stdout } = await exec(excelPython, [join(directory, 'workbook_inspection.py'), target.path], {
    timeout: 180000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' }
  });
  return JSON.parse(stdout);
}
