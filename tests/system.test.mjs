import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { currentSystemDiscussion, discussionDirectory, discussionStatus, discussionTitle } = await import('../dist-desktop/shared/system-discussions.js');
const target = (id = 'target-1') => ({ id, app: 'Word', bundleId: 'com.microsoft.Word', document: 'fixture.docx', text: '原文', adapter: 'word', label: '正文', capturedAt: 1, writable: true });
async function fixture(work) {
  const directory = await mkdtemp(join(tmpdir(), 'aside-system-'));
  const store = new Store(directory); await store.load();
  const calls = [];
  const bridge = { status: { supported: true, enabled: true, trusted: true }, capture: async () => target(), fileContext: async target => target ? structuredClone(target) : undefined, refreshFile: async () => ({ status: 'refreshed' }), apply: async (...args) => { calls.push(args); } };
  const service = new Service(store, bridge);
  try { await work({ directory, store, service, bridge, calls }); }
  finally { await service.close(); await rm(directory, { recursive: true, force: true }); }
}
function suggestion(conversation, id = 'proposal-1') {
  const proposal = { id, target: structuredClone(conversation.systemTarget), replacement: '改写', status: 'ready' };
  conversation.messages.push({ id: `message-${id}`, role: 'assistant', text: '建议', turnId: 'turn', status: 'completed', createdAt: 1, version: 1, systemProposal: proposal });
  return proposal;
}
const apply = (service, conversation, proposal) => service.applySystemProposal({ conversationId: conversation.id, proposalId: proposal.id });
test('assistant accepts questions without native selection or permissions and persists independent drafts', () => fixture(async ({ directory, service, bridge, calls }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  bridge.status.enabled = false; bridge.status.trusted = false;
  try {
    await service.saveSystemDraft({ id: '', text: '尚未发送的问题' });
    await service.connect(resolve('tests/fake-codex.mjs'));
    const conversation = await service.createSystemDiscussion();
    assert.equal(conversation.systemAssistant, true);
    assert.equal(conversation.systemTarget, undefined);
    await service.saveSystemDraft({ id: conversation.id, text: '保留追问草稿' });
    await service.send({ id: conversation.id, text: '解释 MVCC' });
    while (conversation.activeTurn) await once(service, 'event');
    assert.equal(Object.hasOwn(conversation, 'mode'), false);
    assert.equal(conversation.error, undefined);
    assert.equal(calls.length, 0);
    const requests = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse);
    const start = requests.find(item => item.method === 'turn/start');
    assert.equal(start.params.sandboxPolicy, undefined);
    assert.equal(start.params.approvalPolicy, undefined);
    const thread = requests.find(item => item.method === 'thread/start');
    assert.equal(thread.params.sandbox, undefined);
    assert.equal(thread.params.config, undefined);
    assert.deepEqual(thread.params.dynamicTools.map(tool => tool.name), ['aside_read_window', 'aside_screenshot_window', 'aside_verify_excel']);
    assert.equal(start.params.outputSchema, undefined);
    const reload = new Store(directory); await reload.load();
    assert.equal(reload.state.conversations.find(item => item.id === conversation.id).systemAssistant, true);
    assert.equal(reload.state.systemDrafts[''], '尚未发送的问题');
    assert.equal(reload.state.systemDrafts[conversation.id], '保留追问草稿');
    const ordinary = await service.createConversation();
    await assert.rejects(service.saveSystemDraft({ id: ordinary.id, text: '不属于助手' }), /草稿无效/);
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('system discussions freeze references and isolate threads while inheriting Codex permissions', () => fixture(async ({ directory, service, bridge }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const reference = target(), first = await service.createSystemDiscussion(reference);
    reference.text = '后来选中的内容'; bridge.status.selection = reference;
    const second = await service.createSystemDiscussion(target('target-2'));
    await Promise.all([first, second].map(async conversation => {
      await service.send({ id: conversation.id, text: '解释' });
      while (conversation.activeTurn) await once(service, 'event');
    }));
    assert.notEqual(first.threadId, second.threadId);
    assert.equal(first.systemTarget.text, '原文');
    assert.equal(Object.hasOwn(first, 'mode'), false);
    const requests = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse);
    const starts = requests.filter(item => item.method === 'turn/start');
    assert.equal(starts.length, 2);
    for (const request of starts) {
      assert.equal(request.params.sandboxPolicy, undefined);
      assert.equal(request.params.approvalPolicy, undefined);
      assert.ok(request.params.outputSchema);
      assert.equal(JSON.parse(request.params.input[0].text).immutableReference.text, '原文');
    }
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('browser opening waits for a question and explicitly continues the chosen discussion without Office capture', () => fixture(async ({ directory, service, bridge, calls }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  const reference = { id: 'browser', app: 'Chrome', bundleId: 'com.google.Chrome', adapter: 'browser',
    document: '产品讨论', url: 'https://example.com/discussion', label: '网页选区', writable: false,
    text: '产品：在原文旁分析。\n\n开发：保留选文并继续追问。', capturedAt: 1 };
  bridge.fileContext = async () => { throw new Error('网页讨论不应读取当前 Office 文件'); };
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const page = { text: `${reference.text}\n验收：先保证选区读取和追问。`, capturedAt: 2 };
    const first = await service.createSystemDiscussion(reference);
    const captures = [first, await service.createSystemDiscussion({ ...reference, id: 'new-token', page }, first.id)];
    assert.equal(captures[0].id, captures[1].id);
    const conversation = captures[0];
    assert.equal(conversation.messages.length, 0);
    assert.equal(conversation.activeTurn, undefined);
    assert.equal(conversation.threadId, undefined);
    assert.deepEqual(conversation.systemTarget.page, page);
    await service.saveSystemDraft({ id: conversation.id, text: '解释这段内容' });
    assert.equal(conversation.messages.length, 0);
    await service.send({ id: conversation.id, text: '解释这段内容' });
    await waitTurn(service, conversation);
    assert.equal(conversation.error, undefined);
    assert.equal(conversation.messages.filter(item => item.role === 'user').length, 1);
    assert.equal(conversation.messages.at(-1).systemProposal, undefined);
    const updated = { text: `${page.text}\n补充：保留完整网页上下文。`, capturedAt: 3 };
    const reopened = await service.createSystemDiscussion({ ...reference, page: updated }, conversation.id);
    assert.equal(reopened.id, conversation.id);
    assert.equal(conversation.messages.length, 2);
    const thread = conversation.threadId;
    await service.send({ id: conversation.id, text: '应该先做哪一步？' });
    await waitTurn(service, conversation);
    assert.equal(conversation.threadId, thread);
    assert.equal(Object.hasOwn(conversation, 'mode'), false);
    assert.equal(calls.length, 0);
    const requests = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse);
    const starts = requests.filter(item => item.method === 'turn/start');
    assert.equal(starts.length, 2);
    for (const [index, start] of starts.entries()) {
      assert.equal(start.params.sandboxPolicy, undefined);
      const input = JSON.parse(start.params.input[0].text);
      assert.equal(input.immutableReference.text, reference.text);
      assert.equal(input.immutableReference.url, reference.url);
      assert.deepEqual(input.immutableReference.page, index ? updated : page);
      assert.match(input.responseInstruction, /replacement 必须为 null/);
      assert.match(input.responseInstruction, /网页搜索工具/);
    }
    const threads = requests.filter(item => item.method === 'thread/start' || item.method === 'thread/resume');
    assert.equal(threads[0].params.config, undefined);
    const otherPage = await service.createSystemDiscussion({ ...reference, id: 'other-page', url: 'https://example.com/other' });
    assert.notEqual(otherPage.id, conversation.id);
    const reload = new Store(directory); await reload.load();
    assert.equal(reload.state.conversations.find(item => item.id === conversation.id).systemTarget.text, reference.text);
    assert.deepEqual(reload.state.conversations.find(item => item.id === conversation.id).systemTarget.page, updated);
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('browser questions can retry after a failed connection or invalid reply', () => fixture(async ({ service }) => {
  const reference = { ...target(), adapter: 'browser', writable: false };
  const conversation = await service.createSystemDiscussion(reference);
  await assert.rejects(service.send({ id: conversation.id, text: '解释这段内容' }), /连接/);
  assert.equal(conversation.activeTurn, undefined);
  await service.connect(resolve('tests/fake-codex.mjs'));
  await service.send({ id: conversation.id, text: '解释这段内容' });
  await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
  assert.equal(conversation.messages.at(-1).status, 'completed');
  assert.equal(conversation.messages.filter(item => item.role === 'user').length, 1);
  await service.send({ id: conversation.id, text: 'INVALID_REWRITE' });
  await waitTurn(service, conversation);
  assert.match(conversation.error, /有效的讨论回复/);
  await service.send({ id: conversation.id, text: '请重新解释' });
  await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
}));
test('different webpage selections keep per-turn references and the same thread; explicit new starts separately', () => fixture(async ({ directory, service, store }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'choice-rpc.jsonl');
  const a = { ...target('a'), app: 'Chrome', adapter: 'browser', writable: false, text: '第一段内容',
    url: 'https://example.com/a', page: { text: '第一篇网页正文', capturedAt: 1 } };
  const b = { ...a, id: 'b', text: '第二段内容', url: 'https://example.com/b', page: { text: '第二篇网页正文', capturedAt: 2 } };
  let resumed;
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.createSystemDiscussion(a);
    await service.saveSystemView({ selectedId: item.id });
    assert.equal(currentSystemDiscussion(store.state).id, item.id);
    await service.send({ id: item.id, text: '解释第一段' }); await waitTurn(service, item);
    const thread = item.threadId, oldMessages = structuredClone(item.messages);
    const same = await service.createSystemDiscussion(b, item.id);
    assert.equal(same.id, item.id); assert.equal(same.threadId, thread);
    assert.deepEqual(same.messages, oldMessages);
    assert.equal(same.systemTarget.text, b.text);
    assert.equal(same.activeTurn, undefined);
    await service.send({ id: item.id, text: '比较这两段' }); await waitTurn(service, item);
    const fresh = await service.createSystemDiscussion(b);
    assert.notEqual(fresh.id, item.id); assert.equal(fresh.threadId, undefined); assert.deepEqual(fresh.messages, []);
    await service.send({ id: fresh.id, text: '独立解释第二段' }); await waitTurn(service, fresh);
    assert.notEqual(fresh.threadId, thread);
    assert.deepEqual(item.messages.filter(message => message.role === 'user').map(message => message.systemTarget), [a, b]);
    await service.close();
    const reload = new Store(directory); await reload.load();
    resumed = new Service(reload); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const restored = reload.state.conversations.find(value => value.id === item.id);
    await resumed.send({ id: item.id, text: '继续第二段' }); await waitTurn(resumed, restored);
    assert.equal(restored.threadId, thread);
    assert.deepEqual(restored.messages.filter(message => message.role === 'user').map(message => message.systemTarget), [a, b, b]);
    const turns = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse).filter(value => value.method === 'turn/start');
    assert.deepEqual(turns.map(value => JSON.parse(value.params.input[0].text).immutableReference.text), [a.text, b.text, b.text, b.text]);
  } finally {
    await resumed?.close();
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
  }
}));
test('automatic following freezes before async pin, keeps steering on the original reference and preserves history', () => fixture(async ({ directory, service, bridge }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'follow-rpc.jsonl');
  const a = { ...target('follow-a'), adapter: 'browser', writable: false, text: '第一段', url: 'https://example.com/a' };
  const b = { ...a, id: 'follow-b', text: '第二段', url: 'https://example.com/b' };
  const pinned = [];
  bridge.status.following = true; bridge.status.selectionState = 'selected'; bridge.status.selection = a;
  bridge.pin = async id => {
    pinned.push(id);
    // The next monitor event can arrive while enrichment is pending.
    bridge.status.selection = b;
    return { ...(id === a.id ? a : b), page: { text: id === a.id ? '第一篇正文' : '第二篇正文', capturedAt: 2 } };
  };
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.createSystemDiscussion();
    assert.equal(item.messages.length, 0);
    await service.send({ id: item.id, text: 'WAIT', followSelection: true });
    const thread = item.threadId;
    bridge.status.selectionState = 'unknown'; bridge.status.selectionError = '读取失败';
    await service.send({ id: item.id, text: '继续第一段', followSelection: true }); await waitTurn(service, item);
    assert.deepEqual(item.messages.filter(message => message.role === 'user').map(message => message.systemTarget.text), [a.text, a.text]);
    assert.deepEqual(pinned, [a.id]);
    bridge.status.selectionState = 'selected'; bridge.status.selectionError = undefined;
    await service.send({ id: item.id, text: '解释第二段', followSelection: true }); await waitTurn(service, item);
    assert.equal(item.threadId, thread);
    assert.deepEqual(pinned, [a.id, b.id]);
    assert.deepEqual(item.messages.filter(message => message.role === 'user').map(message => message.systemTarget.text), [a.text, a.text, b.text]);
    const starts = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse).filter(item => item.method === 'turn/start');
    assert.deepEqual(starts.map(item => JSON.parse(item.params.input[0].text).immutableReference.page.text), ['第一篇正文', '第二篇正文']);
    await service.store.save();
    const reload = new Store(directory); await reload.load();
    assert.deepEqual(reload.state.conversations.find(value => value.id === item.id).messages.filter(value => value.role === 'user').map(value => value.systemTarget.text), [a.text, a.text, b.text]);
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('unknown selection blocks stale sends; confirmed empty removes the old reference and pin failures can retry', () => fixture(async ({ directory, service, bridge }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'follow-errors.jsonl');
  const reference = { ...target('follow-error'), adapter: 'browser', writable: false };
  bridge.status.following = true; bridge.status.selection = reference;
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const item = await service.createSystemDiscussion(reference);
    bridge.status.selectionState = 'unknown'; bridge.status.selectionError = '辅助功能读取失败';
    await assert.rejects(service.send({ id: item.id, text: '解释', followSelection: true }), /当前选区未确认/);
    assert.equal(item.messages.length, 0);
    bridge.status.selectionState = 'selected';
    bridge.pin = async () => { throw new Error('网页已切换'); };
    await assert.rejects(service.send({ id: item.id, text: '解释', followSelection: true }), /网页已切换/);
    assert.equal(item.activeTurn, undefined);
    bridge.pin = async () => reference;
    await service.send({ id: item.id, text: '重试', followSelection: true }); await waitTurn(service, item);
    assert.equal(item.error, undefined);
    bridge.status.selectionState = 'empty'; bridge.status.selection = undefined;
    await service.send({ id: item.id, text: '独立问题', followSelection: true }); await waitTurn(service, item);
    assert.equal(item.systemTarget, undefined);
    assert.equal(item.systemFile, undefined);
    assert.equal(item.messages.filter(value => value.role === 'user').at(-1).systemTarget, undefined);
    const starts = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse).filter(item => item.method === 'turn/start');
    assert.equal(starts.length, 2);
    assert.equal(starts[1].params.outputSchema, undefined);
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('automatic following never replaces a fixed screenshot or its focus, even when live selection is unknown', () => fixture(async ({ directory, service, bridge }) => {
  const { PNG } = require('pngjs');
  const path = join(directory, 'fixed.png');
  const png = new PNG({ width: 30, height: 30 }); png.data.fill(255);
  await writeFile(path, PNG.sync.write(png));
  const reference = { ...target('fixed'), adapter: 'screenshot', writable: false, text: '',
    visual: { images: [path], capturedAt: 1, scope: 'region', size: { width: 30, height: 30 }, focus: [{ x: 2, y: 2, width: 10, height: 10 }] } };
  await service.connect(resolve('tests/fake-codex.mjs'));
  const item = await service.createSystemDiscussion(reference);
  bridge.status.following = true; bridge.status.selectionState = 'unknown'; bridge.status.selectionError = '读不到新网页';
  bridge.status.selection = { ...target('unrelated'), adapter: 'browser', text: '另一篇文章' };
  bridge.pin = async () => { assert.fail('Screenshot must not pin a live selection'); };
  await service.send({ id: item.id, text: '解释红框', followSelection: true }); await waitTurn(service, item);
  assert.equal(item.error, undefined);
  const user = item.messages.find(value => value.role === 'user');
  assert.equal(user.systemTarget.id, reference.id);
  assert.deepEqual(user.systemTarget.visual.focus, reference.visual.focus);
  assert.equal(user.images[0], path);
  assert.equal(item.systemTarget.id, reference.id);
}));
test('explicit continuation never creates a replacement on missing, busy or failed-save targets', () => fixture(async ({ service, store }) => {
  const a = { ...target(), adapter: 'browser', writable: false };
  const item = await service.createSystemDiscussion(a);
  const b = { ...a, id: 'new', text: '新选文' }, count = store.state.conversations.length;
  await assert.rejects(service.createSystemDiscussion(b, 'deleted'), /找不到会话/);
  item.activeTurn = 'running';
  await assert.rejects(service.createSystemDiscussion(b, item.id), /等待/);
  item.activeTurn = undefined;
  const save = store.save.bind(store);
  store.save = async () => { throw new Error('disk failed'); };
  await assert.rejects(service.createSystemDiscussion(b, item.id), /disk failed/);
  assert.deepEqual(item.systemTarget, a);
  await assert.rejects(service.createSystemDiscussion(b), /disk failed/);
  assert.equal(store.state.conversations.length, count);
  store.save = save;
  assert.equal((await service.createSystemDiscussion(b, item.id)).id, item.id);
  assert.equal(item.messages.length, 0);
  assert.equal(store.state.conversations.length, count);
}));
test('window fallback retains shortcut snapshots per question and updates only on explicit capture', () => fixture(async ({ directory, service, bridge }) => {
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  const reference = { ...target('window'), app: 'Calculator', bundleId: 'com.apple.calculator', adapter: 'accessibility',
    text: '', label: '当前窗口', writable: false, window: { id: 7, pid: 123, startedAt: 1 },
    visual: { images: [], capturedAt: 1, bounds: { x: 1, y: 2, width: 300, height: 400 } } };
  let captures = 0;
  bridge.fileContext = async () => { throw new Error('窗口讨论不能读取前台 Office 文件'); };
  bridge.visualContext = async selected => {
    assert.deepEqual(selected.window, reference.window);
    const path = join(directory, `window-${++captures}.png`);
    await writeFile(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64'));
    return { ...selected, visual: { ...reference.visual, images: [path], text: `当前值 ${captures}`, capturedAt: captures + 1 } };
  };
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const opened = await bridge.visualContext(reference);
    const conversation = await service.createSystemDiscussion(opened);
    assert.equal(conversation.threadId, undefined);
    assert.equal(conversation.messages.length, 0);
    await service.saveSystemDraft({ id: conversation.id, text: '解释这个界面' });
    assert.equal(captures, 1);
    bridge.status.selection = { ...target(), window: { id: 99, pid: 999, startedAt: 9 } };
    await service.send({ id: conversation.id, text: '解释这个界面' });
    await waitTurn(service, conversation);
    assert.equal(captures, 1);
    const thread = conversation.threadId;
    const reopened = await service.createSystemDiscussion({ ...await bridge.visualContext(reference), id: 'fresh-token' }, conversation.id);
    assert.equal(reopened.id, conversation.id);
    assert.equal(conversation.systemTarget.id, 'fresh-token');
    await service.send({ id: conversation.id, text: '现在是什么？' });
    await waitTurn(service, conversation);
    assert.equal(conversation.threadId, thread);
    const requests = (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse);
    const starts = requests.filter(item => item.method === 'turn/start');
    assert.equal(starts.length, 2);
    for (const [i, start] of starts.entries()) {
      const context = JSON.parse(start.params.input[0].text);
      assert.equal(context.immutableReference.text, '');
      assert.equal(context.immutableReference.visual.text, `当前值 ${i + 1}`);
      assert.deepEqual(start.params.input.slice(1), [{ type: 'localImage', path: join(directory, `window-${i + 1}.png`) }]);
      assert.equal(start.params.sandboxPolicy, undefined);
      assert.match(context.responseInstruction, /replacement 必须为 null/);
    }
    assert.notEqual((await service.createSystemDiscussion({ ...opened, window: { ...reference.window, id: 8 } })).id, conversation.id);
    const reload = new Store(directory); await reload.load();
    const restored = reload.state.conversations.find(item => item.id === conversation.id);
    assert.deepEqual(restored.systemTarget.window, reference.window);
    assert.deepEqual(restored.messages.filter(item => item.role === 'user').map(item => item.images),
      [[join(directory, 'window-1.png')], [join(directory, 'window-2.png')]]);
    const resumed = new Service(reload, bridge);
    try {
      await service.close();
      await resumed.connect(resolve('tests/fake-codex.mjs'));
      await resumed.send({ id: restored.id, text: '恢复后继续' });
      await waitTurn(resumed, restored);
      assert.equal(restored.threadId, thread);
      assert.equal(restored.systemTarget.visual.text, '当前值 2');
      assert.equal(captures, 2);
      assert.deepEqual(restored.messages.filter(item => item.role === 'user').at(-1).images, [join(directory, 'window-2.png')]);
    } finally { await resumed.close(); }
  } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
}));
test('existing window snapshots remain usable without live screen permission; model and image checks remain', () => fixture(async ({ directory, service, bridge }) => {
  const path = join(directory, 'window.png'); await writeFile(path, 'fixture');
  const selected = { ...target(), adapter: 'accessibility', text: '', writable: false,
    window: { id: 1, pid: 2, startedAt: 3 }, visual: { images: [path], capturedAt: 1, bounds: { x: 0, y: 0, width: 20, height: 20 } } };
  await service.connect(resolve('tests/fake-codex.mjs'));
  const conversation = await service.createSystemDiscussion(selected);
  bridge.visualContext = async () => { throw new Error('屏幕录制权限未授权'); };
  service.runtime.models[0].images = false;
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /模型不支持图片/);
  service.runtime.models[0].images = true;
  await service.send({ id: conversation.id, text: '解释' });
  await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
  await rm(path);
  const count = conversation.messages.length;
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /截图文件已丢失/);
  assert.equal(conversation.messages.length, count);
}));
test('explicit application journals the original target, preserves history, and cannot apply twice', () => fixture(async ({ directory, service, store, bridge, calls }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation);
  const other = suggestion(conversation, 'other');
  bridge.apply = async (...args) => {
    const saved = JSON.parse(await readFile(join(directory, 'state.json'), 'utf8'));
    assert.equal(saved.conversations.find(item => item.id === conversation.id).messages[0].systemProposal.status, 'applying');
    calls.push(args);
  };
  const results = await Promise.allSettled([apply(service, conversation, proposal), apply(service, conversation, proposal)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].id, 'target-1');
  assert.equal(proposal.status, 'applied');
  assert.equal(other.status, 'conflict');
  assert.equal(conversation.systemTarget.text, '原文');
  const reload = new Store(directory); await reload.load();
  assert.equal(reload.state.conversations.find(item => item.id === conversation.id).messages[0].systemProposal.status, 'applied');
  assert.equal(store.state.conversations.includes(conversation), true);
}));
test('stale native target rejects application and records conflict', () => fixture(async ({ service, bridge }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation);
  bridge.apply = async () => { throw new Error('原文已变化，请重新选择'); };
  await assert.rejects(apply(service, conversation, proposal), /已变化/);
  assert.equal(proposal.status, 'conflict');
  await assert.rejects(apply(service, conversation, proposal), /重新选择/);
}));
test('failure before write remains retryable after permission is granted', () => fixture(async ({ service, bridge, calls }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation);
  bridge.apply = async () => { throw new Error('辅助功能权限已撤销'); };
  await assert.rejects(apply(service, conversation, proposal), /权限/);
  assert.equal(proposal.status, 'ready');
  bridge.apply = async (...args) => { calls.push(args); };
  await apply(service, conversation, proposal);
  assert.equal(calls.length, 1); assert.equal(proposal.status, 'applied');
}));
test('failed application journal prevents native writes', () => fixture(async ({ service, store, calls }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation), save = store.save.bind(store);
  store.save = async () => { throw new Error('disk full'); };
  await assert.rejects(apply(service, conversation, proposal), /disk full/);
  store.save = save;
  assert.equal(calls.length, 0); assert.equal(proposal.status, 'ready');
}));
test('persist failure after native write prevents repeated application and reload marks uncertainty', () => fixture(async ({ directory, service, store, bridge }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation), save = store.save.bind(store);
  bridge.apply = async () => { store.save = async () => { throw new Error('disk full'); }; };
  await assert.rejects(apply(service, conversation, proposal), /已写入原应用.*历史保存失败/);
  assert.equal(proposal.status, 'applied');
  await assert.rejects(apply(service, conversation, proposal), /已应用/);
  const reload = new Store(directory); await reload.load();
  assert.equal(reload.state.conversations.find(item => item.id === conversation.id).messages[0].systemProposal.status, 'uncertain');
  store.save = save;
}));
test('unconfirmed writes and deleted system discussions retain no retry or draft residue', () => fixture(async ({ service, store, bridge }) => {
  const conversation = await service.createSystemDiscussion(target()), proposal = suggestion(conversation);
  bridge.apply = async () => { throw new Error('回写结果未确认，请检查原应用后重新选择'); };
  await assert.rejects(apply(service, conversation, proposal), /未确认/);
  assert.equal(proposal.status, 'uncertain');
  store.state.systemDrafts = { [conversation.id]: '草稿', keep: '保留' };
  const deleted = await service.deleteConversation(conversation.id);
  assert.ok(deleted.proposalIds.includes(proposal.id));
  assert.deepEqual(store.state.systemDrafts, { keep: '保留' });
}));
const fileContext = path => ({
  path, format: 'xlsx', app: 'Excel', bundleId: 'com.microsoft.Excel', capturedAt: Date.now(),
  selection: { kind: 'excel', label: '数据!G2', sheet: '数据', ranges: ['$G$2'], usedRange: '$A$1:$G$8' }
});
const officeTarget = file => ({ ...target(), app: file.app, bundleId: file.bundleId, adapter: file.selection.kind,
  document: file.path, label: file.selection.label, text: file.selection.text ?? '', file });
