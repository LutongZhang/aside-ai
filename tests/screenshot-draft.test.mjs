import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const { ScreenshotDraft } = require('../dist-desktop/desktop/screenshot-draft.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const source = new PNG({ width: 80, height: 60 });
for (let y = 0; y < 60; y++) for (let x = 0; x < 80; x++) {
  const i = (y * 80 + x) * 4; source.data.set([x, y, 123, 255], i);
}
const bytes = PNG.sync.write(source);
const context = { app: '浏览器', bundleId: 'test.browser', document: '页面', url: 'https://example.com', text: '窗口辅助文字' };
const bounds = { x: -300, y: 100, width: 40, height: 30 };
const input = draft => ({ id: 'capture', sourceId: draft.sourceId, region: { x: 10, y: 20, width: 30, height: 25 },
  focus: [{ x: 2, y: 3, width: 12, height: 10 }], question: '解释红框' });

test('draft crops real pixels, maps negative desktop coordinates, retains focus and cleans cancelled crops', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aside-draft-'));
  const draft = new ScreenshotDraft('capture', bytes, bounds, context);
  try {
    const target = await draft.prepare(root, input(draft));
    assert.deepEqual(target.visual.bounds, { x: -295, y: 110, width: 15, height: 12.5 });
    assert.deepEqual(target.visual.size, { width: 30, height: 25 });
    assert.deepEqual(target.visual.sourceWindow, context);
    assert.deepEqual(target.visual.focus, input(draft).focus);
    const crop = PNG.sync.read(await readFile(target.visual.images[0]));
    assert.deepEqual([...crop.data.subarray(0, 4)], [10, 20, 123, 255]);
    assert.deepEqual([...crop.data.subarray(-4)], [39, 44, 123, 255]);
    assert.equal((await draft.prepare(root, input(draft))).id, target.id);
    await assert.rejects(draft.prepare(root, { ...input(draft), focus: [{ x: -1, y: 0, width: 2, height: 3 }] }), /红框位置无效/);
    await assert.rejects(draft.prepare(root, { ...input(draft), sourceId: 'other-display' }), /失效/);
    assert.deepEqual(bytes, PNG.sync.write(source));
    await draft.cleanup(); assert.deepEqual(await readdir(root), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('screenshot submission saves image and question atomically, retries without duplicate discussions, and waits for user input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aside-submit-'));
  const draft = new ScreenshotDraft('capture', bytes, bounds, context);
  const store = new Store(root); await store.load();
  const service = new Service(store); await service.initialize();
  const save = store.save;
  try {
    const target = await draft.prepare(join(root, 'screenshots'), input(draft));
    const before = store.state.conversations.length;
    store.save = async () => { throw new Error('disk failed'); };
    await assert.rejects(service.submitScreenshot(target, '解释红框'), /disk failed/);
    assert.equal(store.state.conversations.length, before);
    assert.equal(Object.keys(store.state.systemDrafts ?? {}).length, 0);
    store.save = save;
    const item = await service.submitScreenshot(target, '解释红框');
    draft.retain(); await draft.cleanup();
    assert.equal((await service.submitScreenshot(target, '解释红框')).id, item.id);
    assert.equal(store.state.conversations.length, before + 1);
    assert.equal(item.threadId, undefined); assert.deepEqual(item.messages, []);
    const restarted = new Store(root); await restarted.load();
    assert.equal(restarted.state.systemDrafts[item.id], '解释红框');
    assert.deepEqual(restarted.state.conversations.find(value => value.id === item.id).systemTarget, JSON.parse(JSON.stringify(target)));
    assert.ok(await readFile(target.visual.images[0]));
  } finally { store.save = save; await service.close(); await draft.cleanup(); await rm(root, { recursive: true, force: true }); }
});

test('continuing screenshot save failure preserves the earlier image, draft and thread until retry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aside-continue-submit-'));
  const draft = new ScreenshotDraft('capture', bytes, bounds, context);
  const store = new Store(root); await store.load();
  const service = new Service(store); await service.initialize();
  const save = store.save;
  try {
    const a = await draft.prepare(join(root, 'screenshots'), input(draft));
    const item = await service.submitScreenshot(a, '旧草稿');
    item.threadId = 'existing-thread';
    const b = { ...a, id: 'second-capture', text: '新的截图' };
    store.save = async () => { throw new Error('disk failed'); };
    await assert.rejects(service.submitScreenshot(b, '新问题', item.id), /disk failed/);
    assert.equal(item.systemTarget.id, a.id);
    assert.equal(store.state.systemDrafts[item.id], '旧草稿');
    assert.equal(item.threadId, 'existing-thread');
    store.save = save;
    assert.equal((await service.submitScreenshot(b, '新问题', item.id)).id, item.id);
    assert.equal(item.systemTarget.id, b.id);
    assert.equal(item.threadId, 'existing-thread');
    assert.equal(store.state.systemDrafts[item.id], '新问题');
    assert.deepEqual(item.messages, []);
  } finally { store.save = save; await service.close(); await draft.cleanup(); await rm(root, { recursive: true, force: true }); }
});
