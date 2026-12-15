import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { screenshotPreview } = require('../dist-desktop/desktop/screenshot.cjs');
const { PNG } = require('pngjs');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64');
const reference = path => ({
  id: 'region-1', app: '区域截图', bundleId: '', document: '手动截取的屏幕区域', adapter: 'screenshot',
  text: '', label: '1 × 1 像素', capturedAt: 1, writable: false,
  visual: { images: [path], capturedAt: 1, size: { width: 1, height: 1 } }
});
const waitTurn = async (service, item) => { while (item.activeTurn) await once(service, 'event'); };

test('screenshots A and B continue one discussion with immutable per-turn images and survive restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-screenshot-choice-')), log = join(directory, 'rpc.jsonl');
  const oldLog = process.env.FAKE_RPC_LOG; process.env.FAKE_RPC_LOG = log;
  const pathA = join(directory, 'a.png'), pathB = join(directory, 'b.png');
  await writeFile(pathA, png);
  const other = new PNG({ width: 2, height: 2 }); other.data.fill(255);
  await writeFile(pathB, PNG.sync.write(other));
  const a = reference(pathA), b = { ...reference(pathB), id: 'b', capturedAt: 2,
    visual: { capturedAt: 2, images: [pathB], size: { width: 2, height: 2 }, focus: [{ x: 0, y: 0, width: 1, height: 1 }] } };
  const store = new Store(directory); await store.load();
  const service = new Service(store);
  let resumed;
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.submitScreenshot(a, '');
    assert.equal(item.messages.length, 0);
    await service.send({ id: item.id, text: '解释截图A' }); await waitTurn(service, item);
    const thread = item.threadId, first = structuredClone(item.messages[0]);
    const same = await service.submitScreenshot(b, '比较截图A和B', item.id);
    assert.equal(same.id, item.id); assert.equal(item.threadId, thread); assert.equal(item.messages.length, 2);
    assert.equal(store.state.systemDrafts[item.id], '比较截图A和B');
    await service.send({ id: item.id, text: '比较截图A和B' }); await waitTurn(service, item);
    assert.deepEqual(item.messages[0], first);
    assert.deepEqual(item.messages[2].systemTarget.visual.images, [pathB]);
    assert.deepEqual(item.messages[2].screenshot.focus, b.visual.focus);
    assert.equal(item.threadId, thread);
    assert.equal((await service.submitScreenshot(b, '', item.id)).id, item.id);
    const fresh = await service.submitScreenshot({ ...b, id: 'c' }, '');
    assert.notEqual(fresh.id, item.id); assert.deepEqual(fresh.messages, []); assert.equal(fresh.threadId, undefined);
    await service.close();
    const reload = new Store(directory); await reload.load();
    resumed = new Service(reload); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const restored = reload.state.conversations.find(value => value.id === item.id);
    await resumed.send({ id: restored.id, text: '继续分析最新截图' }); await waitTurn(resumed, restored);
    assert.equal(restored.threadId, thread);
    assert.deepEqual(restored.messages[0], JSON.parse(JSON.stringify(first)));
    const turns = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse).filter(value => value.method === 'turn/start');
    assert.deepEqual(turns.map(value => JSON.parse(value.params.input[0].text).immutableReference.visual.images), [[pathA], [pathB], [pathB]]);
    assert.deepEqual(await readFile(pathA), png);
  } finally {
    await resumed?.close(); await service.close(); await rm(directory, { recursive: true, force: true });
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
  }
});