async function fileFixture(work, format = 'xlsx') {
  await fixture(async context => {
    const oldLog = process.env.FAKE_RPC_LOG;
    process.env.FAKE_RPC_LOG = join(context.directory, 'rpc.jsonl');
    try {
      const path = join(context.directory, `book.${format}`);
      await writeFile(path, '其他列的数据与公式');
      const file = { ...fileContext(path), format,
        ...(format === 'docx' ? { app: 'Word', bundleId: 'com.microsoft.Word' } : {}) }, captured = [];
      context.bridge.fileContext = async (_target, save) => { captured.push(save); return structuredClone(file); };
      await context.service.connect(resolve('tests/fake-codex.mjs'));
      await work({ ...context, file, captured });
    } finally { if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG; }
  });
}
const waitTurn = async (service, conversation) => { while (conversation.activeTurn) await once(service, 'event'); };
async function recoveryFixture(work) {
  await fixture(async context => {
    const file = { ...fileContext(join(context.directory, 'book.docx')), format: 'docx', app: 'Word', bundleId: 'com.microsoft.Word' };
    await writeFile(file.path, 'Word document');
    const conversation = await context.service.createSystemDiscussion(officeTarget(file));
    conversation.messages.push(
      { id: 'recovery-user', role: 'user', text: '修改表格', turnId: 'recovery-turn', systemFile: structuredClone(file), status: 'completed', createdAt: 1, version: 1 },
      { id: 'recovery-answer', role: 'assistant', text: '已修改', turnId: 'recovery-turn', status: 'completed', createdAt: 2, version: 1,
        fileEdit: { path: file.path, changed: true, status: 'error', reason: 'refresh', error: '无法刷新 Word 窗口' } }
    );
    await work({ ...context, conversation, file, answer: conversation.messages.at(-1),
      input: { conversationId: conversation.id, messageId: 'recovery-answer', action: 'retry' } });
  });
}
test('file read errors can retry safely without forcing reopen; results survive restart', () => recoveryFixture(async ({ service, bridge, conversation, answer, input, directory, file }) => {
  const before = await readFile(file.path), calls = [];
  bridge.refreshFile = async (...args) => { calls.push(args); return { status: 'refreshed', method: 'reopened' }; };
  const result = await service.refreshSystemFile(input);
  assert.equal(result.status, 'refreshed'); assert.equal(result.error, undefined);
  assert.equal(calls.length, 1); assert.equal(calls[0].length, 1);
  assert.deepEqual(calls[0][0], file); assert.deepEqual(await readFile(file.path), before);
  assert.equal(answer.fileEdit, result); assert.equal(conversation.messages.length, 2);
  await service.store.save();
  const reload = new Store(directory); await reload.load();
  assert.equal(reload.state.conversations.find(item => item.id === conversation.id).messages.at(-1).fileEdit.status, 'refreshed');
  await service.refreshSystemFile(input);
  assert.equal(calls.length, 1);
}));
test('file recovery rejects stale messages, switched files and invalid actions before touching Office', () => recoveryFixture(async ({ service, bridge, conversation, answer, input, file }) => {
  bridge.refreshFile = async () => { assert.fail('Invalid recovery must not reach Office'); };
  await assert.rejects(service.refreshSystemFile({ ...input, action: 'force' }), /请求无效/);
  await assert.rejects(service.refreshSystemFile({ ...input, messageId: 'recovery-user' }), /失效/);
  conversation.systemFile = { ...file, path: `${file.path}.other.docx` };
  await assert.rejects(service.refreshSystemFile(input), /失效/);
  conversation.systemFile = file;
  conversation.messages.push({ ...answer, id: 'newer-answer' });
  await assert.rejects(service.refreshSystemFile(input), /失效/);
}));
test('file recovery cannot race active turns or another writer in the same directory', () => recoveryFixture(async ({ service, bridge, conversation, input, file }) => {
  bridge.refreshFile = async () => { assert.fail('A busy directory must not reach Office'); };
  conversation.activeTurn = 'active';
  await assert.rejects(service.refreshSystemFile(input), /任务完成/);
  delete conversation.activeTurn;
  const workspace = await service.addWorkspace(resolve(file.path, '..'));
  service.writing.add(workspace.id);
  await assert.rejects(service.refreshSystemFile(input), /已有修改任务/);
  service.writing.delete(workspace.id);
}));
test('Excel shortcut passes the xlwings runtime and full workbook target without save or refresh', () => fileFixture(async ({ service, bridge, file, captured, calls, directory }) => {
  const conversation = await service.createSystemDiscussion(officeTarget(file));
  let refreshes = 0;
  bridge.refreshFile = async current => { assert.equal(current.path, file.path); refreshes++; return { status: 'refreshed' }; };
  await service.send({ id: conversation.id, text: 'EDIT:已填写G2' });
  await waitTurn(service, conversation);
  assert.equal(await readFile(file.path, 'utf8'), '其他列的数据与公式');
  assert.equal(Object.hasOwn(conversation, 'mode'), false);
  assert.equal(conversation.messages.at(-1).systemProposal, undefined);
  assert.equal(conversation.messages.at(-1).fileEdit, undefined);
  assert.equal(refreshes, 0); assert.equal(calls.length, 0);
  assert.deepEqual(captured, []);
  const requests = (await readFile(join(directory, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const turn = requests.find(item => item.method === 'turn/start');
  assert.equal(turn.params.outputSchema, undefined);
  assert.equal(turn.params.sandboxPolicy, undefined);
  assert.equal(turn.params.approvalPolicy, undefined);
  const context = JSON.parse(turn.params.input[0].text);
  assert.equal(context.kind, 'Aside live Excel editing');
  assert.match(context.python, /excel\/python\/bin\/aside-python$/);
  assert.match(context.executionInstruction, /xlwings/);
  assert.match(context.responseInstruction, /尚未保存/);
  assert.ok((await realpath(context.scratchDirectory)).startsWith(await realpath(directory)));
  assert.deepEqual(context.document.selection.ranges, ['$G$2']);
  assert.equal(context.document.path, file.path);
  assert.ok(conversation.messages.at(-1).text.includes(file.path));
}));
test('Excel turns retain selection until another shortcut and omit file refresh results', () => fileFixture(async ({ service, file, captured }) => {
  const selection = { ...target(), text: '', file };
  const conversation = await service.createSystemDiscussion(selection);
  await service.send({ id: conversation.id, text: '解释' }); await waitTurn(service, conversation);
  assert.equal(conversation.messages.at(-1).fileEdit, undefined);
  file.selection.ranges = ['$A$1:$B$2', '$G:$G', '$4:$4'];
  await service.send({ id: conversation.id, text: '解释' }); await waitTurn(service, conversation);
  assert.ok(conversation.messages.at(-1).text.includes(file.path));
  assert.deepEqual(conversation.systemFile.selection.ranges, ['$G$2']);
  assert.deepEqual(captured, []);
  await service.createSystemDiscussion({ ...selection, id: 'next-selection' }, conversation.id);
  await service.send({ id: conversation.id, text: '解释新的选区' }); await waitTurn(service, conversation);
  assert.match(conversation.messages.at(-1).text, /\$A\$1:\$B\$2,\$G:\$G,\$4:\$4/);
  assert.deepEqual(conversation.systemFile.selection.ranges, file.selection.ranges);
  assert.equal(conversation.systemTarget.text, '');
}));
test('saving Office preserves the exact shortcut selection even if the current selection changes', () => fileFixture(async ({ service, file, bridge }) => {
  const selected = officeTarget(file);
  bridge.fileContext = async (_target, save) => {
    assert.equal(save, true);
    file.selection.ranges = ['$H$9'];
    file.selection.label = '数据!H9';
    return file;
  };
  const conversation = await service.createSystemDiscussion(selected);
  assert.deepEqual(conversation.systemFile.selection.ranges, ['$G$2']);
  assert.equal(conversation.systemFile.selection.label, '数据!G2');
  assert.deepEqual(conversation.systemTarget.file.selection.ranges, ['$G$2']);
  assert.equal(conversation.messages.length, 0);
  await service.send({ id: conversation.id, text: '解释' }); await waitTurn(service, conversation);
  assert.match(conversation.messages.at(-1).text, /\$G\$2/);
}, 'docx'));
test('automatic Office following reads no file on selection changes and sends the frozen Excel range', () => fileFixture(async ({ service, bridge, file, captured }) => {
  const item = await service.createSystemDiscussion(officeTarget(file));
  const original = structuredClone(item.systemFile);
  file.selection.ranges = ['$H$9']; file.selection.label = '数据!H9';
  bridge.status.following = true; bridge.status.selectionState = 'selected';
  bridge.status.selection = officeTarget(file);
  bridge.pin = async () => {
    const result = structuredClone(bridge.status.selection);
    bridge.status.selection = officeTarget({ ...file, selection: { ...file.selection, ranges: ['$J$3'] } });
    return result;
  };
  assert.deepEqual(captured, []);
  assert.deepEqual(item.systemFile, original);
  await service.send({ id: item.id, text: '解释新选区', followSelection: true }); await waitTurn(service, item);
  assert.deepEqual(item.messages.find(value => value.role === 'user').systemFile.selection.ranges, ['$H$9']);
  assert.deepEqual(item.systemFile.selection.ranges, ['$H$9']);
  assert.deepEqual(captured, []);
}));
test('follow-ups ignore the foreground file; a shortcut updates the same thread and survives restart', () => fileFixture(async ({ directory, service, file, bridge, captured }) => {
  const conversation = await service.createSystemDiscussion(officeTarget(file));
  await service.send({ id: conversation.id, text: '解释' }); await waitTurn(service, conversation);
  const thread = conversation.threadId, original = structuredClone(file);
  const next = join(directory, 'next'); await mkdir(next); file.path = join(next, 'new.xlsx'); await writeFile(file.path, '新文件');
  await service.send({ id: conversation.id, text: '继续解释' }); await waitTurn(service, conversation);
  assert.equal(conversation.systemFile.path, original.path);
  assert.ok(conversation.messages.at(-1).text.includes(original.path));
  assert.deepEqual(captured, []);
  await service.saveSystemDraft({ id: conversation.id, text: '新文件的追问' });
  const history = structuredClone(conversation.messages);
  conversation.error = '上一份文件的失败';
  await service.createSystemDiscussion(officeTarget(file), conversation.id);
  assert.deepEqual(conversation.messages, history);
  assert.equal(conversation.error, undefined);
  assert.equal(service.store.state.systemDrafts[conversation.id], '新文件的追问');
  await service.send({ id: conversation.id, text: '解释新文件' }); await waitTurn(service, conversation);
  assert.equal(conversation.threadId, thread);
  assert.equal(conversation.error, undefined);
  assert.ok(conversation.messages.at(-1).text.includes(file.path));
  assert.deepEqual(captured, []);
  await service.store.save();
  const restored = new Store(directory); await restored.load();
  const resumed = new Service(restored, bridge);
  bridge.fileContext = async () => { throw new Error('普通追问不应读取前台文档'); };
  try {
    await service.close(); await resumed.connect(resolve('tests/fake-codex.mjs'));
    const item = restored.state.conversations.find(item => item.id === conversation.id);
    await resumed.send({ id: item.id, text: '重启后继续' }); await waitTurn(resumed, item);
    assert.equal(item.threadId, thread);
    assert.equal(item.systemFile.path, file.path);
    assert.ok(item.messages.at(-1).text.includes(file.path));
    const requests = (await readFile(join(directory, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(requests.filter(item => item.method === 'turn/start').map(item =>
      JSON.parse(item.params.input[0].text).document.path), [original.path, original.path, file.path, file.path]);
  } finally { await resumed.close(); }
}));
test('opening the assistant without shortcut context never detects or saves foreground Office files', () => fileFixture(async ({ service, bridge, captured, file }) => {
  const conversation = await service.createSystemDiscussion();
  bridge.fileContext = async () => { throw new Error('不应探测 Office'); };
  await service.send({ id: conversation.id, text: '解释 MVCC' }); await waitTurn(service, conversation);
  assert.equal(conversation.systemFile, undefined);
  assert.equal(conversation.messages.at(-1).fileEdit, undefined);
  assert.equal(conversation.error, undefined);
  assert.deepEqual(captured, []);
  assert.equal(await readFile(file.path, 'utf8'), '其他列的数据与公式');
}));
test('Office selections continue the selected discussion and preserve history; new is explicit', () => fixture(async ({ service, store }) => {
  const file = fileContext('/tmp/report.xlsx'), selection = { ...target(), text: '', file };
  const first = await service.createSystemDiscussion(selection);
  await service.saveSystemDraft({ id: first.id, text: '继续追问' });
  first.messages.push({ id: 'question', role: 'user', text: '单位改成 GB', createdAt: Date.now() + 100, status: 'completed' });
  first.threadId = 'existing-thread';
  const history = structuredClone(first.messages);
  await service.saveSystemView({ selectedId: first.id });
  const other = { ...selection, id: 'new-token', file: { ...file, selection: { ...file.selection, ranges: ['$G$3'] } } };
  const second = await service.createSystemDiscussion(other, currentSystemDiscussion(store.state)?.id);
  assert.equal(second.id, first.id);
  assert.equal(second.threadId, 'existing-thread');
  assert.deepEqual(second.messages, history);
  assert.deepEqual(second.systemFile.selection.ranges, ['$G$3']);
  const fresh = { ...selection, id: 'different-token', file: { ...file, capturedAt: 999 } };
  const reused = await service.createSystemDiscussion(fresh, currentSystemDiscussion(store.state)?.id);
  assert.equal(reused.id, first.id);
  assert.deepEqual(reused.systemFile.selection.ranges, file.selection.ranges);
  assert.equal(store.state.systemDrafts[first.id], '继续追问');
  const explicit = await service.createSystemDiscussion(selection);
  assert.notEqual(explicit.id, first.id);
  assert.equal(explicit.threadId, undefined);
  assert.deepEqual(explicit.messages, []);
  await service.saveSystemView({ selectedId: explicit.id });
  assert.equal(currentSystemDiscussion(store.state).id, explicit.id);
  assert.equal(discussionTitle(first), '单位改成 GB');
  assert.equal(discussionDirectory(store.state)[0].id, first.id);
  assert.deepEqual(discussionDirectory(store.state, 'GB report').map(item => item.id), [first.id]);
  assert.equal(discussionDirectory(store.state, '', '/tmp/other.xlsx').length, 0);
  assert.equal(discussionStatus(first), '已完成');
  first.activeTurn = 'running'; assert.equal(discussionStatus(first), '进行中');
  first.activeTurn = undefined; first.error = '失败'; assert.equal(discussionStatus(first), '未完成');
}));
test('assistant view persists selection and positions, and deletion rolls back view on save failure', () => fixture(async ({ service, store, directory }) => {
  const first = await service.createSystemDiscussion(), second = await service.createSystemDiscussion();
  await service.saveSystemView({ selectedId: first.id, id: first.id, position: 128 });
  await service.saveSystemView({ id: second.id, position: 256 });
  const reload = new Store(directory); await reload.load();
  assert.deepEqual(reload.state.systemView, { selectedId: first.id, positions: { [first.id]: 128, [second.id]: 256 } });
  await assert.rejects(service.saveSystemView({ id: first.id, position: -1 }), /无效/);
  const save = store.save.bind(store);
  store.save = async () => { throw new Error('injected view save failure'); };
  await assert.rejects(service.deleteConversation(first.id), /save failure/);
  assert.equal(store.state.systemView.selectedId, first.id);
  assert.equal(store.state.systemView.positions[first.id], 128);
  store.save = save;
  await service.deleteConversation(first.id);
  assert.equal(store.state.systemView.selectedId, undefined);
  assert.deepEqual(store.state.systemView.positions, { [second.id]: 256 });
  await service.saveSystemView({ selectedId: second.id });
  assert.equal(store.state.systemView.selectedId, second.id);
}));
test('Office steering keeps the running file context without recapturing another document', () => fileFixture(async ({ service, bridge, file }) => {
  const conversation = await service.createSystemDiscussion(officeTarget(file));
  await service.send({ id: conversation.id, text: 'WAIT' });
  const turnId = conversation.activeTurn, threadId = conversation.threadId;
  bridge.fileContext = async () => { throw new Error('不能重新读取已切换的 Office 文件'); };
  await assert.rejects(service.createSystemDiscussion(officeTarget({ ...file, path: '/tmp/other.xlsx' }), conversation.id), /回答完成/);
  await service.send({ id: conversation.id, text: '继续解释原文件' });
  await waitTurn(service, conversation);
  const added = conversation.messages.filter(message => message.role === 'user').at(-1);
  assert.equal(added.turnId, turnId);
  assert.equal(conversation.threadId, threadId);
  assert.equal(added.systemFile.path, file.path);
  assert.notEqual(added.systemFile, conversation.systemFile);
  assert.equal(conversation.error, undefined);
}));
test('document directory writer stays locked until Office refresh finishes; failures release it', () => fileFixture(async ({ service, bridge, file }) => {
  const first = await service.createSystemDiscussion(officeTarget(file)), second = await service.createSystemDiscussion(officeTarget(file));
  let release, entered;
  const refreshing = new Promise(resolve => { entered = resolve; });
  bridge.refreshFile = async () => { entered(); return new Promise(resolve => { release = () => resolve({ status: 'refreshed' }); }); };
  await service.send({ id: first.id, text: 'EDIT:修改' }); await refreshing;
  await assert.rejects(service.send({ id: second.id, text: '解释' }), /已有修改任务/);
  assert.equal((await service.createSystemDiscussion(officeTarget(file), second.id)).id, second.id);
  assert.ok(first.activeTurn);
  release(); await waitTurn(service, first);
  bridge.refreshFile = async () => ({ status: 'refreshed' });
  await service.send({ id: second.id, text: 'FAIL' }); await waitTurn(service, second);
  assert.match(second.error, /injected file turn failure/);
  await service.send({ id: first.id, text: '解释' }); await waitTurn(service, first);
  assert.equal(first.error, undefined);
}, 'docx'));
test('capture or save failure never submits a generic turn, and retry succeeds', () => fileFixture(async ({ service, bridge, file, directory }) => {
  const conversation = await service.createSystemDiscussion(officeTarget(file));
  bridge.fileContext = async () => { throw new Error('自动化权限不足'); };
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /权限/);
  let requests = (await readFile(join(directory, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(requests.some(item => item.method === 'turn/start'), false);
  bridge.fileContext = async (_target, save) => { if (save) throw new Error('Office 未保存当前修改'); return file; };
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /未保存/);
  bridge.fileContext = async () => ({ ...file, path: '/tmp/other.xlsx' });
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /身份已变化/);
  bridge.fileContext = async () => ({ ...file, bundleId: 'com.microsoft.Excel' });
  await assert.rejects(service.send({ id: conversation.id, text: '解释' }), /身份已变化/);
  assert.equal(conversation.systemTarget.file.path, file.path);
  assert.equal(conversation.messages.length, 0);
  bridge.fileContext = async () => file;
  await service.createSystemDiscussion(officeTarget(file), conversation.id);
  await service.send({ id: conversation.id, text: '解释' }); await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
}, 'docx'));
test('refresh failures remain in turn results and do not block follow-ups or new shortcut contexts', () => fileFixture(async ({ service, bridge, file, directory }) => {
  const conversation = await service.createSystemDiscussion(officeTarget(file));
  bridge.refreshFile = async () => ({ status: 'pending', error: 'Office 有新增的未保存内容' });
  await service.send({ id: conversation.id, text: 'EDIT:结果' }); await waitTurn(service, conversation);
  assert.equal(conversation.messages.at(-1).fileEdit.status, 'pending');
  await service.send({ id: conversation.id, text: '继续' }); await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
  assert.equal(await readFile(file.path, 'utf8'), '其他列的数据与公式结果');
  await service.createSystemDiscussion(officeTarget(file), conversation.id);
  bridge.refreshFile = async () => { throw new Error('Word 自动刷新超时'); };
  await service.send({ id: conversation.id, text: 'EDIT:更多结果' }); await waitTurn(service, conversation);
  assert.equal(conversation.messages.at(-1).fileEdit.status, 'error');
  assert.match(conversation.messages.at(-1).fileEdit.error, /自动刷新超时/);
  file.path = join(directory, 'another.docx'); await writeFile(file.path, '另一个文件');
  await service.createSystemDiscussion(officeTarget(file), conversation.id);
  await service.send({ id: conversation.id, text: '继续' }); await waitTurn(service, conversation);
  assert.equal(conversation.error, undefined);
  assert.match(conversation.messages.at(-1).text, /另一个文件/);
  assert.equal(Object.hasOwn(conversation, 'fileRefreshPending'), false);
  Object.assign(conversation, { fileRefreshPending: '旧版本刷新失败' });
  await service.store.save();
  const restored = new Store(directory); await restored.load();
  assert.equal(Object.hasOwn(restored.state.conversations.find(item => item.id === conversation.id), 'fileRefreshPending'), false);
}, 'docx'));
