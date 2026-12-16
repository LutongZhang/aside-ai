import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';

const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
async function withService(fn) {
  const directory = await mkdtemp(join(tmpdir(), 'aside-events-'));
  const previous = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(directory, 'rpc.jsonl');
  const store = new Store(directory); await store.load();
  const service = new Service(store);
  try {
    await service.connect(resolve('tests/fake-codex.mjs'));
    const workspace = await service.addWorkspace(directory);
    const conversation = await service.createConversation(workspace.id);
    await fn({ service, store, conversation, directory,
      log: async () => (await readFile(process.env.FAKE_RPC_LOG, 'utf8')).trim().split('\n').map(JSON.parse) });
  } finally {
    await service.close(); await rm(directory, { recursive: true, force: true });
    if (previous === undefined) delete process.env.FAKE_RPC_LOG; else process.env.FAKE_RPC_LOG = previous;
  }
}
async function until(service, condition) {
  const signal = AbortSignal.timeout(5000);
  while (!condition()) await once(service, 'event', { signal });
}
function event(service, conversation, method, data) {
  service.notification(service.loaded.get(conversation.id), { method,
    params: { threadId: conversation.threadId, turnId: conversation.activeTurn, ...data } });
}

test('MCP approval scopes reach the client and native replies carry only the selected persistence', async () => withService(async ({
  service, conversation, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const rpc = service.loaded.get(conversation.id);
  for (const persist of [undefined, 'session', 'always']) {
    const rpcId = `mcp-${persist ?? 'once'}`;
    service.serverRequest(rpc, { id: rpcId, method: 'mcpServer/elicitation/request', params: {
      threadId: conversation.threadId, turnId: conversation.activeTurn, serverName: 'cua',
      message: 'Allow Computer Use?', requestedSchema: { type: 'object', properties: {}, required: [] },
      _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['always', 'unknown', 'session', 'session'],
        connector_id: 'computer-use', tool_params: { app: 'com.microsoft.Excel' } }
    } });
    const pending = service.snapshot().pending[0];
    assert.deepEqual(pending.mcpApprovalScopes, ['session', 'always']);
    assert.equal(pending.title, 'cua 请求授权');
    await service.reply({ id: pending.id, accept: true, persist });
    assert.equal(service.snapshot().pending.length, 0);
    await rpc.request('account/read', {});
    assert.deepEqual((await log()).find(item => item.id === rpcId).result, {
      action: 'accept', content: {}, ...(persist ? { _meta: { persist } } : {})
    });
  }
  service.serverRequest(rpc, { id: 'mcp-fields', method: 'mcpServer/elicitation/request', params: {
    threadId: conversation.threadId, turnId: conversation.activeTurn, serverName: 'test',
    message: 'Provide a name', requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  } });
  const pending = service.snapshot().pending[0];
  assert.equal(pending.mcpApprovalScopes, undefined);
  await service.reply({ id: pending.id, accept: true, content: { name: 'Aside' } });
  await rpc.request('account/read', {});
  assert.deepEqual((await log()).find(item => item.id === 'mcp-fields').result, { action: 'accept', content: { name: 'Aside' } });
}));

