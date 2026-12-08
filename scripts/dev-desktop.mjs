import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const children = [];
function start(command, args, env = {}) {
  const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  children.push(child);
  return child;
}
function exit() { for (const child of children) child.kill(); }
process.on('SIGINT', exit);
process.on('SIGTERM', exit);
const compile = start('npx', ['tsc', '-p', 'desktop/tsconfig.json']);
compile.on('exit', async code => {
  if (code) { process.exitCode = code; return; }
  const vite = start('npx', ['vite', '--host', '127.0.0.1', '--port', '4174', '--strictPort']);
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:4174');
      if (response.ok) {
        const electron = start('npx', ['electron', '.', ...process.argv.slice(2)], { ASIDE_DEV_URL: 'http://127.0.0.1:4174', ASIDE_DATA_DIR: resolve('.aside-dev-data') });
        electron.on('exit', exit);
        return;
      }
    } catch { /* Wait for Vite's socket. */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  vite.kill(); process.exitCode = 1;
});
