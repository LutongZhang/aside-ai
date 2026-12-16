import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.platform !== 'darwin') throw new Error('Excel desktop support requires macOS');
const cache = join(tmpdir(), 'aside-xlwings-runtime');
const uv = process.env.ASIDE_UV ?? (existsSync(join(homedir(), '.local/bin/uv')) ? join(homedir(), '.local/bin/uv') : 'uv');
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run(uv, ['python', 'install', '3.13.13', '--install-dir', cache, '--no-bin', '--no-registry']);
const name = readdirSync(cache).find(name => name.startsWith(`cpython-3.13.13-macos-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-`));
if (!name) throw new Error('Portable Python installation not found');
const source = join(cache, name);
run(uv, ['pip', 'install', '--python', join(source, 'bin/python3'),
  '--target', join(source, 'lib/python3.13/site-packages'), 'xlwings==0.37.17']);
mkdirSync('dist-desktop/excel', { recursive: true });
rmSync('dist-desktop/excel/python', { recursive: true, force: true });
cpSync(source, 'dist-desktop/excel/python', { recursive: true, verbatimSymlinks: true });
// uv assigns an absolute install name to libpython. Restore its portable identity
// so Python resolves its standard library inside the app after relocation.
const library = 'dist-desktop/excel/python/lib/libpython3.13.dylib';
run('/usr/bin/install_name_tool', ['-id', '@rpath/libpython3.13.dylib', library]);
run('/usr/bin/codesign', ['--force', '--sign', '-', library]);
const launcher = 'dist-desktop/excel/python/bin/aside-python';
cpSync('desktop/excel/python.sh', launcher);
chmodSync(launcher, 0o755);
run(launcher, ['-c',
  'import sys,xlwings;assert sys.prefix.endswith("/dist-desktop/excel/python");assert xlwings.__version__=="0.37.17"']);
cpSync('desktop/excel/workbook_inspection.py', 'dist-desktop/excel/workbook_inspection.py');
