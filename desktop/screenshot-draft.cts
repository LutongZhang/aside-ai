import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { screenshotFocus } from './screenshot.cjs';
import type { ScreenshotCommit, ScreenshotSnapshot, ScreenshotWindow, SystemSelection } from '../shared/system.js';

export class ScreenshotDraft {
  readonly sourceId = randomUUID();
  readonly snapshot: ScreenshotSnapshot;
  private prepared?: { key: string; target: SystemSelection; directory: string };
  constructor(id: string, private bytes: Buffer, private bounds: Electron.Rectangle,
    private sourceWindow?: ScreenshotWindow, private original?: SystemSelection) {
    const png = PNG.sync.read(bytes);
    const size = { width: png.width, height: png.height };
    this.snapshot = {
      id, sourceId: this.sourceId, image: `data:image/png;base64,${bytes.toString('base64')}`,
      size, scope: original ? 'window' : 'region',
      initialRegion: original ? { x: 0, y: 0, ...size } : undefined
    };
  }
  async prepare(root: string, input: ScreenshotCommit): Promise<SystemSelection> {
    if (!input || input.id !== this.snapshot.id || input.sourceId !== this.sourceId || typeof input.question !== 'string') throw new Error('截图请求已失效，请重新截图');
    const [region] = screenshotFocus([input.region], this.snapshot.size);
    const size = { width: region.width, height: region.height };
    const focus = screenshotFocus(input.focus, size);
    const key = JSON.stringify({ region, focus });
    if (this.prepared?.key === key) return this.prepared.target;
    await this.cleanup();
    const source = PNG.sync.read(this.bytes), cropped = new PNG({ ...size });
    PNG.bitblt(source, cropped, region.x, region.y, region.width, region.height, 0, 0);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const directory = join(root, randomUUID()), path = join(directory, 'original.png');
    await mkdir(directory, { mode: 0o700 });
    try {
      await writeFile(path, PNG.sync.write(cropped), { mode: 0o600 });
      const capturedAt = this.original?.visual?.capturedAt ?? this.capturedAt;
      const wholeWindow = !!this.original && region.x === 0 && region.y === 0 &&
        region.width === source.width && region.height === source.height;
      const target: SystemSelection = wholeWindow ? { ...this.original! } : {
        id: randomUUID(), app: '区域截图', bundleId: '', document: '手动截取的屏幕区域',
        adapter: 'screenshot', text: '', label: `${size.width} × ${size.height} 像素`, writable: false, capturedAt
      };
      target.visual = {
        ...(wholeWindow ? this.original!.visual : {}), capturedAt, images: [path], size,
        scope: wholeWindow ? 'window' : 'region', focus, annotatedImage: undefined,
        bounds: {
          x: this.bounds.x + region.x * this.bounds.width / source.width,
          y: this.bounds.y + region.y * this.bounds.height / source.height,
          width: region.width * this.bounds.width / source.width, height: region.height * this.bounds.height / source.height
        },
        sourceWindow: wholeWindow ? undefined : this.sourceWindow
      };
      this.prepared = { key, target, directory };
      return target;
    } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
  }
  private capturedAt = Date.now();
  // After submission the immutable crop belongs to the discussion.
  retain() { this.prepared = undefined; }
  async cleanup() {
    if (!this.prepared) return;
    await rm(this.prepared.directory, { recursive: true, force: true });
    this.prepared = undefined;
  }
}
