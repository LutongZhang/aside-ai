#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
if (process.argv.includes('--version')) { console.log('codex-cli 0.142.0'); process.exit(0); }
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const lockDirectory = process.env.FAKE_RPC_LOG && join(dirname(process.env.FAKE_RPC_LOG), 'thread-locks');
const threads = new Set();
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
  else if (method === 'model/list') reply({ data: [{ model: 'test-model', displayName: 'Test', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', inputModalities: ['text', 'image'] }] });
  else if (method === 'account/read') reply({ account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true });
  else if (method === 'config/read') reply({ config: { model: 'test-model', mcp_servers: { external: { enabled: true } } } });
  else if (method === 'thread/start') {
    const threadId = `thread-${process.pid}-${++count}`;
    if (claimThread(threadId, id)) reply({ thread: { id: threadId, turns: [] } });
  }
  else if (method === 'thread/resume') {
    if (claimThread(params.threadId, id)) reply({ thread: { id: params.threadId, turns: [] } });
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
    if (task.includes('WAIT_TOOL')) {
      send({ method: 'item/started', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'long command', status: 'inProgress' } } });
      send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'command-' + turnId, delta: 'partial output\n' } });
    }
    if (task.includes('WAIT')) return;
    if (task.includes('APPROVAL')) {
      send({ id: `approval-${turnId}`, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'cmd', command: 'touch test.txt', reason: 'test approval' } });
      return;
    }
    send({ method: 'item/started', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'pwd', status: 'inProgress' } } });
    send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'command-' + turnId, delta: '/tmp/test\n' } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'command-' + turnId, type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: '/tmp/test\n' } } });
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'First paragraph.\n\n' } });
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: 'Second paragraph.' } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: itemId, text: 'First paragraph.\n\nSecond paragraph.' } } });
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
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
