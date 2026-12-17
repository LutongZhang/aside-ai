import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const app = resolve(process.argv[2] ?? 'release/mac-arm64/Aside.app');
const resources = join(app, 'Contents/Resources');
const archive = join(resources, 'app.asar');
const entries = asar.listPackage(archive);
for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
  assert.deepEqual(asar.extractFile(archive, file), readFileSync(file), `${file} differs from source`);
}
for (const path of [
  '/dist-desktop/third-party/DEPENDENCIES.md',
  '/dist-desktop/third-party/licenses/electron/LICENSES.chromium.html',
  '/dist-desktop/third-party/licenses/python/provenance.json',
  '/dist-desktop/third-party/licenses/npm/xlsx-calc@0.9.2/LICENSE'
]) assert.ok(entries.includes(path), `Missing distribution notice: ${path}`);
assert.ok(!entries.some(path => /\/xlwings\/pro(?:\/|$)/.test(path)), 'xlwings PRO is bundled');
assert.ok(!entries.some(path => /\/(?:\.aside-[^/]*|\.env|auth\.json|ui-state\.json|state\.json)(?:\/|$)/.test(path)),
  'Application state or credentials must not be bundled');
const unpacked = join(resources, 'app.asar.unpacked/dist-desktop');
const python = join(unpacked, 'excel/python');
const packages = join(python, 'lib/python3.13/site-packages');
function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw result.error ?? new Error(`${command}: ${result.stderr || result.stdout}`);
  return result.stdout;
}
const details = JSON.parse(run(join(python, 'bin/aside-python'), ['-c',
  'import json,sys,xlwings,appscript,psutil;from lxml import etree;assert etree.fromstring(b"<book/>").tag=="book";assert hasattr(xlwings.Range,"formula2");assert all(hasattr(xlwings.Chart,name) for name in ("series","category_axis","value_axis"));print(json.dumps({"python":sys.version.split()[0],"prefix":sys.prefix,"xlwings":xlwings.__version__,"xml":etree.LIBXML_VERSION}))']));
assert.equal(details.python, '3.13.13');
assert.equal(details.xlwings, '0.37.17');
assert.equal(details.prefix, python, 'Portable Python did not relocate into the packaged app');
const lxml = join(packages, 'lxml');
for (const name of readdirSync(lxml).filter(name => name.endsWith('.so'))) {
  const path = join(lxml, name);
  const libraries = run('/usr/bin/otool', ['-L', path]).split('\n').slice(1).filter(Boolean);
  assert.ok(libraries.every(line => /^\s+\/usr\/lib\//.test(line)), `Non-system lxml dependency: ${libraries.join('\n')}`);
  const symbols = run('/usr/bin/nm', ['-g', path]);
  assert.ok(!/ [TD] _(?:libiconv|iconv)/.test(symbols), 'lxml statically bundles libiconv');
}
assert.ok(statSync(join(unpacked, 'native/aside-assistant')).mode & 0o111, 'Swift bridge is not executable');
run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
console.log(JSON.stringify({ app, licenseFiles: entries.filter(path => path.startsWith('/dist-desktop/third-party/') &&
  typeof asar.statFile(archive, path.slice(1)).size === 'number').length,
  proExcluded: true, signing: 'verified', runtime: details }, null, 2));
