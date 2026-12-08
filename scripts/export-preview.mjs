import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const directory = resolve('dist');
let html = await readFile(resolve(directory, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+)"[^>]*><\/script>/g)];
for (const match of scripts) {
  const code = await readFile(resolve(directory, match[1].replace(/^\//, '')), 'utf8');
  html = html.replace(match[0], () => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`);
}
const styles = [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)];
for (const match of styles) {
  const css = await readFile(resolve(directory, match[1].replace(/^\//, '')), 'utf8');
  html = html.replace(match[0], () => `<style>${css}</style>`);
}
// Vite puts scripts in <head>; defer the standalone script until #root exists.
const bundledScripts = [...html.matchAll(/<script>[\s\S]*?<\/script>/g)].map(match => match[0]);
for (const script of bundledScripts) html = html.replace(script, '');
html = html.replace('</body>', () => `${bundledScripts.join('\n')}\n</body>`);
await writeFile('ui-preview.html', html);
console.log('Created standalone UI preview: ui-preview.html');
