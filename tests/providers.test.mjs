import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { Credentials } = require('../dist-desktop/desktop/providers.cjs');
const { defaultProvider } = await import('../dist-desktop/shared/providers.js');
const fixture = resolve('tests/fake-codex.mjs');
await chmod(fixture, 0o700);
const deepseek = { kind: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', images: true };
const testKey = 'TEST_SECRET_FOR_INTEGRATION_ONLY';

async function withProvider(fn) {
  const path = await mkdtemp(join(tmpdir(), 'aside-provider-'));
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(path, 'rpc.jsonl');
  const encryptionKey = randomBytes(32);
  const credentials = new Credentials(path, {
    encrypt: async value => {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
      const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
    },
    decrypt: async value => {
      const cipher = createDecipheriv('aes-256-gcm', encryptionKey, value.subarray(0, 12));
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8');
    }
  });
  const store = new Store(path); await store.load();
  const service = new Service(store, undefined, undefined, credentials);
  try { await fn({ path, store, service, credentials }); }
  finally {
    await service.close(); await rm(path, { recursive: true, force: true });
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
    delete process.env.FAKE_MODEL_TEST_FAIL;
  }
}
async function finish(service, conversation, text = 'hello') {
  await service.send({ id: conversation.id, text });
  while (conversation.activeTurn) await once(service, 'event');
  assert.equal(conversation.error, undefined);
}

test('DeepSeek credentials stay encrypted and serve main and comment threads without leaking into state or arguments', async () => withProvider(async ({ service, store, path, credentials }) => {
  await service.configureProvider({ provider: deepseek, codexPath: fixture, apiKey: testKey });
  assert.equal(store.state.preferences.model, 'deepseek-flash');
  assert.deepEqual(service.runtime.models.map(model => model.id), ['deepseek-flash', 'deepseek-v4-pro']);
  assert.match(service.runtime.account, /DeepSeek/);
  assert.equal(service.runtime.models[0].images, true);
  assert.equal(service.runtime.models[1].images, false);
  const main = await service.createConversation(); await finish(service, main);
  const answer = main.messages.at(-1);
  const comment = await service.createComment({ parentId: main.id, answerId: answer.id, quote: 'First paragraph.', anchors: [{ blockId: `${answer.id}:0`, start: 0, end: 16 }] });
  await finish(service, comment, '解释');
  await store.save();
  assert.ok(!JSON.stringify(service.snapshot()).includes(testKey));
  assert.ok(!(await readFile(join(path, 'state.json'), 'utf8')).includes(testKey));
  const file = join(path, 'credentials', (await readdir(join(path, 'credentials')))[0]);
  assert.ok(!(await readFile(file)).includes(Buffer.from(testKey)));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await credentials.read(deepseek), testKey);
  const log = await readFile(join(path, 'rpc.jsonl'), 'utf8');
  assert.ok(!log.includes(testKey));
  const launches = log.trim().split('\n').map(JSON.parse).filter(item => item.launch).map(item => item.launch);
  assert.equal(launches.length, 1);
  assert.ok(launches.every(item => item.credentialPresent && item.args.includes('model_provider="aside_deepseek"')));
  assert.ok(launches[0].args.every(arg => !arg.startsWith('features.')));
}));

test('switching model providers resumes the same conversation with the new provider and preserves history across restart', async () => withProvider(async ({ service, store, path }) => {
  await service.connect(fixture);
  const main = await service.createConversation(); await finish(service, main);
  const thread = main.threadId, history = structuredClone(main.messages);
  await service.configureProvider({ provider: deepseek, codexPath: fixture, apiKey: testKey });
  assert.deepEqual(main.messages, history); await finish(service, main);
  assert.equal(main.threadId, thread);
  await service.configureProvider({ provider: { kind: 'codex' }, codexPath: fixture });
  await finish(service, main);
  assert.equal(main.threadId, thread); assert.equal(main.messages.length, 6);
  const resumes = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse).filter(item => item.method === 'thread/resume');
  assert.deepEqual(resumes.map(item => item.params.modelProvider), ['aside_deepseek', 'openai']);
  await service.configureProvider({ provider: deepseek, codexPath: fixture });
  const restored = new Store(path); await restored.load();
  const restarted = new Service(restored, undefined, undefined, service.credentials);
  try {
    await restarted.connect(fixture);
    assert.equal(restored.state.preferences.model, 'deepseek-flash');
    assert.equal(restored.state.conversations[0].messages.length, 6);
    assert.ok(!JSON.stringify(restarted.snapshot()).includes(testKey));
  } finally { await restarted.close(); }
}));

