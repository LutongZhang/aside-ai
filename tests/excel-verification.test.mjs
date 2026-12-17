import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { excelChecks, verifyExcel } = require('../dist-desktop/desktop/excel-verification.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
const inspection = value => ({ path: '/fixture.xlsx', saved: true, sheets: [
  { name: '汇总', range: '$B$4', values: [[value]], formulas: [['=SUM(1,2)']], charts: [] }
] });
test('xlwings values use range offsets and detect errors and wrong totals', () => {
  const checks = [{ sheet: '汇总', address: 'B4', expected: 3 }];
  assert.deepEqual(verifyExcel(inspection(3), checks).errors, []);
  const wrong = verifyExcel(inspection(0), checks);
  assert.equal(wrong.checks[0].passed, false); assert.match(wrong.errors[0], /实际 0/);
  assert.match(verifyExcel(inspection('#DIV/0!'), []).errors[0], /DIV/);
  assert.equal(verifyExcel(inspection(3.0000001), checks).errors.length, 0);
  const unsaved = inspection(3); unsaved.saved = false;
  assert.match(verifyExcel(unsaved, []).errors[0], /保存/);
});
test('Excel checks reject unexpected fields, invalid addresses and nonfinite tolerances', () => {
  assert.deepEqual(excelChecks(undefined), []);
  for (const input of [[{ sheet: '汇总', address: 'B4', expected: 3, path: '/other.xlsx' }],
    [{ sheet: '汇总', address: 'B0', expected: 3 }], [{ sheet: '汇总', address: 'B4', expected: 3, tolerance: -1 }]]) {
    assert.throws(() => excelChecks(input), /无效/);
  }
});
test('chart layout uses xlwings dimensions and warns about overlap on the same sheet', () => {
  const live = inspection(3), chart = { name: 'Chart 1', title: '柱形图', left: 0, top: 28, width: 454, height: 255 };
  live.sheets[0].charts = [chart, { ...chart, name: 'Chart 2', title: '饼图', top: 266 }];
  assert.match(verifyExcel(live, []).warnings[0], /柱形图.*饼图.*重叠/);
  live.sheets[0].charts[1].top = 300;
  assert.deepEqual(verifyExcel(live, []).warnings, []);
});
test('repeated Excel verification reads live values without disk patches, locks or end-of-turn refresh', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-excel-live-'));
  const store = new Store(directory); await store.load();
  const file = { path: join(directory, 'book.xlsx'), format: 'xlsx', app: 'Excel', bundleId: 'com.microsoft.Excel', capturedAt: 1,
    selection: { kind: 'excel', label: '汇总!B4', sheet: '汇总', ranges: ['$B$4'] } };
  // The disk file is deliberately not an Office package. Live values come from xlwings.
  await writeFile(file.path, 'disk is not the workbook context');
  let value = 6, inspected = 0, fail = false;
  const bridge = { status: {},
    fileContext: async () => assert.fail('Excel capture must not save or snapshot the workbook'),
    refreshFile: async () => assert.fail('Excel must not refresh or replay disk edits'),
    inspectWorkbook: async () => {
      inspected++;
      if (fail) throw new Error('工作簿已关闭');
      return { ...inspection(value), path: file.path };
    } };
  const service = new Service(store, bridge);
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const conversation = await service.createSystemDiscussion({ id: 'excel', app: 'Excel', bundleId: file.bundleId, adapter: 'excel',
      text: '', document: file.path, label: file.selection.label, capturedAt: 1, writable: false, file });
    await service.send({ id: conversation.id, text: 'WAIT' });
    assert.equal(service.writing.size, 0);
    const task = service.busy.get(conversation.id);
    assert.equal(task.fingerprint, undefined); assert.equal(task.namespaces, undefined);
    assert.equal((await service.excelTool(conversation.id, { checks: [{ sheet: '汇总', address: 'B4', expected: 6 }] })).success, true);
    value = 9;
    const response = await service.excelTool(conversation.id, { checks: [{ sheet: '汇总', address: 'B4', expected: 9 }] });
    assert.equal(response.success, true);
    assert.equal(JSON.parse(response.contentItems[0].text).inspection.sheets[0].values[0][0], 9);
    fail = true;
    await assert.rejects(service.excelTool(conversation.id, {}), /工作簿已关闭/);
    fail = false;
    assert.equal((await service.excelTool(conversation.id, {})).success, true);
    await service.end(conversation, 'completed');
    assert.equal(inspected, 4);
    assert.equal(task.fileEdit, undefined);
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
});
