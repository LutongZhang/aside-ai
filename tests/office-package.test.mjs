import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { DOMParser } from '@xmldom/xmldom';
const require = createRequire(import.meta.url);
const { officeNamespaces, restoreOfficeNamespaces } = require('../dist-desktop/desktop/office-package.cjs');
test('direct Office edits restore namespace references dropped by XML tools without losing edits or other parts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-package-'));
  try {
    const path = join(directory, 'book.xlsx');
    const original = '<worksheet xmlns="urn:sheet" xmlns:mc="urn:mc" xmlns:xr="urn:revision" xmlns:x14ac="urn:ac" mc:Ignorable="xr x14ac"><c r="G2"/></worksheet>';
    const untouched = strToU8('untouched image bytes');
    await writeFile(path, zipSync({ 'xl/worksheets/sheet1.xml': strToU8(original), 'xl/media/image.png': untouched }));
    const bindings = await officeNamespaces(path);
    const edited = '<worksheet xmlns="urn:sheet" xmlns:ns1="urn:mc" ns1:Ignorable="xr x14ac"><c r="G2"><v>16GB组</v></c></worksheet>';
    await writeFile(path, zipSync({ 'xl/worksheets/sheet1.xml': strToU8(edited), 'xl/media/image.png': untouched }));
    await restoreOfficeNamespaces(path, bindings);
    const result = unzipSync(await readFile(path)), source = strFromU8(result['xl/worksheets/sheet1.xml']);
    const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
    assert.equal(root.lookupNamespaceURI('xr'), 'urn:revision');
    assert.equal(root.lookupNamespaceURI('x14ac'), 'urn:ac');
    assert.equal(root.lookupNamespaceURI('ns1'), 'urn:mc');
    assert.match(source, /16GB组/);
    assert.deepEqual(result['xl/media/image.png'], untouched);
    const before = await readFile(path);
    await restoreOfficeNamespaces(path, bindings);
    assert.deepEqual(await readFile(path), before);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
