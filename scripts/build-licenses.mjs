import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const output = 'dist-desktop/third-party';
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const rows = [];
const licenseName = /^(licen[sc]e|copying|notice)([._-]|$)/i;

for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path || entry.dev) continue;
  const metadata = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'));
  const destination = join(output, 'licenses/npm', `${metadata.name}@${metadata.version}`);
  mkdirSync(destination, { recursive: true });
  const files = readdirSync(path).filter(name => licenseName.test(name));
  for (const name of files) cpSync(join(path, name), join(destination, name), { recursive: true });
  if (!files.length) {
    // xlsx-calc publishes its complete MIT license only in README.md.
    const readme = readFileSync(join(path, 'README.md'), 'utf8');
    const match = readme.match(/^#+ (?:MIT )?LICENSE\s*$/im);
    if (!match) throw new Error(`Missing license text for ${metadata.name}@${metadata.version}`);
    writeFileSync(join(destination, 'LICENSE'), readme.slice(match.index));
  }
  const license = metadata.license ?? metadata.licenses?.map(item => item.type).join(' OR ') ?? 'See license text';
  rows.push(`| ${metadata.name} | ${metadata.version} | ${license} |`);
}

const electron = JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8'));
mkdirSync(join(output, 'licenses/electron'), { recursive: true });
for (const name of ['LICENSE', 'LICENSES.chromium.html']) {
  cpSync(join('node_modules/electron/dist', name), join(output, 'licenses/electron', name));
}
cpSync('third-party/python', join(output, 'licenses/python'), { recursive: true });
const python = 'dist-desktop/excel/python';
const provenance = JSON.parse(readFileSync('third-party/python/provenance.json', 'utf8'));
if (readFileSync(join(python, 'BUILD'), 'utf8').trim() !== provenance.tag) {
  throw new Error('Python build differs from the vendored notices; use uv 0.11.7 or update third-party/python');
}
cpSync(join(python, 'lib/python3.13/LICENSE.txt'), join(output, 'licenses/python/LICENSE.cpython-runtime.txt'));
const packages = join(python, 'lib/python3.13/site-packages');
if (existsSync(join(packages, 'xlwings/pro'))) throw new Error('xlwings PRO must not be distributed');
for (const name of readdirSync(packages).filter(name => name.endsWith('.dist-info'))) {
  const destination = join(output, 'licenses/python-packages', name);
  mkdirSync(destination, { recursive: true });
  const metadata = readFileSync(join(packages, name, 'METADATA'), 'utf8');
  // Keep upstream metadata, including license declarations and source URLs.
  writeFileSync(join(destination, 'METADATA'), metadata);
  for (const file of readdirSync(join(packages, name))) {
    if (licenseName.test(file) || file === 'licenses') {
      cpSync(join(packages, name, file), join(destination, file), { recursive: true });
    }
  }
}
cpSync('THIRD_PARTY_NOTICES.md', join(output, 'THIRD_PARTY_NOTICES.md'));
writeFileSync(join(output, 'DEPENDENCIES.md'), `# Distributed dependencies

Generated from the installed production packages and package-lock.json.
Full upstream license texts are in licenses/. Development-only npm tools are
not included in this list. Python package metadata is preserved separately.

| npm component | Version | License |
| --- | --- | --- |
${rows.join('\n')}

Electron ${electron.version}: MIT, with Chromium and bundled library credits
in licenses/electron/LICENSES.chromium.html.
Python 3.13.13: PSF and native-library notices in licenses/python/.
xlwings core 0.37.17: BSD-3-Clause; PRO is excluded.
`);
console.log(`Collected licenses for ${rows.length} npm packages, Electron and Python`);
