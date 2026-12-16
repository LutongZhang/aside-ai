import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
async function fixture(work) {
  const directory = await mkdtemp(join(tmpdir(), 'aside-window-tools-'));
  const previous = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  const store = new Store(directory); await store.load();
  const calls = [];
  const bridge = { status: { enabled: true }, fileContext: async () => undefined,
    readWindow: async target => { calls.push(['read', target]); return { ...target, page: { text: `LIVE_${target.id}`, capturedAt: 2 } }; },
    visualContext: async target => {
      calls.push(['screenshot', target]);
      const image = join(directory, `${target.id}.png`); await writeFile(image, 'PNG_BYTES');
      return { ...target, visual: { images: [image], capturedAt: 3 } };
    }
  };
  const service = new Service(store, bridge);
  try { await service.connect(resolve('tests/fake-codex.mjs')); await work({ directory, service, store, bridge, calls }); }
  finally {
    await service.close(); await rm(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.FAKE_RPC_LOG; else process.env.FAKE_RPC_LOG = previous;
  }
}
const target = id => ({ id, app: 'Chrome', bundleId: 'com.google.Chrome', document: id, adapter: 'browser',
  text: '固定选文', page: { text: 'OLD_PAGE', capturedAt: 1 }, capturedAt: 1, writable: false,
  window: { id: id === 'A' ? 1 : 2, pid: 10, startedAt: 100 } });
async function call(service, item, tool, args = {}) {
  const id = `tool-${crypto.randomUUID()}`, respond = service.rpc.respond.bind(service.rpc);
  return new Promise(resolve => {
    service.rpc.respond = (rpcId, result) => {
      respond(rpcId, result);
      if (rpcId === id) { service.rpc.respond = respond; resolve(result); }
    };
    service.serverRequest(service.rpc, { id, method: 'item/tool/call',
      params: { threadId: item.threadId, turnId: item.activeTurn, callId: id, namespace: null, tool, arguments: args } });
  });
}
async function stop(service, item) {
  await service.interrupt(item.id); while (item.activeTurn) await once(service, 'event');
}
test('threads register window tools at creation and return each owning window without changing references', () => fixture(async ({ service, directory, calls }) => {
  const a = await service.createSystemDiscussion(target('A'));
  await service.send({ id: a.id, text: 'WAIT_A' });
  const b = await service.createSystemDiscussion(target('B'));
  await service.send({ id: b.id, text: 'WAIT_B' });
  const read = await call(service, a, 'aside_read_window');
  assert.equal(read.success, true);
  assert.equal(JSON.parse(read.contentItems[0].text).page.text, 'LIVE_A');
  const screenshot = await call(service, b, 'aside_screenshot_window');
  assert.equal(JSON.parse(screenshot.contentItems[0].text).window.id, 2);
  assert.deepEqual(screenshot.contentItems[1], { type: 'inputImage', imageUrl: `data:image/png;base64,${Buffer.from('PNG_BYTES').toString('base64')}` });
  assert.deepEqual(calls.map(([action, item]) => [action, item.id]), [['read', 'A'], ['screenshot', 'B']]);
  assert.deepEqual(a.systemTarget, target('A'));
  assert.deepEqual(b.messages[0].systemTarget, target('B'));
  const log = (await readFile(join(directory, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  for (const started of log.filter(item => item.method === 'thread/start')) {
    assert.deepEqual(started.params.dynamicTools.map(tool => tool.name), ['aside_read_window', 'aside_screenshot_window', 'aside_verify_excel']);
    assert.equal(started.params.config, undefined);
    assert.equal(started.params.sandbox, undefined);
    assert.equal(started.params.approvalPolicy, undefined);
  }
  await stop(service, a); await stop(service, b);
}));
test('window tool errors recover and invalid calls never capture another frontmost app', () => fixture(async ({ service, bridge, calls }) => {
  const item = await service.createSystemDiscussion(target('A'));
  await service.send({ id: item.id, text: 'WAIT' });
  const capture = bridge.visualContext;
  bridge.visualContext = async () => { throw new Error('屏幕录制未授权'); };
  const failed = await call(service, item, 'aside_screenshot_window');
  assert.equal(failed.success, false); assert.equal(failed.contentItems[0].text, '屏幕录制未授权');
  bridge.visualContext = capture;
  assert.equal((await call(service, item, 'aside_screenshot_window')).success, true);
  const count = calls.length;
  assert.equal((await call(service, item, 'aside_screenshot_window', { windowId: 99 })).success, false);
  assert.equal(calls.length, count);
  await stop(service, item);
}));
test('a tool result from an interrupted turn cannot enter a new turn', () => fixture(async ({ service, bridge }) => {
  const item = await service.createSystemDiscussion(target('A'));
  await service.send({ id: item.id, text: 'WAIT' });
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  bridge.readWindow = async input => { entered(); await held; return { ...input, page: { text: 'LATE', capturedAt: 2 } }; };
  const old = call(service, item, 'aside_read_window');
  await started; await stop(service, item);
  await service.send({ id: item.id, text: 'WAIT_NEW' });
  release();
  assert.equal((await old).success, false);
  assert.equal(service.busy.get(item.id).windowTarget, undefined);
  await stop(service, item);
}));