test('active turns block provider changes and credentials are scoped to their service address', async () => withProvider(async ({ service, store }) => {
  await service.configureProvider({ provider: deepseek, codexPath: fixture, apiKey: testKey });
  const main = await service.createConversation();
  await service.send({ id: main.id, text: 'WAIT' });
  const before = structuredClone(store.state.preferences);
  await assert.rejects(service.configureProvider({ provider: { kind: 'codex' }, codexPath: fixture }), /停止/);
  assert.deepEqual(store.state.preferences, before);
  await service.interrupt(main.id);
  while (main.activeTurn) await once(service, 'event');
  const custom = { kind: 'custom', baseUrl: 'https://example.test/v1', model: 'custom-model', images: false };
  await assert.rejects(service.configureProvider({ provider: custom, codexPath: fixture }), /API Key/);
  assert.deepEqual(store.state.preferences, before);
  await service.configureProvider({ provider: custom, codexPath: fixture, apiKey: testKey });
  assert.deepEqual(service.runtime.models.map(model => model.id), ['custom-model']);
  await assert.rejects(service.configureProvider({ provider: { ...custom, baseUrl: 'https://other.test/v1' }, codexPath: fixture }), /API Key/);
  assert.equal(store.state.preferences.provider.baseUrl, custom.baseUrl);
}));

test('model testing requires a completed provider response and does not add a conversation', async () => withProvider(async ({ service, store }) => {
  await service.configureProvider({ provider: deepseek, codexPath: fixture, apiKey: testKey });
  assert.equal(service.runtime.modelTest, undefined);
  process.env.FAKE_MODEL_TEST_FAIL = '1';
  await assert.rejects(service.testProvider(), /authentication failure/);
  assert.equal(service.runtime.status, 'ready');
  assert.equal(service.runtime.modelTest.status, 'failed');
  delete process.env.FAKE_MODEL_TEST_FAIL;
  const testing = service.testProvider();
  await assert.rejects(service.connect(fixture), /测试/);
  await testing;
  assert.equal(service.runtime.modelTest.status, 'passed');
  assert.equal(store.state.conversations.length, 0);
}));