test('region screenshot waits for a question, keeps the same image and thread after restart, and retries missing images', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-region-')), log = join(directory, 'rpc.jsonl');
  const oldLog = process.env.FAKE_RPC_LOG; process.env.FAKE_RPC_LOG = log;
  const path = join(directory, 'region.png'); await writeFile(path, png);
  const store = new Store(directory); await store.load();
  // A screenshot must never capture a new window or read an unrelated Office file.
  const forbidden = async () => { throw new Error('screenshot must not capture the foreground app'); };
  const bridge = { status: { supported: true, enabled: false, trusted: false }, visualContext: forbidden, fileContext: forbidden, apply: forbidden };
  const service = new Service(store, bridge);
  let resumed;
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.createSystemDiscussion(reference(path));
    await service.saveSystemDraft({ id: item.id, text: '解释这个界面' });
    assert.equal(item.messages.length, 0); assert.equal(item.threadId, undefined);
    const next = await service.createSystemDiscussion({ ...reference(path), id: 'region-2' });
    assert.notEqual(next.id, item.id);
    await service.send({ id: item.id, text: '解释这个界面' }); await waitTurn(service, item);
    const thread = item.threadId;
    await service.send({ id: item.id, text: '继续分析这一张截图' }); await waitTurn(service, item);
    assert.equal(item.threadId, thread);
    assert.equal(item.messages.length, 4);
    assert.equal(Object.hasOwn(item, 'mode'), false);
    assert.deepEqual(item.systemTarget, reference(path));
    await service.close();
    const reload = new Store(directory); await reload.load();
    resumed = new Service(reload, bridge); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const restored = reload.state.conversations.find(c => c.id === item.id);
    await resumed.send({ id: item.id, text: '重启后继续追问' }); await waitTurn(resumed, restored);
    assert.equal(restored.threadId, thread);
    const requests = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    const turns = requests.filter(r => r.method === 'turn/start');
    assert.equal(turns.length, 3);
    for (const turn of turns) {
      assert.deepEqual(turn.params.input.slice(1), [{ type: 'localImage', path }]);
      assert.equal(turn.params.sandboxPolicy, undefined);
      assert.equal(turn.params.approvalPolicy, undefined);
      const context = JSON.parse(turn.params.input[0].text);
      assert.deepEqual(context.immutableReference, reference(path));
      assert.match(context.responseInstruction, /固定快照/);
      assert.match(context.responseInstruction, /replacement 必须为 null/);
    }
    const config = requests.find(r => r.method === 'thread/resume').params.config;
    assert.equal(config, undefined);
    const before = restored.messages.length;
    await rm(path);
    await assert.rejects(resumed.send({ id: item.id, text: '缺图' }), /截图文件已丢失/);
    assert.equal(restored.messages.length, before); assert.equal(restored.activeTurn, undefined);
    await writeFile(path, png);
    resumed.runtime.models[0].images = false;
    await assert.rejects(resumed.send({ id: item.id, text: '不支持图片' }), /模型不支持图片/);
    assert.equal(restored.messages.length, before);
    resumed.runtime.models[0].images = true;
    await resumed.send({ id: item.id, text: '重试' }); await waitTurn(resumed, restored);
    assert.equal(restored.error, undefined);
  } finally {
    await resumed?.close(); await service.close(); await rm(directory, { recursive: true, force: true });
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
  }
});

test('region preview reads only PNGs inside its screenshot directory, including after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-region-preview-'));
  const root = join(directory, 'screenshots'); await mkdir(root);
  const path = join(root, 'region.png'); await writeFile(path, png);
  try {
    assert.equal(await screenshotPreview(root, reference(path)), `data:image/png;base64,${png.toString('base64')}`);
    const outside = join(directory, 'outside.png'); await writeFile(outside, png);
    await assert.rejects(screenshotPreview(root, reference(outside)), /路径无效/);
    const link = join(root, 'link.png'); await symlink(outside, link);
    await assert.rejects(screenshotPreview(root, reference(link)), /路径无效/);
    assert.equal(await screenshotPreview([root, join(directory, 'missing-root')], { ...reference(path), adapter: 'accessibility' }), `data:image/png;base64,${png.toString('base64')}`);
    await assert.rejects(screenshotPreview(root, { ...reference(path), visual: undefined }), /没有截图/);
    await writeFile(path, 'not png');
    await assert.rejects(screenshotPreview(root, reference(path)), /有效的 PNG/);
    await rm(path);
    await assert.rejects(screenshotPreview(root, reference(path)), /截图文件已丢失/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('window focus preserves original pixels, sends real annotation images, and restores per-turn focus after restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-window-focus-')), log = join(directory, 'rpc.jsonl');
  const oldLog = process.env.FAKE_RPC_LOG; process.env.FAKE_RPC_LOG = log;
  const image = new PNG({ width: 160, height: 90 });
  image.data.fill(255);
  const original = PNG.sync.write(image), path = join(directory, 'window.png');
  await writeFile(path, original);
  const target = { ...reference(path), app: '真实原应用', document: '真实窗口标题', url: 'https://example.org/doc',
    window: { id: 42, pid: 1, startedAt: 1 },
    visual: { capturedAt: 1, images: [path], scope: 'window', text: '窗口可读文字', size: { width: 160, height: 90 } } };
  const focus = [{ x: 20, y: 10, width: 80, height: 50 }];
  const store = new Store(directory); await store.load();
  const forbidden = async () => { throw new Error('fixed screenshot must not reread the application'); };
  const bridge = { status: { supported: true, enabled: false, trusted: false }, visualContext: forbidden, fileContext: forbidden };
  const service = new Service(store, bridge);
  let resumed;
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.createSystemDiscussion(target);
    await service.saveSystemDraft({ id: item.id, text: '解释红框内容' });
    await service.saveSystemFocus({ id: item.id, focus });
    assert.equal(item.threadId, undefined); assert.equal(item.messages.length, 0);
    assert.deepEqual(item.systemTarget.visual.focus, focus);
    assert.deepEqual(await readFile(path), original);
    await service.send({ id: item.id, text: '解释红框内容' }); await waitTurn(service, item);
    const thread = item.threadId, firstAnnotation = item.messages[0].images.at(-1);
    assert.notEqual(firstAnnotation, path);
    const marked = PNG.sync.read(await readFile(firstAnnotation));
    const pixel = (x, y) => [...marked.data.subarray((y * 160 + x) * 4, (y * 160 + x) * 4 + 4)];
    assert.deepEqual(pixel(20, 10), [232, 49, 49, 255]);
    assert.deepEqual(pixel(40, 30), [255, 255, 255, 255]);
    assert.deepEqual(pixel(0, 0), [255, 255, 255, 255]);
    assert.deepEqual(item.messages[0].screenshot.focus, focus);
    await service.close();
    const reload = new Store(directory); await reload.load();
    resumed = new Service(reload, bridge); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const restored = reload.state.conversations.find(c => c.id === item.id);
    assert.deepEqual(restored.systemTarget.visual.focus, focus);
    await resumed.saveSystemFocus({ id: item.id, focus: [] });
    await resumed.send({ id: item.id, text: '继续讨论完整截图' }); await waitTurn(resumed, restored);
    assert.equal(restored.threadId, thread);
    assert.deepEqual(restored.messages[0].screenshot.focus, focus);
    assert.deepEqual(restored.messages[2].screenshot.focus, []);
    assert.deepEqual(restored.messages[2].images, [path]);
    assert.deepEqual(await readFile(path), original);
    const turns = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse).filter(r => r.method === 'turn/start');
    assert.deepEqual(turns[0].params.input.slice(1), [{ type: 'localImage', path }, { type: 'localImage', path: firstAnnotation }]);
    const context = JSON.parse(turns[0].params.input[0].text);
    assert.equal(context.immutableReference.url, target.url);
    assert.deepEqual(context.immutableReference.visual.focus, focus);
    assert.equal(context.immutableReference.visual.annotatedImage, firstAnnotation);
    assert.match(context.responseInstruction, /红框是用户添加的重点/);
  } finally {
    await resumed?.close(); await service.close(); await rm(directory, { recursive: true, force: true });
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
  }
});

