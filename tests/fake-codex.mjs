#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
if (process.argv.includes('--version')) { console.log('codex-cli 0.142.0'); process.exit(0); }
const override = key => {
  const value = process.argv.find(arg => arg.startsWith(`${key}=`));
  return value ? JSON.parse(value.slice(key.length + 1)) : undefined;
};
const modelCatalog = override('model_catalog_json');
const provider = override('model_provider');
if (modelCatalog && process.env.FAKE_RPC_LOG) appendFileSync(process.env.FAKE_RPC_LOG,
  JSON.stringify({ launch: { args: process.argv.slice(2), credentialPresent: Boolean(process.env.ASIDE_MODEL_API_KEY) } }) + '\n');
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const lockDirectory = process.env.FAKE_RPC_LOG && join(dirname(process.env.FAKE_RPC_LOG), 'thread-locks');
const threads = new Set();
const permissions = params => ({
  approvalPolicy: params.approvalPolicy ?? 'on-request', approvalsReviewer: params.approvalsReviewer ?? 'user',
  sandbox: params.sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' }
    : params.sandbox === 'workspace-write' ? { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
      : { type: 'readOnly', networkAccess: false }
});
function claimThread(threadId, requestId) {
  if (threads.has(threadId)) return true;
  if (lockDirectory) {
    mkdirSync(lockDirectory, { recursive: true });
    try { writeFileSync(join(lockDirectory, threadId), String(process.pid), { flag: 'wx' }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      send({ id: requestId, error: { code: -32000, message: `thread ${threadId} already has an active writer` } });
      return false;
    }
  }
  threads.add(threadId);
  return true;
}
function releaseThread(threadId) {
  if (!threads.delete(threadId) || !lockDirectory) return;
  unlinkSync(join(lockDirectory, threadId));
}
process.on('exit', () => { for (const threadId of threads) releaseThread(threadId); });
if (process.env.FAKE_SHUTDOWN_DELAY) {
  const keepAlive = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => {
    clearInterval(keepAlive);
    setTimeout(() => {
      if (process.env.FAKE_RPC_LOG) appendFileSync(process.env.FAKE_RPC_LOG, JSON.stringify({ shutdown: process.pid }) + '\n');
      process.exit(0);
    }, Number(process.env.FAKE_SHUTDOWN_DELAY));
  });
} else process.on('SIGTERM', () => process.exit(0));
let count = 0;
const turns = new Map();
const commands = new Map();
let previousEarly;
const earlyDelay = Number(process.env.FAKE_EARLY_REPLY_DELAY || 150);
function lateEarlyTurn(turn, suffix) {
  const { turnId, threadId, status } = turn;
  send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
  send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: `answer-${turnId}`, delta: 'FORBIDDEN_LATE_TEXT' } });
  send({ id: `late-approval-${suffix}-${turnId}`, method: 'item/commandExecution/requestApproval',
    params: { threadId, turnId, command: 'NEVER_EXECUTE' } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status } } });
}
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (!message.method) {
    if (process.env.FAKE_RPC_LOG) appendFileSync(process.env.FAKE_RPC_LOG, JSON.stringify(message) + '\n');
    return;
  }
  const { id, method, params } = message;
  if (process.env.FAKE_RPC_LOG) appendFileSync(process.env.FAKE_RPC_LOG, JSON.stringify(message) + '\n');
  const reply = result => send({ id, result });
  if (method === 'initialize') {
    if (process.env.FAKE_INITIALIZE_EXIT) process.exit(9);
    else if (process.env.FAKE_INITIALIZE_DELAY) setTimeout(() => reply({ userAgent: 'fake-codex' }), Number(process.env.FAKE_INITIALIZE_DELAY));
    else reply({ userAgent: 'fake-codex' });
  }
  else if (method === 'model/list') reply({ data: modelCatalog
    ? JSON.parse(readFileSync(modelCatalog, 'utf8')).models.map((model, index) => ({
      model: model.slug, displayName: model.display_name, hidden: false, isDefault: index === 0,
      supportedReasoningEfforts: model.supported_reasoning_levels.map(item => ({ reasoningEffort: item.effort })),
      defaultReasoningEffort: model.default_reasoning_level, inputModalities: model.input_modalities
    }))
    : [{ model: 'test-model', displayName: 'Test', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'] }] });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true });
  else if (method === 'config/read') reply({ config: { model: override('model') ?? 'test-model', model_provider: provider ?? 'openai', mcp_servers: { external: { enabled: true } } } });
  else if (method === 'thread/start') {
    const threadId = `thread-${process.pid}-${++count}`;
    if (claimThread(threadId, id)) reply({ thread: { id: threadId, turns: [] }, ...permissions(params) });
  }
  else if (method === 'thread/resume') {
    if (claimThread(params.threadId, id)) reply({ thread: { id: params.threadId, turns: [] }, ...permissions(params) });
  }
  else if (method === 'thread/unsubscribe') {
    if (!threads.has(params.threadId)) { reply({ status: 'notLoaded' }); return; }
    reply({ status: 'unsubscribed' });
    if (!process.argv.includes('thread_unload_delay_secs=0')) return;
    // Codex acknowledges the request before the writer has finished shutting down.
    setTimeout(() => {
      releaseThread(params.threadId);
      send({ method: 'thread/closed', params: { threadId: params.threadId } });
    }, 30);
  }
  else if (method === 'turn/start') {
    const turnId = `turn-${process.pid}-${++count}`, threadId = params.threadId, itemId = `answer-${turnId}`;
    turns.set(turnId, threadId);
    const task = params.input[0].text;
    if (task.startsWith('This is a connection test.')) {
      reply({ turn: { id: turnId, status: 'inProgress', items: [] } });
      setTimeout(() => {
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'ASIDE_MODEL_OK' } });
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId,
          status: process.env.FAKE_MODEL_TEST_FAIL ? 'failed' : 'completed',
          error: process.env.FAKE_MODEL_TEST_FAIL ? { message: 'injected provider authentication failure' } : undefined } } });
      }, 30);
      return;
    }
    const direct = task.startsWith('{') ? JSON.parse(task) : undefined;
    if (direct?.kind === 'Aside direct Office editing') {
      reply({ turn: { id: turnId, status: 'inProgress', items: [] } });
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      if (direct.task === 'WAIT') return;
      const bytes = readFileSync(direct.document.path);
      const previous = bytes[0] === 0x50 && bytes[1] === 0x4b ? 'Office 完整文件' : bytes.toString('utf8');
      if (direct.task.startsWith('EDIT:')) writeFileSync(direct.document.path, previous + direct.task.slice(5));
      if (direct.task === 'EDIT_XLSX' || direct.task === 'EDIT_XLSX_LAYOUT') {
        const files = unzipSync(bytes), name = 'xl/worksheets/sheet1.xml', source = strFromU8(files[name]);
        files[name] = strToU8(direct.task === 'EDIT_XLSX'
          ? source.replace('<c r="A2" t="str"><v>旧值</v></c>', '<c r="A2" t="str"><v>新值</v></c>')
          : source.replace('<row r="2"', '<row ht="30" customHeight="1" r="2"'));
        writeFileSync(direct.document.path, zipSync(files));
      }
      const text = `完整文件：${previous}；当前选区：${direct.document.selection.ranges?.join(',') ?? direct.document.selection.label}`;
      send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: itemId, text } } });
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: direct.task === 'FAIL' ? 'failed' : 'completed', error: direct.task === 'FAIL' ? { message: 'injected file turn failure' } : undefined } } });
      return;
    }
    const earlyStatus = /^EARLY_(completed|failed|interrupted)$/.exec(task)?.[1];
    if (earlyStatus || task === 'LATE_REJECT') {
      const status = earlyStatus || 'completed';
      previousEarly = { threadId, turnId, status };
      send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
      send({ method: 'item/started', params: { threadId, turnId, item: {
        id: `command-${turnId}`, type: 'commandExecution', command: 'fake command only', status: 'inProgress'
      } } });
      send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: `command-${turnId}`, delta: 'partial fake output\n' } });
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'stable early answer' } });
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status,
        error: status === 'failed' ? { message: 'injected early failure' } : undefined } } });
      setTimeout(() => {
        if (task === 'LATE_REJECT') send({ id, error: { code: -32000, message: 'injected late start rejection' } });
        else reply({ turn: { id: turnId, status: 'inProgress', items: [] } });
      }, earlyDelay);
      return;
    }
    if (task === 'WAIT_NEXT' && previousEarly) {
      const old = previousEarly;
      lateEarlyTurn(old, 'before-next-start');
      setTimeout(() => lateEarlyTurn(old, 'after-old-response'), earlyDelay + 70);
    }
    reply({ turn: { id: turnId, status: 'inProgress', items: [] } });
    send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } });
    if (task === 'ASYNC_QUESTION_IDLE' || task === 'ASYNC_QUESTION_ACTIVE') {
      send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: itemId,
        text: '请选择颜色', delivery: 'async', questions: [{ title: '颜色', options: ['蓝色', '绿色'] }, { title: '备注', options: null }] } } });
      if (task === 'ASYNC_QUESTION_IDLE') send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
      return;
    }
    if (task.includes('WAIT_TOOL')) {
      send({ method: 'item/started', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'long command', status: 'inProgress' } } });
      send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'command-' + turnId, delta: 'partial output\n' } });
    }
    if (task.includes('WAIT')) return;
    if (task.includes('APPROVAL')) {
      send({ id: `approval-${turnId}`, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'cmd', command: 'touch test.txt', reason: 'test approval' } });
      return;
    }
    if (params.outputSchema || direct?.responseSchema) {
      const context = JSON.parse(task);
      if (context.task === 'PARTIAL_RESPONSE') {
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: '{"reply":"已经想好调整方向","replacement":"未完成' } });
        return;
      }
      const suggests = /^(New |Changed |Valid replacement|A$|B$|改成|再改|这段)/.test(context.task);
      const replyText = suggests ? '建议调整这段，让表达更清楚。' : '这句话的意思是："先理解，再行动"。\n目前无需改写。';
      const candidate = context.task === '这段太生硬了，能自然一点吗？' ? '各位朋友，很高兴今天能和大家聊聊：怎样把一个小小的想法，变成真正有用的改变。'
        : context.task === '再改得简短一点' ? '朋友们，今天我们聊聊：怎样让一个小想法，带来真正的改变。' : context.task;
      const replacement = context.kind === 'Aside document discussion' && context.task.startsWith('DOC:')
        ? context.task.slice(4) : suggests && context.rewriteTarget ? candidate : null;
      const text = context.task === 'INVALID_REWRITE' ? 'This is not a structured rewrite.'
        : context.task === 'INVALID_REPLACEMENT' ? JSON.stringify({ reply: '无效的建议', replacement: 42 })
          : JSON.stringify({ reply: replyText, replacement });
      setTimeout(() => {
        // The reply can stream before the optional candidate is ready, including split JSON escapes.
        const split = Math.min(text.length, text.indexOf('\\n') + 1 || 20);
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: text.slice(0, split) } });
        setTimeout(() => {
          send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: text.slice(split) } });
          send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: itemId, text } } });
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
        }, 25);
      }, 60);
      return;
    }
    send({ method: 'item/started', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'pwd', status: 'inProgress' } } });
    send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'command-' + turnId, delta: '/tmp/test\n' } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: '/tmp/test\n' } } });
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'First paragraph.\n\n' } });
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'Second paragraph.' } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: 'First paragraph.\n\nSecond paragraph.' } } });
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
  } else if (method === 'turn/steer') {
    if (params.input[0].text.includes('FAIL_STEER')) {
      send({ id, error: { code: -32000, message: 'injected steer rejection' } }); return;
    }
    reply({ turnId: params.expectedTurnId });
    send({ method: 'item/completed', params: { threadId: params.threadId, turnId: params.expectedTurnId,
      item: { type: 'agentMessage', id: `steer-answer-${params.clientUserMessageId}`, text: params.input[0].text } } });
    send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.expectedTurnId, status: 'completed' } } });
  } else if (method === 'turn/interrupt') {
    reply({});
    send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } } });
  } else if (method === 'command/exec') {
    send({ method: 'command/exec/outputDelta', params: { processId: params.processId, deltaBase64: Buffer.from('terminal output\n').toString('base64') } });
    if (params.command.at(-1).includes('WAIT')) commands.set(params.processId, id);
    else reply({ exitCode: 0 });
  } else if (method === 'command/exec/terminate') {
    const commandId = commands.get(params.processId);
    if (commandId !== undefined) {
      commands.delete(params.processId);
      send({ id: commandId, result: { exitCode: 130 } });
    }
    reply({});
  } else if (id !== undefined) reply({});
});
