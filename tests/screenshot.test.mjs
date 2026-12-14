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
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64');
const reference = path => ({
  id: 'region-1', app: '区域截图', bundleId: '', document: '手动截取的屏幕区域', adapter: 'screenshot',
  text: '', label: '1 × 1 像素', capturedAt: 1, writable: false,
  visual: { images: [path], capturedAt: 1, size: { width: 1, height: 1 } }
});
const waitTurn = async (service, item) => { while (item.activeTurn) await once(service, 'event'); };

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
    const item = await service.createSystemDiscussion(reference(path), true);
    await service.saveSystemDraft({ id: item.id, text: '解释这个界面' });
    assert.equal(item.messages.length, 0); assert.equal(item.threadId, undefined);
    const next = await service.createSystemDiscussion({ ...reference(path), id: 'region-2' }, true);
    assert.notEqual(next.id, item.id);
    await service.send({ id: item.id, text: '解释这个界面', mode: 'write' }); await waitTurn(service, item);
    const thread = item.threadId;
    await service.send({ id: item.id, text: '继续分析这一张截图', mode: 'read' }); await waitTurn(service, item);
    assert.equal(item.threadId, thread);
    assert.equal(item.messages.length, 4);
    assert.equal(item.mode, 'read');
    assert.deepEqual(item.systemTarget, reference(path));
    await service.close();
    const reload = new Store(directory); await reload.load();
    resumed = new Service(reload, bridge); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const restored = reload.state.conversations.find(c => c.id === item.id);
    await resumed.send({ id: item.id, text: '重启后继续追问', mode: 'read' }); await waitTurn(resumed, restored);
    assert.equal(restored.threadId, thread);
    const requests = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    const turns = requests.filter(r => r.method === 'turn/start');
    assert.equal(turns.length, 3);
    for (const turn of turns) {
      assert.deepEqual(turn.params.input.slice(1), [{ type: 'localImage', path }]);
      assert.equal(turn.params.sandboxPolicy.type, 'readOnly');
      assert.equal(turn.params.approvalPolicy, 'never');
      const context = JSON.parse(turn.params.input[0].text);
      assert.deepEqual(context.immutableReference, reference(path));
      assert.match(context.responseInstruction, /固定快照/);
      assert.match(context.responseInstruction, /replacement 必须为 null/);
    }
    const config = requests.find(r => r.method === 'thread/resume').params.config;
    assert.equal(config['features.computer_use'], false);
    const before = restored.messages.length;
    await rm(path);
    await assert.rejects(resumed.send({ id: item.id, text: '缺图', mode: 'read' }), /截图文件已丢失/);
    assert.equal(restored.messages.length, before); assert.equal(restored.activeTurn, undefined);
    await writeFile(path, png);
    resumed.runtime.models[0].images = false;
    await assert.rejects(resumed.send({ id: item.id, text: '不支持图片', mode: 'read' }), /模型不支持图片/);
    assert.equal(restored.messages.length, before);
    resumed.runtime.models[0].images = true;
    await resumed.send({ id: item.id, text: '重试', mode: 'read' }); await waitTurn(resumed, restored);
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
    await assert.rejects(screenshotPreview(root, { ...reference(path), adapter: 'accessibility' }), /没有区域截图/);
    await writeFile(path, 'not png');
    await assert.rejects(screenshotPreview(root, reference(path)), /有效的 PNG/);
    await rm(path);
    await assert.rejects(screenshotPreview(root, reference(path)), /截图文件已丢失/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
