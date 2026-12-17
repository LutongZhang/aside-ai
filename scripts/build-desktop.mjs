import { rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
rmSync('dist-desktop', { recursive: true, force: true });
for (const args of [
  ['node_modules/typescript/bin/tsc', '-p', 'desktop/tsconfig.json'],
  ['scripts/build-native.mjs'],
  ['scripts/build-excel.mjs'],
  ['scripts/build-licenses.mjs']
]) {
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
