import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import XLSX from 'xlsx';
const require = createRequire(import.meta.url);
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
const fixture = resolve('tests/fake-codex.mjs');

async function withDocument(kind, run) {
  const directory = await mkdtemp(join(tmpdir(), 'aside-document-test-'));
  const store = new Store(join(directory, 'state'));
  await store.load();
  const service = new Service(store);
  const workspace = await service.addWorkspace(directory);
  const file = join(directory, `example.${kind}`);
  if (kind === 'xlsx') {
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['Item', 'Value'], ['A', 10], ['B', 20], ['Total']]);
    sheet.B4 = { f: 'SUM(B2:B3)', t: 'n', v: 30 };
    sheet['!ref'] = 'A1:B4';
    XLSX.utils.book_append_sheet(book, sheet, 'Data');
    const other = XLSX.utils.aoa_to_sheet([['Other', 8]]);
    other.B2 = { f: 'Data!B4*2', t: 'n', v: 60 }; other['!ref'] = 'A1:B2';
    XLSX.utils.book_append_sheet(book, other, 'Other');
    const files = unzipSync(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
    files['xl/charts/chart1.xml'] = strToU8('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Budget</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>');
    files['xl/media/image1.png'] = new Uint8Array([137, 80, 78, 71]);
    await writeFile(file, zipSync(files));
  } else if (kind === 'csv') await writeFile(file, '\uFEFFName,Value\r\n"Hello, world",10\r\nOther,20\r\n');
  else await writeFile(file, '<!doctype html><html><head><style>body{color:#234}</style></head><body><main><section id="intro"><h1>Title</h1><p>First</p></section><section id="detail"><p>Second</p></section></main></body></html>');
  try {
    const conversation = await service.openDocument(workspace.id, file);
    const view = await service.documents.view(conversation.documentId);
    await run({ directory, service, store, workspace, file, conversation, view });
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
}
function range(view, range, index = 0) { return { kind: 'range', sheetId: view.sheets[index].id, range }; }
async function target(service, view, selection) { return service.documents.target(view.document.id, view.revision, selection); }
async function propose(service, comment, replacement, mode = 'read') {
  await service.send({ id: comment.id, text: 'DOC:' + replacement, mode });
  while (comment.activeTurn) await once(service, 'event');
  assert.equal(comment.error, undefined);
  return comment.messages.at(-1).documentProposal;
}