for (const scenario of [
  { kind: 'qwen', name: '千问 Qwen', address: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen4-max', 'qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-max', 'qwen3.7-plus', 'qwen3.6-flash'],
    effort: 'high', next: 'qwen3.8-max', nextEffort: 'xhigh', textModel: 'qwen3.7-max' },
  { kind: 'glm', name: '智谱 GLM', address: 'https://open.bigmodel.cn/api/v1',
    models: ['glm-5.4', 'glm-5.3', 'glm-5.2'], effort: 'max', next: 'glm-5.3', nextEffort: 'max', textModel: 'glm-5.3' },
  { kind: 'kimi', name: 'Kimi', address: 'https://api.moonshot.cn/v1',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'], effort: 'max',
    next: 'kimi-k3.1-pro-highspeed', nextEffort: 'max' }
]) {
  test(`${scenario.name} loads official models and applies model capabilities to main and comment agents`, async () => withProvider(async ({ service, store, path }) => {
    await service.configureProvider({ provider: defaultProvider(scenario.kind), codexPath: fixture, apiKey: testKey });
    assert.equal(store.state.preferences.provider.baseUrl, scenario.address);
    assert.equal(store.state.preferences.effort, scenario.effort);
    assert.match(service.runtime.account, new RegExp(scenario.name));
    assert.deepEqual(service.runtime.models.map(model => model.id), scenario.models);
    assert.equal(service.runtime.models[0].images, true);
    const catalog = JSON.parse(await readFile(join(path, `models-${scenario.kind}.json`), 'utf8'));
    assert.ok(catalog.models.every(model => model.supports_parallel_tool_calls === (scenario.kind !== 'qwen')));
    if (scenario.kind === 'qwen') assert.equal(catalog.models[0].context_window, 983616);
    await service.preferences({ model: scenario.next });
    assert.equal(store.state.preferences.effort, scenario.nextEffort);
    const main = await service.createConversation(); await finish(service, main);
    const answer = main.messages.at(-1);
    const comment = await service.createComment({ parentId: main.id, answerId: answer.id, quote: 'First paragraph.',
      anchors: [{ blockId: `${answer.id}:0`, start: 0, end: 16 }] });
    await finish(service, comment, '解释');
    if (scenario.textModel) {
      await service.preferences({ model: scenario.textModel });
      assert.equal(store.state.preferences.provider.images, false);
      assert.equal(service.runtime.models.find(model => model.id === scenario.textModel).images, false);
    }
    const log = await readFile(join(path, 'rpc.jsonl'), 'utf8');
    const messages = log.trim().split('\n').map(JSON.parse);
    const launches = messages.filter(item => item.launch).map(item => item.launch);
    assert.equal(launches.length, 1);
    assert.ok(launches.every(launch => launch.credentialPresent && launch.args.includes(`model_provider="aside_${scenario.kind}"`) &&
      launch.args.some(arg => arg.includes(`base_url="${scenario.address}",wire_api="responses"`))));
    const turns = messages.filter(item => item.method === 'turn/start');
    assert.ok(turns.every(turn => turn.params.model === scenario.next && turn.params.effort === scenario.nextEffort));
    const commentTurn = turns[1].params;
    if (scenario.kind === 'glm') {
      assert.equal(commentTurn.outputSchema, undefined);
      assert.deepEqual(JSON.parse(commentTurn.input[0].text).responseSchema.required, ['reply', 'replacement']);
    } else assert.deepEqual(commentTurn.outputSchema.required, ['reply', 'replacement']);
    assert.equal(comment.messages.at(-1).text, '这句话的意思是："先理解，再行动"。\n目前无需改写。');
    assert.ok(!log.includes(testKey));
    assert.ok(!JSON.stringify(service.snapshot()).includes(testKey));
  }));
}

test('domestic providers preserve a shared thread while keeping credentials isolated across services and regions', async () => withProvider(async ({ service, store, credentials, path }) => {
  await service.connect(fixture);
  const main = await service.createConversation(); await finish(service, main);
  const thread = main.threadId;
  for (const kind of ['qwen', 'glm', 'kimi']) {
    const provider = defaultProvider(kind);
    await assert.rejects(service.configureProvider({ provider, codexPath: fixture }), /API Key/);
    await service.configureProvider({ provider, codexPath: fixture, apiKey: `${testKey}_${kind}` });
    await finish(service, main);
    assert.equal(main.threadId, thread);
    assert.equal(await credentials.read(provider), `${testKey}_${kind}`);
  }
  await service.configureProvider({ provider: defaultProvider('qwen'), codexPath: fixture });
  await finish(service, main);
  assert.equal(main.messages.length, 10);
  const resumes = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse).filter(item => item.method === 'thread/resume');
  assert.deepEqual(resumes.map(item => item.params.modelProvider), ['aside_qwen', 'aside_glm', 'aside_kimi', 'aside_qwen']);
  const regional = { ...defaultProvider('qwen'), baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/' };
  await assert.rejects(service.configureProvider({ provider: regional, codexPath: fixture }), /API Key/);
  await service.configureProvider({ provider: regional, codexPath: fixture, apiKey: `${testKey}_region` });
  assert.equal(store.state.preferences.provider.baseUrl, regional.baseUrl.slice(0, -1));
  assert.equal(await credentials.read(defaultProvider('qwen')), `${testKey}_qwen`);
  await assert.rejects(service.preferences({ model: 'unsupported-model' }), /请选择支持/);
  assert.equal(store.state.preferences.model, 'qwen4-max');
}));
