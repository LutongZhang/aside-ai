import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') throw new Error('Excel desktop support requires macOS');
const cache = join(tmpdir(), 'aside-xlwings-runtime');
const uv = process.env.ASIDE_UV ?? (existsSync(join(homedir(), '.local/bin/uv')) ? join(homedir(), '.local/bin/uv') : 'uv');
function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run(uv, ['python', 'install', '3.13.13', '--install-dir', cache, '--no-bin', '--no-registry']);
const name = readdirSync(cache).find(name => name.startsWith(`cpython-3.13.13-macos-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-`));
if (!name) throw new Error('Portable Python installation not found');
const source = join(cache, name);
mkdirSync('dist-desktop/excel', { recursive: true });
rmSync('dist-desktop/excel/python', { recursive: true, force: true });
cpSync(source, 'dist-desktop/excel/python', { recursive: true, verbatimSymlinks: true });
// Install into the copied runtime so uv's shared Python cache stays unmodified.
const packages = resolve('dist-desktop/excel/python/lib/python3.13/site-packages');
rmSync(packages, { recursive: true, force: true });
mkdirSync(packages, { recursive: true });
const sdk = spawnSync('/usr/bin/xcrun', ['--show-sdk-path'], { encoding: 'utf8' });
if (sdk.status !== 0) throw sdk.error ?? new Error('Unable to locate the macOS SDK');
// The upstream lxml wheel statically bundles LGPL libiconv. Compile against
// macOS system libraries instead, without Homebrew/Conda library dependencies.
run(uv, ['pip', 'install', '--python', join(source, 'bin/python3'),
  '--target', packages, '--no-binary', 'lxml',
  'xlwings==0.37.17', 'appscript==1.5.0', 'psutil==7.2.2', 'lxml==6.2.1'], {
  ...process.env,
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  SDKROOT: sdk.stdout.trim(),
  MACOSX_DEPLOYMENT_TARGET: '14.0',
  XML2_CONFIG: '/usr/bin/xml2-config',
  XSLT_CONFIG: '/usr/bin/xslt-config',
  CFLAGS: `-I${sdk.stdout.trim()}/usr/include/libxml2`,
  STATIC_DEPS: 'false',
  STATICBUILD: ''
});
rmSync(join(packages, 'xlwings/pro'), { recursive: true, force: true });
for (const name of ['pip', 'pip3', 'pip3.13']) {
  rmSync(join('dist-desktop/excel/python/bin', name), { force: true });
}
// uv assigns an absolute install name to libpython. Restore its portable identity
// so Python resolves its standard library inside the app after relocation.
const library = 'dist-desktop/excel/python/lib/libpython3.13.dylib';
run('/usr/bin/install_name_tool', ['-id', '@rpath/libpython3.13.dylib', library]);
run('/usr/bin/codesign', ['--force', '--sign', '-', library]);
const launcher = 'dist-desktop/excel/python/bin/aside-python';
cpSync('desktop/excel/python.sh', launcher);
chmodSync(launcher, 0o755);
run(launcher, ['-c',
  'import sys,xlwings,appscript,psutil;from lxml import etree;assert sys.prefix.endswith("/dist-desktop/excel/python");assert xlwings.__version__=="0.37.17";assert etree.fromstring(b"<book/>").tag=="book";assert hasattr(xlwings.Range,"formula2");assert all(hasattr(xlwings.Chart,name) for name in ("series","category_axis","value_axis"));assert not hasattr(xlwings,"PRO")']);
cpSync('desktop/excel/workbook_inspection.py', 'dist-desktop/excel/workbook_inspection.py');