test('MCP persistence cannot exceed offered scopes or accompany a denial or another request kind', async () => withService(async ({
  service, conversation, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const rpc = service.loaded.get(conversation.id);
  const metadata = [
    { codex_approval_kind: 'mcp_tool_call', persist: ['session'] },
    { persist: ['session', 'always'] },
    { codex_approval_kind: 'mcp_tool_call', persist: 'always' },
    undefined
  ];
  for (const [index, meta] of metadata.entries()) {
    const rpcId = `mcp-restricted-${index}`;
    service.serverRequest(rpc, { id: rpcId, method: 'mcpServer/elicitation/request', params: {
      threadId: conversation.threadId, turnId: null, serverName: 'test', message: 'Allow?',
      requestedSchema: { type: 'object', properties: {} }, _meta: meta
    } });
    const pending = service.snapshot().pending[0];
    assert.deepEqual(pending.mcpApprovalScopes, index === 0 ? ['session'] : undefined);
    await assert.rejects(service.reply({ id: pending.id, accept: true, persist: 'always' }), /未提供该授权范围/);
    await assert.rejects(service.reply({ id: pending.id, accept: false, persist: 'session' }), /未提供该授权范围/);
    assert.equal(service.snapshot().pending[0].id, pending.id);
    await service.reply({ id: pending.id, accept: false, content: { ignored: true } });
    await rpc.request('account/read', {});
    assert.deepEqual((await log()).find(item => item.id === rpcId).result, { action: 'decline', content: null });
  }
  service.serverRequest(rpc, { id: 'command-no-persist', method: 'item/commandExecution/requestApproval', params: {
    threadId: conversation.threadId, turnId: conversation.activeTurn, command: 'test only',
    _meta: metadata[0], availableDecisions: ['acceptForSession', 'decline']
  } });
  const pending = service.snapshot().pending[0];
  assert.equal(pending.mcpApprovalScopes, undefined);
  await assert.rejects(service.reply({ id: pending.id, accept: true, persist: 'session' }), /未提供该授权范围/);
  await service.reply({ id: pending.id, accept: true, decision: 'acceptForSession' });
  await rpc.request('account/read', {});
  assert.deepEqual((await log()).find(item => item.id === 'command-no-persist').result, { decision: 'acceptForSession' });
}));

test('native async question options persist and replies start a normal turn on the same thread', async () => withService(async ({
  service, store, conversation, directory, log
}) => {
  await service.send({ id: conversation.id, text: 'ASYNC_QUESTION_IDLE' });
  await until(service, () => !conversation.activeTurn);
  const question = conversation.messages.at(-1), threadId = conversation.threadId;
  assert.equal(question.delivery, 'async');
  assert.deepEqual(question.questions, [{ title: '颜色', options: ['蓝色', '绿色'] }, { title: '备注', options: null }]);
  assert.equal(service.snapshot().pending.length, 0);
  await store.save(); await store.flush();
  const restored = new Store(directory); await restored.load();
  assert.deepEqual(restored.state.conversations[0].messages.at(-1).questions, question.questions);
  await service.send({ id: conversation.id, answerMessageId: question.id, text: '颜色：绿色\n备注：按原样' });
  await until(service, () => !conversation.activeTurn);
  assert.equal(conversation.threadId, threadId);
  const calls = (await log()).filter(item => item.method === 'turn/start');
  assert.equal(calls.at(-1).params.input[0].text, '颜色：绿色\n备注：按原样');
  assert.equal(calls.at(-1).params.clientUserMessageId, question.answeredBy);
  assert.equal(conversation.messages.find(message => message.id === question.answeredBy).status, 'completed');
  await assert.rejects(service.send({ id: conversation.id, answerMessageId: question.id, text: 'again' }), /已经回答/);
}));

test('async replies during an active turn use the native precondition and permit retry after rejection', async () => withService(async ({
  service, conversation, log
}) => {
  await service.send({ id: conversation.id, text: 'ASYNC_QUESTION_ACTIVE' });
  await until(service, () => conversation.messages.some(message => message.delivery === 'async'));
  const question = conversation.messages.at(-1), turnId = conversation.activeTurn;
  await assert.rejects(service.send({ id: conversation.id, answerMessageId: question.id, text: 'FAIL_STEER' }), /steer rejection/);
  assert.equal(question.answeredBy, undefined);
  assert.equal(conversation.activeTurn, turnId);
  assert.equal(conversation.messages.at(-1).status, 'failed');
  await service.send({ id: conversation.id, answerMessageId: question.id, text: '颜色：蓝色\n备注：继续' });
  await until(service, () => !conversation.activeTurn);
  const calls = (await log()).filter(item => item.method === 'turn/steer');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.expectedTurnId, turnId);
  assert.equal(calls[1].params.clientUserMessageId, question.answeredBy);
  assert.equal(conversation.messages.at(-1).text, '颜色：蓝色\n备注：继续');
  assert.equal(conversation.error, undefined);
}));

