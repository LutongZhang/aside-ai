import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
const require = createRequire(import.meta.url);
const XLSX = require('xlsx');
const { excelSync } = require('../dist-desktop/desktop/excel-sync.cjs');
function workbook() {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['名称', '值'], ['旧值', 12], ['保留', true]]), '数据');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['完整上下文'], [42]]), '说明');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
}
function edit(bytes, replacements) {
  const files = unzipSync(bytes);
  for (const [name, change] of Object.entries(replacements)) {
    if (change === null) delete files[name];
    else files[name] = strToU8(change(strFromU8(files[name] ?? new Uint8Array())));
  }
  return zipSync(files);
}
test('cell sync extracts fill, clear, typed values and formulas while preserving the second sheet', () => {
  const before = workbook();
  const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source
    .replace('<c r="A2" t="str"><v>旧值</v></c>', '<c r="A2" t="inlineStr"><is><t>新值</t></is></c>')
    .replace('<c r="B2"><v>12</v></c>', '<c r="B2"><f>SUM(1,2)</f><v>3</v></c>')
    .replace('<c r="A3" t="str"><v>保留</v></c>', '')
    .replace('<c r="B3" t="b"><v>1</v></c>', '<c r="B3"><v>1.25</v></c>')
    .replace('</sheetData>', '<row r="4"><c r="A4" t="b"><v>0</v></c></row></sheetData>') });
  assert.deepEqual(excelSync(before, after)?.changes, [
    { sheet: '数据', address: 'A2', before: { kind: 'text', value: '旧值' }, after: { kind: 'text', value: '新值' } },
    { sheet: '数据', address: 'B2', before: { kind: 'number', value: 12 }, after: { kind: 'formula', value: '=SUM(1,2)' } },
    { sheet: '数据', address: 'A3', before: { kind: 'text', value: '保留' }, after: { kind: 'empty' } },
    { sheet: '数据', address: 'B3', before: { kind: 'boolean', value: true }, after: { kind: 'number', value: 1.25 } },
    { sheet: '数据', address: 'A4', before: { kind: 'empty' }, after: { kind: 'boolean', value: false } }
  ]);
});
test('shared strings and inline strings resolve to the same text; cached formula results are not writes', () => {
  const initial = workbook();
  const before = edit(initial, {
    'xl/worksheets/sheet1.xml': source => source.replace('<c r="A2" t="str"><v>旧值</v></c>', '<c r="A2" t="s"><v>0</v></c>')
      .replace('<c r="B2"><v>12</v></c>', '<c r="B2"><f>1+2</f><v>3</v></c>'),
    'xl/sharedStrings.xml': () => '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>旧值</t></si></sst>'
  });
  const after = edit(before, {
    'xl/worksheets/sheet1.xml': source => source.replace('<c r="A2" t="s"><v>0</v></c>', '<c r="A2" t="inlineStr"><is><t>旧值</t></is></c>').replace('<v>3</v>', '<v>99</v>'),
    'xl/sharedStrings.xml': null
  });
  assert.deepEqual(excelSync(before, after), { changes: [] });
});
test('changed modern formulas use OOXML refresh while unchanged formulas and literal names allow native cell edits', () => {
  const before = workbook();
  for (const formula of ['_xlfn.XLOOKUP(A2,A1:A3,B1:B3)', 'SUM(_xlfn._xlws.FILTER(A1:A3,B1:B3=1))',
    '_xlfn.LET(_xlpm.x,A1:A3,SUM(_xlpm.x))', 'SUM(_xlfn.UNIQUE(A1:A3))', 'LET(x,A1:A3,SUM(x))']) {
    const modern = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('<v>12</v>', `<f>${formula}</f>`) });
    assert.equal(excelSync(before, modern), undefined);
    assert.equal(excelSync(modern, before), undefined);
    const input = edit(modern, { 'xl/worksheets/sheet1.xml': source => source.replace('旧值', '新值') });
    assert.equal(excelSync(modern, input)?.changes.length, 1);
  }
  const literal = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('<v>12</v>', '<f>IF(A2="LET(","_xlfn.XLOOKUP",0)</f>') });
  assert.equal(excelSync(before, literal)?.changes.length, 1);
});
function sharedWorkbook() {
  return edit(workbook(), {
    'xl/worksheets/sheet1.xml': source => source
      .replace('<c r="B2"><v>12</v></c>',
        '<c r="B2"><f t="shared" si="0" ref="B2:C4">SUM(A2,$A$1,A$1,$A2,\'说明\'!A2,"A2")</f><v>12</v></c><c r="C2"><f t="shared" si="0"/></c>')
      .replace('<c r="B3" t="b"><v>1</v></c>',
        '<c r="B3"><f t="shared" si="0"/></c><c r="C3"><f t="shared" si="0"/></c>')
      .replace('</sheetData>', '<row r="4"><c r="B4"><f t="shared" si="0"/></c><c r="C4"><f t="shared" si="0"/></c></row></sheetData>')
  });
}
test('unchanged shared formulas do not block ordinary cell edits', () => {
  const before = sharedWorkbook();
  const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('旧值', '新值') });
  assert.deepEqual(excelSync(before, after)?.changes, [
    { sheet: '数据', address: 'A2', before: { kind: 'text', value: '旧值' }, after: { kind: 'text', value: '新值' } }
  ]);
});
test('shared anchors expand every follower with mixed references, sheet references and literal strings', () => {
  const before = sharedWorkbook();
  const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('"A2")</f>', '"A2")*2</f>') });
  const changes = excelSync(before, after)?.changes;
  assert.equal(changes?.length, 6);
  for (const [address, expression] of Object.entries({
    B2: 'SUM(A2,$A$1,A$1,$A2,\'说明\'!A2,"A2")',
    C2: 'SUM(B2,$A$1,B$1,$A2,\'说明\'!B2,"A2")',
    B3: 'SUM(A3,$A$1,A$1,$A3,\'说明\'!A3,"A2")',
    C3: 'SUM(B3,$A$1,B$1,$A3,\'说明\'!B3,"A2")',
    B4: 'SUM(A4,$A$1,A$1,$A4,\'说明\'!A4,"A2")',
    C4: 'SUM(B4,$A$1,B$1,$A4,\'说明\'!B4,"A2")'
  })) assert.deepEqual(changes.find(item => item.address === address), {
    sheet: '数据', address, before: { kind: 'formula', value: `=${expression}` }, after: { kind: 'formula', value: `=${expression}*2` }
  });
});
test('shared formulas and equivalent individual formulas compare by their expressions', () => {
  const before = sharedWorkbook(), sheet = XLSX.read(before, { sheetStubs: true }).Sheets['数据'];
  const expanded = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace(
    /(<c r="([BC][2-4])">)<f t="shared"[^>]*(?:\/>|>[^<]*<\/f>)/g,
    (_match, cell, address) => `${cell}<f>${sheet[address].f.replace(/"[A-Z]\d"/g, '"A2"')}</f>`
  ) });
  assert.deepEqual(excelSync(before, expanded), { changes: [] });
  const after = edit(expanded, { 'xl/worksheets/sheet1.xml': source => source.replace('"A2")</f>', '"A2")*2</f>') });
  assert.equal(excelSync(before, after)?.changes.length, 1);
  assert.equal(excelSync(after, before)?.changes.length, 1);
});
test('shared formulas preserve escaped literals and cell-like quoted sheet names', () => {
  const before = edit(sharedWorkbook(), {
    'xl/worksheets/sheet1.xml': source => source.replace("'说明'!A2", "'A1'!A2").replace('"A2")', '"A2 ""B3""")')
  });
  const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('"")</f>', '"")*2</f>') });
  const change = excelSync(before, after)?.changes.find(item => item.address === 'C3');
  assert.equal(change?.before.value, '=SUM(B3,$A$1,B$1,$A3,\'A1\'!B3,"A2 ""B3""")');
  assert.equal(change?.after.value, '=SUM(B3,$A$1,B$1,$A3,\'A1\'!B3,"A2 ""B3""")*2');
});
test('missing shared anchors and unsupported formula metadata use full refresh', () => {
  const before = sharedWorkbook();
  for (const change of [
    source => source.replace(/<f t="shared" si="0" ref="B2:C4">[^<]*<\/f>/, '<f t="shared" si="0"/>'),
    source => source.replace('si="0" ref=', 'si="invalid" ref='),
    source => source.replace('t="shared" si="0" ref=', 't="shared" ca="1" si="0" ref='),
    source => source.replace('t="shared" si="0" ref=', 't="array" si="0" ref='),
    source => source.replace('SUM(A2,', 'SUM(A:A,'),
    source => source.replace('SUM(A2,', 'SUM(2:3,'),
    source => source.replace('SUM(A2,', 'SUM(Table1[A2],'),
    source => source.replace("'说明'!A2", 'A1!A2'),
    source => source.replace('SUM(A2,', 'SUM(a2,')
  ]) assert.equal(excelSync(before, edit(before, { 'xl/worksheets/sheet1.xml': change })), undefined);
});
test('unchanged rich text and Excel phonetic metadata do not block shared formula edits', () => {
  for (const text of ['<t>旧值</t><phoneticPr fontId="1" type="noConversion"/>', '<r><rPr><b/></rPr><t>旧值</t></r>']) {
    const before = edit(sharedWorkbook(), {
      'xl/worksheets/sheet1.xml': source => source.replace('<c r="A2" t="str"><v>旧值</v></c>', `<c r="A2" t="inlineStr"><is>${text}</is></c>`)
    });
    const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('"A2")</f>', '"A2")*2</f>') });
    assert.equal(excelSync(before, after)?.changes.length, 6);
    assert.equal(excelSync(before, edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('旧值', '新值') })), undefined);
    assert.equal(excelSync(before, edit(before, {
      'xl/worksheets/sheet1.xml': source => source.replace(`<is>${text}</is>`, '<is><t>旧值</t></is>')
    })), undefined);
  }
});
test('style, layout, workbook, chart and unaccounted package edits always use full refresh', () => {
  const before = workbook();
  for (const changes of [
    { 'xl/worksheets/sheet1.xml': source => source.replace('r="A2"', 'r="A2" s="1"') },
    { 'xl/worksheets/sheet1.xml': source => source.replace('<row r="2">', '<row r="2" ht="30" customHeight="1">') },
    { 'xl/worksheets/sheet1.xml': source => source.replace('</worksheet>', '<mergeCells><mergeCell ref="A2:B2"/></mergeCells></worksheet>') },
    { 'xl/workbook.xml': source => source.replace('name="说明"', 'name="另一个名字"') },
    { 'xl/styles.xml': source => source.replace('Calibri', 'Arial') },
    { 'xl/drawings/drawing1.xml': () => '<drawing />' },
    { 'xl/worksheets/sheet1.xml': source => source.replace('<v>12</v>', '<f t="array" ref="B2:B3">1+2</f>') }
  ]) assert.equal(excelSync(before, edit(before, changes)), undefined);
  assert.equal(excelSync(before, Buffer.from('not an Office package')), undefined);
});
test('serializer indentation, namespace prefixes and derived dimension changes do not force a reload', () => {
  const before = workbook();
  const after = edit(before, { 'xl/worksheets/sheet1.xml': source => source.replace('ref="A1:B3"', 'ref="A1:Z30"')
    .replace(/(<\/?)([A-Za-z]\w*)(?=[\s/>])/g, '$1s:$2')
    .replace('xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', 'xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
    .replace(/></g, '>\n<') });
  assert.deepEqual(excelSync(before, after), { changes: [] });
});