test('XLSX import stays read-only and shows all sheets, formulas and chart data', () => withDocument('xlsx', async ({ service, file, view, conversation }) => {
  const before = await readFile(file);
  assert.equal(view.sheets.length, 2);
  assert.equal(view.sheets[0].cells.find(cell => cell.address === 'B4').formula, 'SUM(B2:B3)');
  assert.deepEqual(view.charts[0].values, [10, 20]);
  assert.equal(view.charts[0].title, 'Budget');
  const reopened = await service.openDocument(conversation.workspaceId, file);
  assert.equal(reopened.id, conversation.id);
  assert.equal(service.store.state.documents.length, 1);
  assert.deepEqual(await readFile(file), before);
}));
test('XLSX cell apply recalculates cross-sheet formulas and chart caches, preserves resources', () => withDocument('xlsx', async ({ service, file, view }) => {
  const before = unzipSync(await readFile(file));
  const selection = await target(service, view, range(view, 'B2'));
  const after = await service.documents.apply(selection, '{"cells":[{"address":"B2","value":15}]}');
  const book = XLSX.read(await readFile(file));
  assert.equal(book.Sheets.Data.B4.v, 35);
  assert.equal(book.Sheets.Other.B2.v, 70);
  assert.equal(book.Sheets.Data.B4.f, 'SUM(B2:B3)');
  assert.deepEqual(after.charts[0].values, [15, 20]);
  const output = unzipSync(await readFile(file));
  for (const path of ['xl/styles.xml', 'xl/media/image1.png']) assert.deepEqual(output[path], before[path]);
  assert.equal(after.revision, 2);
}));
test('independent spreadsheet proposals merge into latest revision without losing other changes', () => withDocument('xlsx', async ({ service, view, file }) => {
  const a = await target(service, view, range(view, 'A2'));
  const b = await target(service, view, range(view, 'A3'));
  await service.documents.apply(a, '{"cells":[{"address":"A2","value":"Changed A"}]}');
  await service.documents.apply(b, '{"cells":[{"address":"A3","value":"Changed B"}]}');
  const book = XLSX.read(await readFile(file));
  assert.equal(book.Sheets.Data.A2.v, 'Changed A'); assert.equal(book.Sheets.Data.A3.v, 'Changed B');
}));
test('overlap and formula dependency changes reject stale spreadsheet proposals', () => withDocument('xlsx', async ({ service, view, file }) => {
  const a = await target(service, view, range(view, 'B2'));
  const formula = await target(service, view, range(view, 'B4'));
  await service.documents.apply(a, '{"cells":[{"address":"B2","value":15}]}');
  const before = await readFile(file);
  await assert.rejects(service.documents.apply(a, '{"cells":[{"address":"B2","value":99}]}'), /选区已被/);
  await assert.rejects(service.documents.apply(formula, '{"cells":[{"address":"B4","formula":"B2+B3+1"}]}'), /依赖/);
  assert.deepEqual(await readFile(file), before);
}));
test('new formula references are checked against the proposal base revision', () => withDocument('xlsx', async ({ service, view, file }) => {
  const a = await target(service, view, range(view, 'A2'));
  const other = await target(service, view, range(view, 'B1', 1));
  await service.documents.apply(other, '{"cells":[{"address":"B1","value":50}]}');
  const before = await readFile(file);
  await assert.rejects(service.documents.apply(a, '{"cells":[{"address":"A2","formula":"Other!B1+1"}]}'), /新公式依赖/);
  assert.deepEqual(await readFile(file), before);
}));
test('out-of-range changes, bad references, cycles and unsupported formulas preserve the source', () => withDocument('xlsx', async ({ service, view, file }) => {
  const selection = await target(service, view, range(view, 'B2'));
  const before = await readFile(file);
  for (const replacement of [
    '{"cells":[{"address":"A1","value":1}]}',
    '{"cells":[{"address":"B2","formula":"Missing!A1"}]}',
    '{"cells":[{"address":"B2","formula":"B4"}]}',
    '{"cells":[{"address":"B2","formula":"UNSUPPORTED(1)"}]}',
    '{"cells":[{"address":"B2","formula":"SUM(A:A)"}]}'
  ]) {
    await assert.rejects(service.documents.apply(selection, replacement));
    assert.deepEqual(await readFile(file), before);
  }
}));
test('CSV quoting and Unicode survive edits, formulas are refused', () => withDocument('csv', async ({ service, view, file }) => {
  const selection = await target(service, view, range(view, 'A2:B2'));
  await assert.rejects(service.documents.apply(selection, '{"cells":[{"address":"B2","formula":"1+2"}]}'), /CSV/);
  await service.documents.apply(selection, '{"cells":[{"address":"A2","value":"你好, \\"世界\\""},{"address":"B2","value":12}]}');
  const result = XLSX.read(await readFile(file));
  assert.equal(result.Sheets.Sheet1.A2.v, '你好, "世界"');
  assert.equal(result.Sheets.Sheet1.B2.v, 12);
}));
test('HTML disjoint blocks preserve stable ids across edits and original reference versions', () => withDocument('html', async ({ service, view, file, conversation }) => {
  const a = view.blocks.find(block => block.title.startsWith('#intro'));
  const b = view.blocks.find(block => block.title.startsWith('#detail'));
  const comment = await service.createDocumentComment({ parentId: conversation.id, revision: 1, selection: { kind: 'block', blockId: a.id } });
  const first = await target(service, view, { kind: 'block', blockId: a.id });
  const second = await target(service, view, { kind: 'block', blockId: b.id });
  await service.documents.apply(first, '<section id="intro"><h1>New Title</h1><p>Much longer text</p></section>');
  const output = await service.documents.apply(second, '<section id="detail"><p>Updated second</p></section>');
  assert.equal(output.blocks.find(block => block.title.startsWith('#intro')).id, a.id);
  assert.equal(output.blocks.find(block => block.title.startsWith('#detail')).id, b.id);
  assert.match(await readFile(file, 'utf8'), /New Title/);
  assert.match(comment.documentReference.original, /First/);
  assert.equal(comment.documentReference.revision, 1);
}));
test('HTML overlapping parent/child modifications and multi-root replacement reject', () => withDocument('html', async ({ service, view, file }) => {
  const parent = view.blocks.find(block => block.title.startsWith('#intro'));
  const child = view.blocks.find(block => block.tag === 'p' && block.title === 'First');
  const a = await target(service, view, { kind: 'block', blockId: parent.id });
  const b = await target(service, view, { kind: 'block', blockId: child.id });
  await assert.rejects(service.documents.apply(a, '<section>One</section><section>Two</section>'), /完整/);
  await service.documents.apply(b, '<p>Changed</p>');
  const before = await readFile(file);
  await assert.rejects(service.documents.apply(a, '<section id="intro">Old</section>'), /选区已被/);
  assert.deepEqual(await readFile(file), before);
}));
test('external file edits are detected and reopening imports a new version', () => withDocument('html', async ({ service, view, file, workspace }) => {
  const block = view.blocks.find(block => block.title.startsWith('#intro'));
  const selection = await target(service, view, { kind: 'block', blockId: block.id });
  await writeFile(file, '<html><body><p>External</p></body></html>');
  await assert.rejects(service.documents.apply(selection, '<section>Local</section>'), /外部修改/);
  await service.openDocument(workspace.id, file);
  assert.equal(service.documents.record(view.document.id).revision, 2);
}));
test('restoring a file creates another version and keeps every older snapshot', () => withDocument('csv', async ({ service, view, file, store }) => {
  const before = await readFile(file);
  await service.documents.apply(await target(service, view, range(view, 'B2')), '{"cells":[{"address":"B2","value":100}]}');
  await assert.rejects(service.restoreDocument({ id: view.document.id, revision: 1, mode: 'read' }), /执行/);
  const result = await service.restoreDocument({ id: view.document.id, revision: 1, mode: 'write' });
  assert.equal(result.revision, 3); assert.equal(result.document.versions.length, 3);
  assert.deepEqual(await readFile(file), before);
  const reloaded = new Store(store.directory); await reloaded.load();
  assert.equal(reloaded.state.documents[0].revision, 3);
  const old = await service.documents.view(view.document.id, 2);
  assert.equal(old.sheets[0].cells.find(cell => cell.address === 'B2').value, 100);
}));
test('failed state save rolls the file and revision back for a safe retry', () => withDocument('csv', async ({ service, view, file, store }) => {
  const selection = await target(service, view, range(view, 'B2')), before = await readFile(file), save = store.save;
  store.save = () => Promise.reject(new Error('injected disk error'));
  await assert.rejects(service.documents.apply(selection, '{"cells":[{"address":"B2","value":99}]}'), /disk error/);
  assert.deepEqual(await readFile(file), before);
  assert.equal(service.documents.record(view.document.id).revision, 1);
  store.save = save;
  await service.documents.apply(selection, '{"cells":[{"address":"B2","value":99}]}');
  assert.equal(service.documents.record(view.document.id).revision, 2);
}));
test('document discussions generate proposals through independent Codex threads and require write mode to apply', () => withDocument('csv', async ({ service, view, conversation, file }) => {
  await service.connect(fixture);
  const comment = await service.createDocumentComment({ parentId: conversation.id, revision: 1, selection: range(view, 'B2') });
  const before = await readFile(file);
  const proposal = await propose(service, comment, '{"cells":[{"address":"B2","value":123}]}');
  assert.ok(proposal); assert.deepEqual(await readFile(file), before);
  await assert.rejects(service.applyDocumentProposal({ commentId: comment.id, proposalId: proposal.id, mode: 'read' }), /执行/);
  await service.applyDocumentProposal({ commentId: comment.id, proposalId: proposal.id, mode: 'write' });
  assert.equal(proposal.status, 'applied'); assert.equal(proposal.appliedRevision, 2);
  assert.equal((await service.documents.view(view.document.id)).sheets[0].cells.find(cell => cell.address === 'B2').value, 123);
}));
test('document tasks use isolated directories and do not release a real workspace writer lock', () => withDocument('csv', async ({ service, conversation, view, workspace }) => {
  await service.connect(fixture);
  const writer = await service.createConversation(workspace.id);
  await service.send({ id: writer.id, text: 'WAIT', mode: 'write' });
  const a = await service.createDocumentComment({ parentId: conversation.id, revision: 1, selection: range(view, 'A2') });
  const b = await service.createDocumentComment({ parentId: conversation.id, revision: 1, selection: range(view, 'A3') });
  await Promise.all([service.send({ id: a.id, text: 'WAIT', mode: 'write' }), service.send({ id: b.id, text: 'WAIT', mode: 'write' })]);
  assert.notEqual(a.threadId, b.threadId);
  await service.interrupt(a.id);
  const blocked = await service.createConversation(workspace.id);
  await assert.rejects(service.send({ id: blocked.id, text: 'hello', mode: 'write' }), /已有修改任务/);
  await service.interrupt(b.id); await service.interrupt(writer.id);
  await propose(service, a, '{"cells":[{"address":"A2","value":"done"}]}', 'write');
}));
test('document proposal remains retryable after a failed file/state transaction', () => withDocument('csv', async ({ service, store, conversation, view, file }) => {
  await service.connect(fixture);
  const comment = await service.createDocumentComment({ parentId: conversation.id, revision: 1, selection: range(view, 'B2') });
  const proposal = await propose(service, comment, '{"cells":[{"address":"B2","value":33}]}');
  const before = await readFile(file), save = store.save;
  store.save = () => Promise.reject(new Error('injected save failure'));
  await assert.rejects(service.applyDocumentProposal({ commentId: comment.id, proposalId: proposal.id, mode: 'write' }), /save failure/);
  assert.equal(proposal.status, 'ready');
  assert.equal(service.documents.record(view.document.id).revision, 1);
  assert.deepEqual(await readFile(file), before);
  store.save = save;
  await service.applyDocumentProposal({ commentId: comment.id, proposalId: proposal.id, mode: 'write' });
  assert.equal(proposal.status, 'applied'); assert.equal(proposal.appliedRevision, 2);
}));
test('chart titles can be edited without discarding worksheet or image resources', () => withDocument('xlsx', async ({ service, view, file }) => {
  const before = unzipSync(await readFile(file));
  const selection = await target(service, view, { kind: 'chart', chartId: view.charts[0].id });
  const after = await service.documents.apply(selection, '{"title":"New budget"}');
  assert.equal(after.charts[0].title, 'New budget');
  const output = unzipSync(await readFile(file));
  assert.deepEqual(output['xl/worksheets/sheet1.xml'], before['xl/worksheets/sheet1.xml']);
  assert.deepEqual(output['xl/media/image1.png'], before['xl/media/image1.png']);
}));