test('ordinary steering retains the same thread and turn, and a rejected addition can be retried', async () => withService(async ({
  service, store, conversation, directory, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const turnId = conversation.activeTurn, threadId = conversation.threadId;
  await assert.rejects(service.send({ id: conversation.id, text: 'regenerate', regenerate: 'old' }), /先停止/);
  await assert.rejects(service.send({ id: conversation.id, text: 'FAIL_STEER' }), /steer rejection/);
  assert.equal(conversation.activeTurn, turnId);
  assert.equal(conversation.error, undefined);
  assert.equal(conversation.messages.at(-1).status, 'failed');
  await service.send({ id: conversation.id, text: '改为只输出最终结果' });
  await until(service, () => !conversation.activeTurn);
  assert.equal(conversation.threadId, threadId);
  const added = conversation.messages.find(message => message.text === '改为只输出最终结果' && message.role === 'user');
  assert.equal(added.turnId, turnId);
  assert.equal(added.status, 'completed');
  assert.equal(conversation.messages.at(-1).text, added.text);
  const calls = await log();
  assert.equal(calls.filter(item => item.method === 'turn/start').length, 1);
  assert.equal(calls.filter(item => item.method === 'thread/start').length, 1);
  const steer = calls.filter(item => item.method === 'turn/steer').at(-1).params;
  assert.equal(steer.threadId, threadId);
  assert.equal(steer.expectedTurnId, turnId);
  assert.equal(steer.clientUserMessageId, added.id);
  await store.save(); await store.flush();
  const restored = new Store(directory); await restored.load();
  assert.equal(restored.state.conversations[0].messages.find(message => message.id === added.id).turnId, turnId);
}));

test('image-only additions validate attachments and use the current turn', async () => withService(async ({
  service, conversation, directory, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const turnId = conversation.activeTurn, before = conversation.messages.length;
  await assert.rejects(service.send({ id: conversation.id, text: '', images: [join(directory, 'missing.png')] }), /图片文件不存在/);
  assert.equal(conversation.messages.length, before);
  assert.equal(conversation.activeTurn, turnId);
  const image = join(directory, 'image.png');
  await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  await service.send({ id: conversation.id, text: '', images: [image] });
  await until(service, () => !conversation.activeTurn);
  const added = conversation.messages.filter(message => message.role === 'user').at(-1);
  assert.deepEqual(added.images, [image]);
  assert.equal(added.turnId, turnId);
  const params = (await log()).find(item => item.method === 'turn/steer').params;
  assert.equal(params.expectedTurnId, turnId);
  assert.deepEqual(params.input, [{ type: 'text', text: '', text_elements: [] }, { type: 'localImage', path: image }]);
}));

test('preparation and completion reject steering without starting another turn', async () => withService(async ({
  service, conversation, log
}) => {
  const connection = service.connection.bind(service);
  let release;
  service.connection = () => new Promise(resolve => { release = resolve; });
  const started = service.send({ id: conversation.id, text: 'WAIT' });
  await assert.rejects(service.send({ id: conversation.id, text: 'too early' }), /正在准备或结束/);
  release(await connection());
  await started;
  const task = service.busy.get(conversation.id);
  task.finishing = Promise.resolve();
  await assert.rejects(service.send({ id: conversation.id, text: 'too late' }), /正在准备或结束/);
  delete task.finishing;
  assert.equal((await log()).filter(item => item.method === 'turn/start').length, 1);
  assert.equal((await log()).filter(item => item.method === 'turn/steer').length, 0);
  assert.equal(conversation.messages.filter(message => message.role === 'user').length, 1);
}));

test('a turn ending during image validation cannot steer the replacement task', async () => withService(async ({
  service, conversation, directory, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const oldTurn = conversation.activeTurn;
  const image = join(directory, 'image.png');
  await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  const added = service.send({ id: conversation.id, text: 'late image', images: [image] });
  const rejection = assert.rejects(added, /任务已结束或正在取消/);
  service.finish(conversation, 'completed');
  await service.send({ id: conversation.id, text: 'WAIT' });
  await rejection;
  assert.notEqual(conversation.activeTurn, oldTurn);
  assert.equal(conversation.messages.filter(message => message.role === 'user').length, 2);
  assert.equal(conversation.error, undefined);
  assert.equal((await log()).filter(item => item.method === 'turn/steer').length, 0);
}));

test('approval cards retain permissions and native decision choices, and return the exact selected decision', async () => withService(async ({
  service, conversation, log
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const rpc = service.loaded.get(conversation.id);
  const permissions = { network: { enabled: true }, fileSystem: { write: ['/tmp/deliverables'] } };
  const params = { threadId: conversation.threadId, turnId: conversation.activeTurn, itemId: 'approval-item',
    cwd: '/tmp', reason: '保存产物', permissions };
  service.serverRequest(rpc, { id: 'permissions-request', method: 'item/permissions/requestApproval', params });
  let pending = service.snapshot().pending[0];
  assert.equal(pending.detail, '保存产物'); assert.equal(pending.cwd, '/tmp');
  assert.deepEqual(pending.permissions, permissions);
  await service.reply({ id: pending.id, accept: true });
  const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['curl', 'https://example.com'] } };
  service.serverRequest(rpc, { id: 'command-request', method: 'item/commandExecution/requestApproval', params: {
    ...params, command: 'curl https://example.com', additionalPermissions: permissions,
    networkApprovalContext: { host: 'example.com', protocol: 'https' }, availableDecisions: [amendment, 'cancel']
  } });
  pending = service.snapshot().pending[0];
  assert.match(pending.detail, /curl https:\/\/example.com[\s\S]*保存产物/);
  assert.deepEqual(pending.network, { host: 'example.com', protocol: 'https' });
  assert.deepEqual(pending.availableDecisions, [amendment, 'cancel']);
  await assert.rejects(service.reply({ id: pending.id, accept: true, decision: 'accept' }), /未提供/);
  await service.reply({ id: pending.id, accept: true, decision: amendment });
  // A round trip on the same stream ensures the fixture has recorded the replies.
  await rpc.request('account/read', {});
  const entries = await log();
  assert.deepEqual(entries.find(item => item.id === 'permissions-request').result, { permissions, scope: 'turn' });
  assert.deepEqual(entries.find(item => item.id === 'command-request').result, { decision: amendment });
}));

test('plan notifications preserve step updates and completed plan text replaces streamed deltas', async () => withService(async ({
  service, store, conversation, directory
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  const plan = [{ step: '读取文件', status: 'completed' }, { step: '保存文件', status: 'in_progress' }];
  event(service, conversation, 'turn/plan/updated', { explanation: '正在处理', plan });
  event(service, conversation, 'turn/plan/updated', { turnId: 'unrelated-turn', plan: [] });
  assert.deepEqual(conversation.tools[0].plan, plan);
  event(service, conversation, 'item/plan/delta', { itemId: 'proposed-plan', delta: '先读' });
  event(service, conversation, 'item/plan/delta', { itemId: 'proposed-plan', delta: '文件' });
  assert.equal(conversation.tools[1].detail, '先读文件');
  event(service, conversation, 'item/completed', { item: { id: 'proposed-plan', type: 'plan', text: '最终完整计划' } });
  assert.equal(conversation.tools[1].detail, '最终完整计划');
  event(service, conversation, 'turn/plan/updated', { explanation: null, plan: plan.map(step => ({ ...step, status: 'completed' })) });
  assert.equal(conversation.tools.filter(tool => tool.plan).length, 1);
  assert.equal(conversation.tools[0].status, 'completed');
  await store.save(); await store.flush();
  const restored = new Store(directory); await restored.load();
  assert.deepEqual(restored.state.conversations[0].tools, conversation.tools);
}));

test('image and child-agent tools retain paths, prompts, receiver identities and results', async () => withService(async ({
  service, conversation
}) => {
  await service.send({ id: conversation.id, text: 'WAIT' });
  for (const item of [
    { type: 'imageView', id: 'image', path: '/tmp/image.png' },
    { type: 'collabAgentToolCall', id: 'collab', tool: 'spawnAgent', senderThreadId: 'parent',
      receiverThreadIds: ['child'], prompt: '核对结果', model: 'test-model', reasoningEffort: 'medium',
      agentsStates: { child: { status: 'completed', message: '结果正确' } } },
    { type: 'subAgentActivity', id: 'subagent', kind: 'created', agentThreadId: 'child',
      agentPath: '/agent/child', model: 'test-model', reasoningEffort: 'medium' }
  ]) event(service, conversation, 'item/completed', { item });
  assert.equal(conversation.tools[0].detail, '/tmp/image.png');
  assert.deepEqual(JSON.parse(conversation.tools[1].detail).receiverThreadIds, ['child']);
  assert.equal(JSON.parse(conversation.tools[1].detail).prompt, '核对结果');
  assert.equal(JSON.parse(conversation.tools[1].output).child.message, '结果正确');
  assert.equal(JSON.parse(conversation.tools[2].detail).agentPath, '/agent/child');
  assert.match(conversation.tools[2].title, /子 Agent/);
}));
