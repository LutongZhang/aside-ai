import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import type { ScreenshotFocus, SystemSelection } from '../shared/system.js';

const exec = promisify(execFile);
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function pngSize(bytes: Buffer) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('区域截图不是有效的 PNG');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height) throw new Error('截图区域为空，请重新截取');
  return { width, height };
}

export async function captureRegion(root: string, signal?: AbortSignal): Promise<SystemSelection | undefined> {
  if (process.platform !== 'darwin') throw new Error('区域截图目前仅支持 macOS');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(root, 'region-'));
  const path = join(directory, 'region.png');
  let keep = false;
  try {
    await chmod(directory, 0o700);
    let failure: any;
    try { await exec('/usr/sbin/screencapture', ['-i', '-s', '-x', '-t', 'png', path], { signal }); }
    catch (error) { failure = error; }
    if (signal?.aborted) return;
    if (failure && (failure.stderr?.trim() || !Number.isInteger(failure.code))) {
      throw new Error(`未能截取区域：${failure.stderr?.trim() || failure.message}。请检查系统设置中的「屏幕与系统音频录制」权限。`);
    }
    const bytes = await readFile(path).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    // Esc (or redirecting the system capture to the clipboard) produces no file.
    if (!bytes) return;
    const size = pngSize(bytes), capturedAt = Date.now();
    keep = true;
    return {
      id: randomUUID(), app: '区域截图', bundleId: '', document: '手动截取的屏幕区域',
      adapter: 'screenshot', text: '', label: `${size.width} × ${size.height} 像素`,
      capturedAt, writable: false, visual: { capturedAt, images: [path], size, scope: 'region' }
    };
  } finally { if (!keep) await rm(directory, { recursive: true, force: true }); }
}

export async function screenshotPreview(root: string | string[], target?: SystemSelection): Promise<string> {
  const path = target?.visual?.images[0];
  if (!path || !isAbsolute(path)) throw new Error('这条讨论没有截图');
  let bytes: Buffer;
  try {
    const actual = await realpath(path);
    const roots = await Promise.all((Array.isArray(root) ? root : [root]).map(base => realpath(base).catch(() => undefined)));
    if (!roots.some(base => {
      if (!base) return false;
      const part = relative(base, actual);
      return part && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
    })) throw new Error('截图路径无效');
    if (!(await stat(actual)).isFile()) throw new Error('截图文件无效');
    bytes = await readFile(actual);
  } catch (error: any) {
    if (error.code === 'ENOENT') throw new Error('截图文件已丢失，请重新截图');
    throw error;
  }
  pngSize(bytes);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

export function screenshotFocus(value: unknown, size?: { width: number; height: number }): ScreenshotFocus[] {
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0 ||
      !Array.isArray(value) || value.some(box => !box ||
        ![box.x, box.y, box.width, box.height].every(Number.isInteger) ||
        box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 ||
        box.x + box.width > size.width || box.y + box.height > size.height)) throw new Error('红框位置无效，请重新标注');
  return value.map(({ x, y, width, height }) => ({ x, y, width, height }));
}

export async function screenshotSize(target: SystemSelection) {
  const path = target.visual?.images[0];
  if (!path || !isAbsolute(path)) throw new Error('这条讨论没有截图');
  return pngSize(await readFile(path).catch(error => {
    if (error.code === 'ENOENT') throw new Error('截图文件已丢失，请重新截图');
    throw error;
  }));
}

export async function annotateScreenshot(target: SystemSelection): Promise<string | undefined> {
  const visual = target.visual;
  if (!visual?.focus?.length) return;
  const bytes = await readFile(visual.images[0]);
  const size = pngSize(bytes), focus = screenshotFocus(visual.focus, size);
  const png = PNG.sync.read(bytes);
  const stroke = Math.max(2, Math.round(Math.min(size.width, size.height) / 250));
  for (const box of focus) {
    const right = box.x + box.width, bottom = box.y + box.height;
    for (let y = box.y; y < bottom; y++) for (let x = box.x; x < right; x++) {
      if (x >= box.x + stroke && x < right - stroke && y >= box.y + stroke && y < bottom - stroke) continue;
      const i = (y * size.width + x) * 4;
      png.data[i] = 232; png.data[i + 1] = 49; png.data[i + 2] = 49; png.data[i + 3] = 255;
    }
  }
  // Each turn retains its own annotation image. Never overwrite the original or an earlier turn.
  const path = join(dirname(visual.images[0]), `focus-${randomUUID()}.png`);
  await writeFile(path, PNG.sync.write(png), { mode: 0o600 });
  return path;
}
