import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { excelPackage, excelChecks, verifyExcel } = require('../dist-desktop/desktop/excel-verification.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
function workbook(formula = 'SUM(1,2)') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, { B4: { t: 'n', f: formula }, '!ref': 'B4:B4' }, '汇总');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
const inspection = value => ({ path: '/fixture.xlsx', saved: true, sheets: [
  { name: '汇总', range: '$B$4', values: value, formulas: '=SUM(1,2)', charts: [] }
] });
test('invalid LET names are rejected before native open; strings and nested LET are parsed separately', () => {
  assert.match(excelPackage(workbook('_xlfn.LET(x,A1,SUM(x))')).errors[0], /_xlpm/);
  assert.deepEqual(excelPackage(workbook('_xlfn.LET(_xlpm.x,A1,SUM(_xlpm.x))')).errors, []);
  assert.deepEqual(excelPackage(workbook('IF(A1="LET(x,a,b)","_xlpm.x",0)')).errors, []);
  assert.match(excelPackage(workbook('_xlfn.LET(_xlpm.x,_xlfn.LET(y,A1,y),_xlpm.x)')).errors[0], /变量 y/);
});
test('chart warnings apply to changed axes, including hidden labels, while preserving existing charts', () => {
  const files = unzipSync(workbook());
  const chart = '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:tickLblPos val="none"/></c:valAx></c:chartSpace>';
  files['xl/charts/chart1.xml'] = strToU8(chart);
  const bytes = zipSync(files);
  assert.equal(excelPackage(bytes).warnings.length, 2);
  assert.equal(excelPackage(bytes, bytes).warnings.length, 0);
  files['xl/charts/chart1.xml'] = strToU8(chart.replace('val="1"', 'val="0"').replace('val="none"', 'val="nextTo"'));
  assert.equal(excelPackage(zipSync(files), bytes).warnings.length, 0);
});
test('native results use used-range offsets, detect formula loss, errors and silently wrong zero totals', () => {
  const formulas = excelPackage(workbook()).formulas;
  assert.deepEqual(verifyExcel(inspection(3), formulas, [{ sheet: '汇总', address: 'B4', expected: 3 }]).errors, []);
  const wrong = verifyExcel(inspection(0), formulas, [{ sheet: '汇总', address: 'B4', expected: 3 }]);
  assert.equal(wrong.checks[0].passed, false); assert.match(wrong.errors[0], /实际 0/);
  assert.match(verifyExcel(inspection('#DIV/0!'), formulas, []).errors[0], /DIV/);
  const lost = inspection(3); lost.sheets[0].formulas = 3;
  assert.match(verifyExcel(lost, formulas, []).errors[0], /未保留/);
  assert.equal(verifyExcel(inspection(3.0000001), formulas, [{ sheet: '汇总', address: 'B4', expected: 3 }]).errors.length, 0);
});
test('Excel checks reject unexpected fields, invalid addresses and nonfinite tolerances', () => {
  assert.deepEqual(excelChecks(undefined), []);
  for (const input of [[{ sheet: '汇总', address: 'B4', expected: 3, path: '/other.xlsx' }],
    [{ sheet: '汇总', address: 'B0', expected: 3 }], [{ sheet: '汇总', address: 'B4', expected: 3, tolerance: -1 }]]) {
    assert.throws(() => excelChecks(input), /无效/);
  }
});
test('chart layout uses native dimensions and warns about overlap within the same worksheet', () => {
  const native = inspection(3), chart = { name: 'Chart 1', title: '柱形图', left: 0, top: 28, width: 454, height: 255 };
  native.sheets[0].charts = [chart, { ...chart, name: 'Chart 2', title: '饼图', top: 266 }];
  assert.match(verifyExcel(native, [], []).warnings[0], /柱形图.*饼图.*重叠/);
  native.sheets[0].charts[1].top = 300;
  assert.deepEqual(verifyExcel(native, [], []).warnings, []);
});
test('two native verifications in one turn advance the patch baseline and completion never replays writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-excel-check-'));
  const store = new Store(directory); await store.load();
  const file = { path: join(directory, 'book.xlsx'), format: 'xlsx', app: 'Excel', bundleId: 'com.microsoft.Excel', capturedAt: 1,
    selection: { kind: 'excel', label: '汇总!B4', sheet: '汇总', ranges: ['$B$4'] } };
  await writeFile(file.path, workbook());
  const patches = [];
  const bridge = { status: {}, fileContext: async () => structuredClone(file),
    refreshFile: async (_file, _retry, sync) => { patches.push(sync); return { status: 'refreshed', method: 'inPlace' }; },
    inspectWorkbook: async () => {
      const current = XLSX.read(await readFile(file.path), { type: 'buffer' }).Sheets['汇总'].B4;
      const result = inspection(current.f === 'SUM(1,2)*2' ? 6 : 9);
      result.sheets[0].formulas = '=' + current.f;
      return result;
    } };
  const service = new Service(store, bridge);
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const conversation = await service.createSystemDiscussion({ id: 'excel', app: 'Excel', bundleId: file.bundleId, adapter: 'excel',
      text: '', document: file.path, label: file.selection.label, capturedAt: 1, writable: false, file });
    await service.send({ id: conversation.id, text: 'WAIT' });
    await writeFile(file.path, workbook('SUM(1,2)*2'));
    assert.equal((await service.excelTool(conversation.id, { checks: [{ sheet: '汇总', address: 'B4', expected: 6 }] })).success, true);
    await writeFile(file.path, workbook('SUM(1,2)*3'));
    const response = await service.excelTool(conversation.id, { checks: [{ sheet: '汇总', address: 'B4', expected: 9 }] });
    assert.equal(response.success, true);
    assert.equal(patches.length, 2);
    assert.equal(patches[1].changes[0].before.value, '=SUM(1,2)*2');
    const task = service.busy.get(conversation.id);
    await service.end(conversation, 'completed');
    assert.equal(patches.length, 2);
    assert.equal(task.fileEdit.method, 'inPlace');
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
});
test('pending native conflicts do not trigger inspection or advance the workbook baseline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-excel-conflict-'));
  const store = new Store(directory); await store.load();
  const file = { path: join(directory, 'book.xlsx'), format: 'xlsx', app: 'Excel', bundleId: 'com.microsoft.Excel', capturedAt: 1,
    selection: { kind: 'excel', label: '汇总!B4', sheet: '汇总', ranges: ['$B$4'] } };
  await writeFile(file.path, workbook());
  let inspected = 0;
  const bridge = { status: {}, fileContext: async () => structuredClone(file),
    refreshFile: async () => ({ status: 'pending', error: '目标发生变化' }), inspectWorkbook: async () => { inspected++; return inspection(3); } };
  const service = new Service(store, bridge);
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const conversation = await service.createSystemDiscussion({ id: 'excel', app: 'Excel', bundleId: file.bundleId, adapter: 'excel',
      text: '', document: file.path, label: file.selection.label, capturedAt: 1, writable: false, file });
    await service.send({ id: conversation.id, text: 'WAIT' });
    const task = service.busy.get(conversation.id), before = task.excelBefore;
    await writeFile(file.path, workbook('SUM(1,2)*2'));
    await assert.rejects(service.excelTool(conversation.id, {}), /目标发生变化/);
    assert.equal(inspected, 0); assert.deepEqual(task.excelBefore, before);
    await service.end(conversation, 'interrupted');
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
});