test('invalid, busy and failed focus saves preserve the last saved screenshot and support retry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-focus-retry-')), path = join(directory, 'region.png');
  await writeFile(path, png);
  const store = new Store(directory); await store.load();
  const service = new Service(store);
  try {
    const item = await service.createSystemDiscussion(reference(path));
    const previous = structuredClone(item.systemTarget);
    for (const box of [{ x: -1, y: 0, width: 1, height: 1 }, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0, width: NaN, height: 1 }]) {
      await assert.rejects(service.saveSystemFocus({ id: item.id, focus: [box] }), /红框位置无效/);
      assert.deepEqual(item.systemTarget, previous);
    }
    item.activeTurn = 'preparing';
    await assert.rejects(service.saveSystemFocus({ id: item.id, focus: [] }), /等待本轮回答/);
    item.activeTurn = undefined;
    const save = store.save;
    store.save = async () => { throw new Error('disk full'); };
    await assert.rejects(service.saveSystemFocus({ id: item.id, focus: [{ x: 0, y: 0, width: 1, height: 1 }] }), /disk full/);
    assert.deepEqual(item.systemTarget, previous);
    store.save = save;
    await service.saveSystemFocus({ id: item.id, focus: [{ x: 0, y: 0, width: 1, height: 1 }] });
    assert.equal(item.systemTarget.visual.focus.length, 1);
    await rm(path);
    await assert.rejects(service.saveSystemFocus({ id: item.id, focus: [] }), /截图文件已丢失/);
    assert.equal(item.systemTarget.visual.focus.length, 1);
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
});

test('marking a live window freezes its original quote and prevents applying earlier write proposals', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aside-focus-freeze-')), path = join(directory, 'window.png');
  await writeFile(path, png);
  const store = new Store(directory); await store.load();
  let writes = 0;
  const bridge = { status: { supported: true, enabled: true, trusted: true }, apply: async () => { writes++; } };
  const service = new Service(store, bridge);
  try {
    const target = { ...reference(path), adapter: 'accessibility', text: '原始选文', writable: true,
      window: { id: 1, pid: 1, startedAt: 1 } };
    const item = await service.createSystemDiscussion(target);
    item.messages.push({ id: 'old-reply', role: 'assistant', text: '旧建议', status: 'completed', turnId: 'old-turn',
      createdAt: 1, version: 1, systemProposal: { id: 'old-proposal', target, replacement: '旧改写', status: 'ready' } });
    await service.saveSystemFocus({ id: item.id, focus: [{ x: 0, y: 0, width: 1, height: 1 }] });
    assert.equal(item.systemTarget.adapter, 'screenshot');
    assert.equal(item.systemTarget.text, '原始选文');
    assert.equal(item.systemTarget.writable, false);
    await assert.rejects(service.applySystemProposal({ conversationId: item.id, proposalId: 'old-proposal' }), /不支持安全回写/);
    assert.equal(writes, 0);
    assert.equal(item.messages[0].systemProposal.status, 'ready');
  } finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
});
