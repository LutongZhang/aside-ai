import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
const { CodexRPC } = require('../dist-desktop/desktop/rpc.cjs');
const { commentInput, parentSnapshot } = require('../dist-desktop/desktop/context.cjs');
const { latestAnswer, commentTarget, currentAnswers } = require('../dist-desktop/shared/revisions.cjs');
const { selectionRange, blocks: mappedBlocks } = await import('../dist-desktop/shared/markdown.js');
const { forgetConversation, forgetDiscussion } = await import('../dist-desktop/shared/discussions.js');
const { commentAnchors } = await import('../dist-desktop/shared/annotations.js');
const fixture = resolve('tests/fake-codex.mjs');
await chmod(fixture, 0o700);

async function withService(fn) {
  const path = await mkdtemp(join(tmpdir(), 'aside-test-'));
  const oldLog = process.env.FAKE_RPC_LOG;
  process.env.FAKE_RPC_LOG = join(path, 'rpc.jsonl');
  const store = new Store(path); await store.load();
  const service = new Service(store);
  try {
    await service.connect(fixture);
    const workspace = await service.addWorkspace(process.cwd());
    await fn({ service, store, path, workspace });
  } finally {
    await service.close(); await rm(path, { recursive: true, force: true });
    if (oldLog) process.env.FAKE_RPC_LOG = oldLog; else delete process.env.FAKE_RPC_LOG;
  }
}
async function finish(service, conversation, text = 'hello', extra = {}) {
  await service.send({ id: conversation.id, text, ...extra });
  while (conversation.activeTurn) await once(service, 'event');
  assert.equal(conversation.error, undefined);
}
async function waitFor(predicate) {
  const deadline = Date.now() + 2500;
  while (!(await predicate())) {
    assert.ok(Date.now() < deadline, 'bounded wait expired');
    await delay(5);
  }
}
async function savedState(store, path) {
  await store.save(); await store.flush();
  return JSON.parse(await readFile(join(path, 'state.json'), 'utf8'));
}

async function paragraphComment(service, main, answer, index) {
  const block = mappedBlocks(answer.text, answer.id)[index];
  return service.createComment({ parentId: main.id, answerId: answer.id, quote: block.text, anchors: [{ blockId: block.id, start: 0, end: block.text.length }] });
}

test('native permission modes persist per discussion and resume the same thread', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id), other = await service.createConversation(workspace.id);
  const requests = async () => (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  await service.access({ id: main.id, mode: 'full' });
  await finish(service, main);
  const threadId = main.threadId;
  let rows = await requests();
  assert.equal(rows.find(row => row.method === 'thread/start').params.approvalPolicy, 'never');
  assert.equal(rows.find(row => row.method === 'thread/start').params.sandbox, 'danger-full-access');
  assert.deepEqual(rows.find(row => row.method === 'turn/start').params.sandboxPolicy, { type: 'dangerFullAccess' });
  assert.equal(main.accessEffective.sandbox, 'dangerFullAccess');
  const restored = new Store(path); await restored.load();
  assert.equal(restored.state.conversations.find(item => item.id === main.id).accessMode, 'full');
  assert.equal(restored.state.conversations.find(item => item.id === other.id).accessMode, undefined);
  assert.equal(restored.state.conversations.find(item => item.id === main.id).accessEffective.sandbox, 'dangerFullAccess');
  await service.connect(fixture);
  await finish(service, main);
  assert.equal(main.threadId, threadId);
  for (const mode of ['auto', 'ask', null]) {
    await service.access({ id: main.id, mode });
    await finish(service, main);
    assert.equal(main.threadId, threadId);
    rows = await requests();
    const resume = rows.filter(row => row.method === 'thread/resume').at(-1).params;
    const turn = rows.filter(row => row.method === 'turn/start').at(-1).params;
    if (mode) {
      assert.equal(resume.approvalsReviewer, mode === 'auto' ? 'auto_review' : 'user');
      assert.equal(resume.sandbox, 'workspace-write');
      assert.equal(turn.approvalPolicy, 'on-request');
      assert.equal(turn.sandboxPolicy.type, 'workspaceWrite');
    } else for (const key of ['approvalPolicy', 'approvalsReviewer', 'sandboxPolicy']) assert.equal(turn[key], undefined);
  }
  await finish(service, other);
  rows = await requests();
  const start = rows.filter(row => row.method === 'thread/start').at(-1).params;
  for (const key of ['approvalPolicy', 'approvalsReviewer', 'sandbox']) assert.equal(start[key], undefined);
  assert.equal(store.state.preferences.approvalPolicy, undefined);
}));

test('changing discussion access leaves the running turn and pending approvals intact', async () => withService(async ({ service, path, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await service.access({ id: main.id, mode: 'ask' });
  await service.send({ id: main.id, text: 'APPROVAL' });
  await waitFor(() => service.pending.size === 1);
  const activeTurn = main.activeTurn, pending = [...service.pending.keys()][0];
  await service.access({ id: main.id, mode: 'full' });
  assert.equal(main.activeTurn, activeTurn);
  assert.equal(main.accessApplied, 'ask');
  assert.equal(main.accessMode, 'full');
  assert.ok(service.pending.has(pending));
  const before = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(!before.some(row => row.method === 'thread/settings/update' || row.id?.startsWith?.('approval-') && !row.method));
  await service.interrupt(main.id);
  await waitFor(() => !main.activeTurn);
  await finish(service, main);
  assert.equal(main.accessApplied, 'full');
  assert.equal(main.accessEffective.approvalPolicy, 'never');
}));

test('failed access persistence restores the prior setting and blocks concurrent sends', async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await service.access({ id: main.id, mode: 'ask' });
  const save = store.save;
  let rejectSave;
  store.save = () => new Promise((resolve, reject) => { rejectSave = reject; });
  const update = service.access({ id: main.id, mode: 'full' });
  await assert.rejects(service.send({ id: main.id, text: 'hello' }), /权限设置正在保存/);
  await assert.rejects(service.access({ id: main.id, mode: 'auto' }), /权限设置正在保存/);
  rejectSave(new Error('injected disk failure'));
  await assert.rejects(update, /injected disk failure/);
  assert.equal(main.accessMode, 'ask');
  store.save = save;
  await assert.rejects(service.access({ id: main.id, mode: 'invalid' }), /无效的权限选项/);
  await finish(service, main);
  assert.equal(main.accessApplied, 'ask');
}));

test('applying rewrites keeps unrelated markers mapped through Markdown block changes and reload', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1);
  original.text = 'First paragraph.\n\n重复 **词语** 与 [链接](https://example.com)\n\n重复 **词语** 与 [链接](https://example.com)\n\n```js\nconst n = 1;\n```\n\n- list item';
  const first = await paragraphComment(service, main, original, 0);
  const create = (index, start, end) => service.createComment({
    parentId: main.id, answerId: original.id,
    quote: mappedBlocks(original.text, original.id)[index].text.slice(start, end),
    anchors: [{ blockId: `${original.id}:${index}`, start, end }]
  });
  const second = await create(1, 3, 5), third = await create(2, 3, 5);
  const code = await create(3, 6, 7), list = await create(4, 2, 6);
  assert.equal(list.sourceRange, undefined);
  const before = structuredClone([second, third, code, list]);
  await finish(service, first, 'New first paragraph');
  const v2 = await service.applyRewrite({
    commentId: first.id, proposalId: first.messages.at(-1).rewrite.id,
    replacement: '# New title\n\nNew first paragraph, longer.'
  });
  assert.deepEqual(commentAnchors(main, first, v2), [
    { blockId: `${v2.id}:0`, start: 0, end: 9 }, { blockId: `${v2.id}:1`, start: 0, end: 28 }
  ]);
  for (const [comment, index, start, end] of [[second, 2, 3, 5], [third, 3, 3, 5], [code, 4, 6, 7], [list, 5, 2, 6]]) {
    assert.deepEqual(commentAnchors(main, comment, v2), [{ blockId: `${v2.id}:${index}`, start, end }]);
    assert.deepEqual(commentAnchors(main, comment, original), comment.anchors);
  }
  assert.deepEqual([second, third, code, list], before);
  await finish(service, second, 'Changed selected words');
  const v3 = await service.applyRewrite({
    commentId: second.id, proposalId: second.messages.at(-1).rewrite.id, replacement: 'Changed words'
  });
  assert.deepEqual(commentAnchors(main, second, v3), [{ blockId: `${v3.id}:2`, start: 3, end: 16 }]);
  assert.deepEqual(commentAnchors(main, third, v3), [{ blockId: `${v3.id}:3`, start: 3, end: 5 }]);
  assert.deepEqual(commentAnchors(main, code, v3), [{ blockId: `${v3.id}:4`, start: 6, end: 7 }]);
  assert.deepEqual(commentAnchors(main, list, v3), [{ blockId: `${v3.id}:5`, start: 2, end: 6 }]);
  assert.equal(second.answerId, original.id); assert.equal(second.quote, '词语');
  await savedState(store, path);
  const recovered = new Store(path); await recovered.load();
  const restoredMain = recovered.state.conversations.find(item => item.id === main.id);
  for (const comment of [first, second, third, code, list]) {
    const restoredComment = recovered.state.conversations.find(item => item.id === comment.id);
    assert.deepEqual(restoredComment, JSON.parse(JSON.stringify(comment)));
    assert.deepEqual(commentAnchors(restoredMain, restoredComment, restoredMain.messages.at(-1)), commentAnchors(main, comment, v3));
  }
}));

test('overlapping and regenerated text retains original discussions without attaching them to changed text', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1);
  const first = await paragraphComment(service, main, original, 0);
  const overlapping = await paragraphComment(service, main, original, 0);
  const second = await paragraphComment(service, main, original, 1);
  await finish(service, first, 'New first paragraph');
  const v2 = await service.applyRewrite({ commentId: first.id, proposalId: first.messages.at(-1).rewrite.id, replacement: 'New first paragraph' });
  assert.equal(commentAnchors(main, first, v2).length, 1);
  assert.deepEqual(commentAnchors(main, overlapping, v2), []);
  assert.deepEqual(commentAnchors(main, overlapping, original), overlapping.anchors);
  const newer = await paragraphComment(service, main, v2, 1);
  assert.deepEqual(commentAnchors(main, newer, original), [{ blockId: `${original.id}:1`, start: 0, end: 17 }]);
  await finish(service, second, 'Changed second paragraph');
  const v3 = await service.applyRewrite({ commentId: second.id, proposalId: second.messages.at(-1).rewrite.id, replacement: 'Changed second paragraph' });
  assert.equal(commentAnchors(main, second, v3).length, 1);
  assert.equal(commentAnchors(main, second, v2).length, 1);
  assert.deepEqual(commentAnchors(main, newer, v3), []);
  await finish(service, main, 'Regenerate', { regenerate: v3.id });
  const regenerated = main.messages.at(-1);
  for (const comment of [first, overlapping, second, newer]) {
    assert.deepEqual(commentAnchors(main, comment, regenerated), []);
    assert.ok(service.snapshot().state.conversations.some(item => item.id === comment.id));
    assert.deepEqual(commentAnchors(main, comment, main.messages.find(item => item.id === comment.answerId)), comment.anchors);
  }
}));

test('deleting a discussion persists its removal, preserves adopted revisions and cleans only its UI drafts', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1);
  const first = await paragraphComment(service, main, original, 0), second = await paragraphComment(service, main, original, 1);
  await finish(service, first, 'New first paragraph');
  const proposal = first.messages.at(-1).rewrite;
  await service.applyRewrite({ commentId: first.id, proposalId: proposal.id, replacement: proposal.replacement });
  const versions = structuredClone(main.messages), unaffected = structuredClone(second);
  const deleted = await service.deleteComment(first.id);
  assert.deepEqual(deleted, { id: first.id, proposalIds: [proposal.id] });
  assert.ok(!store.state.conversations.some(item => item.id === first.id));
  assert.deepEqual(main.messages, versions); assert.deepEqual(second, unaffected);
  assert.ok(!service.loaded.has(first.id));
  const ui = {
    selected: main.id, comment: first.id, drafts: { [first.id]: 'discard', [second.id]: 'keep' },
    positions: { [first.id]: 4, [main.id]: 123 }, rewriteDrafts: { [proposal.id]: 'discard candidate', other: 'keep candidate' },
    panel: 'discussion', panelOpen: true, dark: false, showVersions: {}, viewedVersions: {}
  };
  const cleaned = forgetDiscussion(ui, deleted);
  assert.equal(cleaned.comment, undefined);
  assert.deepEqual(cleaned.drafts, { [second.id]: 'keep' });
  assert.deepEqual(cleaned.positions, { [main.id]: 123 });
  assert.deepEqual(cleaned.rewriteDrafts, { other: 'keep candidate' });
  assert.equal(ui.drafts[first.id], 'discard');
  const recovered = new Store(path); await recovered.load();
  assert.ok(!recovered.state.conversations.some(item => item.id === first.id));
  assert.deepEqual(recovered.state.conversations.find(item => item.id === main.id).messages, JSON.parse(JSON.stringify(versions)));
  await assert.rejects(service.send({ id: first.id, text: 'late send' }), /找不到会话/);
  await assert.rejects(service.deleteComment(main.id), /只能删除独立讨论/);
}));

test('conversation cleanup cascades revisions and discussions, persists and preserves workspace files and other UI state', async () => withService(async ({ service, store, path }) => {
  const workspacePath = join(path, 'workspace'); await mkdir(workspacePath);
  const file = join(workspacePath, 'generated.md'); await writeFile(file, 'keep generated file');
  const workspace = await service.addWorkspace(workspacePath);
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const answer = main.messages.at(-1);
  const first = await paragraphComment(service, main, answer, 0);
  const other = await service.createConversation(workspace.id); await finish(service, other);
  const second = await paragraphComment(service, main, answer, 1);
  await finish(service, first, 'Changed first paragraph');
  const proposal = first.messages.at(-1).rewrite;
  const revision = await service.applyRewrite({ commentId: first.id, proposalId: proposal.id, replacement: proposal.replacement });
  await service.restoreAnswer({ conversationId: main.id, answerId: answer.id });
  const kept = structuredClone(other), workspaces = structuredClone(store.state.workspaces);
  const family = [main, first, second], messageIds = family.flatMap(item => item.messages.map(message => message.id));
  const ui = {
    selected: main.id, comment: second.id, drafts: { [main.id]: 'main', [first.id]: 'comment', [other.id]: 'keep' },
    positions: { [main.id]: 400, [second.id]: 10, [other.id]: 120 },
    rewriteDrafts: { [proposal.id]: 'discard', keep: 'candidate' }, showVersions: { [revision.id]: true, kept: true },
    viewedVersions: { [answer.id]: revision.id, kept: 'kept-version' }, panel: 'discussion', panelOpen: true, dark: true
  };
  const deleted = await service.deleteConversation(main.id);
  assert.deepEqual(deleted, { id: main.id, conversationIds: family.map(item => item.id), messageIds, proposalIds: [proposal.id] });
  assert.deepEqual(store.state.conversations, [kept]);
  assert.deepEqual(store.state.workspaces, workspaces);
  assert.equal(await readFile(file, 'utf8'), 'keep generated file');
  for (const item of family) { assert.ok(!service.loaded.has(item.id)); assert.ok(!service.busy.has(item.id)); }
  const clean = forgetConversation(ui, deleted);
  assert.equal(clean.selected, undefined); assert.equal(clean.comment, undefined);
  assert.deepEqual(clean.drafts, { [other.id]: 'keep' }); assert.deepEqual(clean.positions, { [other.id]: 120 });
  assert.deepEqual(clean.rewriteDrafts, { keep: 'candidate' });
  assert.deepEqual(clean.showVersions, { kept: true }); assert.deepEqual(clean.viewedVersions, { kept: 'kept-version' });
  assert.equal(clean.dark, true); assert.equal(ui.drafts[main.id], 'main');
  const unaffected = { ...ui, selected: other.id, comment: 'other-comment' };
  assert.equal(forgetConversation(unaffected, deleted).selected, other.id);
  assert.equal(forgetConversation(unaffected, deleted).comment, 'other-comment');
  const recovered = new Store(path); await recovered.load();
  assert.deepEqual(recovered.state.conversations, JSON.parse(JSON.stringify([kept])));
  await assert.rejects(service.send({ id: main.id, text: 'late' }), /找不到会话/);
}));

test('conversation deletion stops its approved writer and child reader while an unrelated reader continues', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const child = await paragraphComment(service, main, main.messages.at(-1), 0);
  const other = await service.createConversation((await service.addWorkspace(path)).id);
  await service.send({ id: child.id, text: 'WAIT_CHILD' });
  await service.send({ id: other.id, text: 'WAIT_OTHER' });
  await service.send({ id: main.id, text: 'APPROVAL' });
  await waitFor(() => service.pending.size > 0);
  const request = [...service.pending.values()][0], otherTurn = other.activeTurn;
  const lateThread = main.threadId, lateTurn = main.activeTurn;
  await service.deleteConversation(main.id);
  assert.equal(service.pending.size, 0);
  assert.ok(!service.loaded.has(main.id) && !service.loaded.has(child.id));
  assert.ok(!service.busy.has(main.id) && !service.busy.has(child.id));
  assert.equal(other.activeTurn, otherTurn); assert.equal(other.error, undefined);
  assert.equal(service.rpc.ready, true);
  assert.equal(service.loaded.get(other.id), service.rpc);
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(log.some(item => item.id === request.rpcId && item.result?.decision === 'decline'));
  assert.ok(!log.some(item => item.method === 'thread/unsubscribe' && item.params.threadId === other.threadId));
  service.notification(service.rpc, { method: 'item/agentMessage/delta', params: { threadId: lateThread, turnId: lateTurn, itemId: 'late', delta: 'late' } });
  assert.deepEqual(store.state.conversations.map(item => item.id), [other.id]);
  const writer = await service.createConversation(workspace.id);
  await finish(service, writer, 'write after deletion');
  await service.interrupt(other.id); await waitFor(() => !other.activeTurn);
  await finish(service, other, 'reader continues');
}));

test('family is frozen during child preparation and concurrent annotation creation cannot leave an orphan', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const answer = main.messages.at(-1), child = await paragraphComment(service, main, answer, 0);
  const save = store.save.bind(store);
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), prepared = new Promise(resolve => { entered = resolve; });
  store.save = () => child.threadId && child.activeTurn === 'preparing' ? (entered(), held.then(save)) : save();
  try {
    const sending = service.send({ id: child.id, text: 'CANCELLED_FAMILY' }).catch(error => error.message);
    await prepared;
    const creating = paragraphComment(service, main, answer, 1).catch(error => error.message);
    const deleting = service.deleteConversation(main.id);
    await assert.rejects(service.send({ id: main.id, text: 'late main' }), /正在删除/);
    await assert.rejects(service.send({ id: child.id, text: 'late child' }), /正在删除/);
    await assert.rejects(service.deleteConversation(main.id), /正在删除/);
    await assert.rejects(service.deleteComment(child.id), /正在删除/);
    await assert.rejects(service.restoreAnswer({ conversationId: main.id, answerId: answer.id }), /正在删除/);
    assert.match(await creating, /正在删除|已删除/);
    release(); assert.match(await sending, /发送已取消/);
    await deleting;
  } finally { release(); store.save = save; }
  assert.equal(store.state.conversations.length, 0);
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(!log.some(item => item.method === 'turn/start' && item.params.threadId === child.threadId));
  assert.ok(log.some(item => item.method === 'thread/unsubscribe' && item.params.threadId === child.threadId));
  const other = await service.createConversation(workspace.id); await finish(service, other, 'lock released');
}));

test('failed cascade save restores original order without discarding a conversation created while saving', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const child = await paragraphComment(service, main, main.messages.at(-1), 0); await finish(service, child);
  const other = await service.createConversation(workspace.id);
  const before = [...store.state.conversations], history = structuredClone(main.messages), save = store.save.bind(store);
  let entered, rejectSave, failNext = true;
  const enteredSave = new Promise(resolve => { entered = resolve; });
  const held = new Promise((resolve, reject) => { rejectSave = reject; });
  store.save = () => {
    if (!store.state.conversations.includes(main) && failNext) { failNext = false; entered(); return held; }
    return save();
  };
  try {
    const deleting = service.deleteConversation(main.id).catch(error => error.message);
    await enteredSave;
    const created = await service.createConversation(workspace.id);
    rejectSave(new Error('injected cascade save failure'));
    assert.equal(await deleting, 'injected cascade save failure');
    assert.deepEqual(store.state.conversations, [...before, created]);
    assert.deepEqual(main.messages, history);
    assert.equal(service.deleting.size, 0);
    await finish(service, child, 'discussion after save failure');
    await service.deleteConversation(main.id);
    assert.deepEqual(store.state.conversations.map(item => item.id), [other.id, created.id]);
    const recovered = new Store(path); await recovered.load();
    assert.deepEqual(recovered.state.conversations.map(item => item.id), [other.id, created.id]);
  } finally { store.save = save; }
}));

test('partial family release failure keeps all records and permits resuming and retrying', async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const child = await paragraphComment(service, main, main.messages.at(-1), 0); await finish(service, child);
  const before = structuredClone(store.state.conversations), owner = service.loaded.get(child.id);
  const unsubscribe = owner.unsubscribe.bind(owner);
  owner.unsubscribe = id => id === child.threadId ? Promise.reject(new Error('injected child release failure')) : unsubscribe(id);
  try { await assert.rejects(service.deleteConversation(main.id), /child release failure/); }
  finally { owner.unsubscribe = unsubscribe; }
  assert.deepEqual(store.state.conversations, before);
  assert.equal(service.loaded.has(main.id), false); assert.equal(service.loaded.get(child.id), owner);
  assert.equal(service.deleting.size, 0);
  await finish(service, main, 'resume main after release failure');
  await finish(service, child, 'continue child after release failure');
  await service.deleteConversation(main.id);
  assert.equal(store.state.conversations.length, 0);
}));

test('deleting the final conversation stays empty and restart creates a new thread without restoring deleted history', async () => withService(async ({ service, store, path }) => {
  const main = await service.createConversation(); await finish(service, main);
  const thread = main.threadId;
  const child = await paragraphComment(service, main, main.messages.at(-1), 0);
  await assert.rejects(service.deleteConversation(child.id), /只能删除主会话/);
  await service.deleteConversation(main.id);
  assert.equal(store.state.conversations.length, 0);
  const recovered = new Store(path); await recovered.load();
  assert.equal(recovered.state.conversations.length, 0);
  await service.initialize();
  const created = store.state.conversations[0];
  assert.notEqual(created.id, main.id); assert.equal(created.messages.length, 0);
  assert.equal(store.state.workspaces.filter(item => item.kind === 'chat').length, 1);
  await finish(service, created);
  assert.notEqual(created.threadId, thread);
  assert.equal(store.state.conversations.length, 1);
}));

test('deleting a running writer stops only that discussion and releases its lock before another write', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const first = await paragraphComment(service, main, main.messages.at(-1), 0), second = await paragraphComment(service, main, main.messages.at(-1), 1);
  await service.send({ id: second.id, text: 'WAIT_READ' });
  await service.send({ id: first.id, text: 'WAIT_TOOL' });
  const readTurn = second.activeTurn;
  await waitFor(() => first.tools.some(item => item.output));
  const thread = first.threadId, turn = first.activeTurn;
  await service.deleteComment(first.id);
  assert.ok(!service.busy.has(first.id)); assert.ok(!service.loaded.has(first.id));
  assert.equal(first.tools.at(-1).status, 'interrupted');
  assert.equal(second.activeTurn, readTurn);
  await finish(service, main, 'A new write');
  service.notification(service.rpc, { method: 'item/agentMessage/delta', params: { threadId: thread, turnId: turn, itemId: 'late', delta: 'late reply' } });
  assert.ok(!service.store.state.conversations.some(item => item.id === first.id));
}));

test('deleting during preparation prevents submission and waits for the prepared thread to be released', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0);
  const save = store.save.bind(store);
  let release, entered;
  const held = new Promise(resolve => { release = resolve; }), prepared = new Promise(resolve => { entered = resolve; });
  store.save = () => {
    if (comment.threadId && comment.activeTurn === 'preparing') { entered(); return held.then(save); }
    return save();
  };
  const send = service.send({ id: comment.id, text: 'CANCELLED_PREPARATION' }).catch(error => error.message);
  await prepared;
  const deleting = service.deleteComment(comment.id);
  await assert.rejects(service.send({ id: comment.id, text: 'duplicate' }), /正在删除/);
  await assert.rejects(service.deleteComment(comment.id), /正在删除/);
  release();
  assert.match(await send, /发送已取消/);
  await deleting; store.save = save;
  assert.ok(!service.loaded.has(comment.id));
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(!log.some(item => item.method === 'turn/start' && item.params.threadId === comment.threadId));
  assert.ok(log.some(item => item.method === 'thread/unsubscribe' && item.params.threadId === comment.threadId));
  await finish(service, main, 'write after cancelled preparation');
}));

test('failed discussion removal restores its record and permits retry', async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0); await finish(service, comment);
  const save = store.save.bind(store), before = structuredClone(comment);
  store.save = () => Promise.reject(new Error('injected delete save failure'));
  try { await assert.rejects(service.deleteComment(comment.id), /delete save failure/); }
  finally { store.save = save; }
  assert.deepEqual(store.state.conversations.find(item => item.id === comment.id), before);
  await finish(service, comment, 'retry discussion');
  await service.deleteComment(comment.id);
  assert.ok(!store.state.conversations.some(item => item.id === comment.id));
}));

test('a failed thread release preserves a discussion and another discussion can continue', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const first = await paragraphComment(service, main, main.messages.at(-1), 0), second = await paragraphComment(service, main, main.messages.at(-1), 1);
  await finish(service, first);
  const rpc = service.loaded.get(first.id), unsubscribe = rpc.unsubscribe.bind(rpc);
  rpc.unsubscribe = () => Promise.reject(new Error('injected delete release failure'));
  try { await assert.rejects(service.deleteComment(first.id), /delete release failure/); }
  finally { rpc.unsubscribe = unsubscribe; }
  assert.ok(service.store.state.conversations.includes(first));
  assert.equal(service.loaded.get(first.id), rpc);
  await finish(service, second);
  await service.deleteComment(first.id);
}));

test('a turn not yet active in Codex can still be deleted after waiting for its writer to close', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0);
  await service.send({ id: comment.id, text: 'WAIT_START_RACE' });
  const rpc = service.loaded.get(comment.id), request = rpc.request.bind(rpc);
  rpc.request = (method, ...args) => method === 'turn/interrupt'
    ? Promise.reject(new Error('no active turn to interrupt')) : request(method, ...args);
  try { await service.deleteComment(comment.id); }
  finally { rpc.request = request; }
  assert.equal(comment.activeTurn, undefined);
  assert.ok(!service.loaded.has(comment.id) && !service.busy.has(comment.id));
  await finish(service, main, 'write after writer closed');
}));

test('two comment rewrites run concurrently and merge into the latest answer without overwriting either paragraph', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main);
  const original = main.messages.at(-1), originalCopy = structuredClone(original);
  const first = await paragraphComment(service, main, original, 0), second = await paragraphComment(service, main, original, 1);
  await Promise.all([
    service.send({ id: first.id, text: 'New first paragraph, now longer.' }),
    service.send({ id: second.id, text: 'New second paragraph.' })
  ]);
  assert.ok(first.activeTurn && second.activeTurn);
  await assert.rejects(service.send({ id: first.id, text: 'regenerate', regenerate: original.id }), /先停止/);
  await waitFor(() => !first.activeTurn && !second.activeTurn);
  assert.notEqual(first.threadId, second.threadId);
  const a = first.messages.at(-1).rewrite, b = second.messages.at(-1).rewrite;
  assert.equal(a.baseAnswerId, original.id); assert.equal(b.baseAnswerId, original.id);
  const [v2, v3] = await Promise.all([
    service.applyRewrite({ commentId: first.id, proposalId: a.id, replacement: a.replacement }),
    service.applyRewrite({ commentId: second.id, proposalId: b.id, replacement: b.replacement })
  ]);
  assert.equal(v2.version, 2); assert.equal(v3.version, 3); assert.equal(v3.replaces, v2.id);
  assert.equal(v3.text, 'New first paragraph, now longer.\n\nNew second paragraph.');
  assert.deepEqual(original, originalCopy);
  assert.equal(first.answerId, original.id); assert.equal(second.answerVersion, 1);
  assert.equal(first.quote, 'First paragraph.');
  assert.equal(a.appliedAnswerId, v2.id); assert.equal(b.appliedAnswerId, v3.id);
  await assert.rejects(service.applyRewrite({ commentId: first.id, proposalId: a.id, replacement: 'again' }), /已经应用/);
  await store.save();
  const recovered = new Store(path); await recovered.load();
  assert.equal(latestAnswer(recovered.state.conversations.find(item => item.id === main.id).messages, original).text, v3.text);
  assert.equal(recovered.state.conversations.find(item => item.id === second.id).messages.at(-1).rewrite.appliedAnswerId, v3.id);
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const starts = log.filter(item => item.method === 'turn/start' && item.params.outputSchema);
  assert.equal(starts.length, 2);
  assert.equal(starts[0].params.sandboxPolicy, undefined);
  assert.equal(JSON.parse(starts[1].params.input[0].text).rewriteTarget.original, 'Second paragraph.');
}));

test('overlapping proposals conflict; restoring creates a new version and invalidates outstanding proposals', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1);
  const first = await paragraphComment(service, main, original, 0), second = await paragraphComment(service, main, original, 0);
  await Promise.all([finish(service, first, 'A'), finish(service, second, 'B')]);
  const a = first.messages.at(-1).rewrite, b = second.messages.at(-1).rewrite;
  const v2 = await service.applyRewrite({ commentId: first.id, proposalId: a.id, replacement: a.replacement });
  await assert.rejects(service.applyRewrite({ commentId: second.id, proposalId: b.id, replacement: b.replacement }), /已被修改/);
  assert.equal(b.status, 'conflict'); assert.equal(latestAnswer(main.messages, original).id, v2.id);
  const v3 = await service.restoreAnswer({ conversationId: main.id, answerId: original.id });
  assert.equal(v3.version, 3); assert.equal(v3.text, original.text); assert.equal(v3.replaces, v2.id);
  assert.equal(v3.revision.restoredFrom, original.id);
  assert.ok(main.messages.includes(v2));
  await assert.rejects(service.applyRewrite({ commentId: second.id, proposalId: b.id, replacement: 'C' }), /已被修改/);
}));

test('revisions reach subsequent main and already-synced comment turns while the original reference stays fixed', async () => withService(async ({ service, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1), comment = await paragraphComment(service, main, original, 1);
  await finish(service, comment, 'Changed paragraph');
  const proposal = comment.messages.at(-1).rewrite;
  const v2 = await service.applyRewrite({ commentId: comment.id, proposalId: proposal.id, replacement: 'Manually edited candidate' });
  const context = JSON.parse(commentInput(main, comment, 'Follow up').text);
  assert.equal(context.mainHistoryDelta.length, 0);
  assert.equal(context.currentAnswers[0].text, v2.text);
  assert.equal(context.immutableReference.fullAnswer, original.text);
  await finish(service, comment, 'Follow up');
  await finish(service, main, 'Continue using the edited answer');
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const input = log.filter(item => item.method === 'turn/start' && item.params.threadId === main.threadId).at(-1).params.input[0].text;
  assert.equal(JSON.parse(input).currentAnswers[0].text, v2.text);
  assert.equal(currentAnswers(main)[0].answerId, v2.id);
}));

test('a failed revision save rolls back the proposal and allows an exact retry', async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1), comment = await paragraphComment(service, main, original, 0);
  await finish(service, comment, 'New paragraph');
  const proposal = comment.messages.at(-1).rewrite, save = store.save.bind(store);
  store.save = () => Promise.reject(new Error('injected revision save failure'));
  try { await assert.rejects(service.applyRewrite({ commentId: comment.id, proposalId: proposal.id, replacement: proposal.replacement }), /injected revision/); }
  finally { store.save = save; }
  assert.equal(latestAnswer(main.messages, original).id, original.id);
  assert.equal(proposal.status, 'ready'); assert.equal(proposal.appliedAnswerId, undefined);
  const v2 = await service.applyRewrite({ commentId: comment.id, proposalId: proposal.id, replacement: proposal.replacement });
  assert.equal(v2.version, 2); assert.equal(proposal.status, 'applied');
}));

test('invalid or interrupted structured output cannot be applied and the discussion can retry', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0);
  await service.send({ id: comment.id, text: 'INVALID_REWRITE' });
  await waitFor(() => !comment.activeTurn);
  assert.match(comment.error, /未返回有效/); assert.equal(comment.messages.at(-1).rewrite, undefined);
  await service.send({ id: comment.id, text: 'PARTIAL_RESPONSE' });
  await waitFor(() => comment.messages.at(-1)?.text === '已经想好调整方向');
  await service.interrupt(comment.id); await waitFor(() => !comment.activeTurn);
  assert.equal(comment.messages.at(-1).rewrite, undefined);
  assert.equal(comment.messages.at(-1).text, '已经想好调整方向');
  assert.equal(comment.messages.at(-1).status, 'interrupted');
  await service.send({ id: comment.id, text: 'INVALID_REPLACEMENT' });
  await waitFor(() => !comment.activeTurn);
  assert.match(comment.error, /未返回有效/);
  assert.equal(comment.messages.at(-1).rewrite, undefined);
  await finish(service, comment, 'Valid replacement');
  assert.equal(comment.messages.at(-1).rewrite.replacement, 'Valid replacement');
}));

test('regeneration reserves its answer during preparation and an interrupted regeneration permits later adoption', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1), comment = await paragraphComment(service, main, original, 0);
  await finish(service, comment, 'Changed first paragraph');
  const proposal = comment.messages.at(-1).rewrite;
  const pending = service.send({ id: main.id, text: 'WAIT_REGEN', regenerate: original.id });
  await assert.rejects(service.applyRewrite({ commentId: comment.id, proposalId: proposal.id, replacement: proposal.replacement }), /正在重新生成/);
  await pending;
  await service.interrupt(main.id); await waitFor(() => !main.activeTurn);
  const v2 = await service.applyRewrite({ commentId: comment.id, proposalId: proposal.id, replacement: proposal.replacement });
  assert.equal(v2.version, 2);
  await assert.rejects(service.send({ id: main.id, text: 'old regenerate', regenerate: original.id }), /当前已完成/);
}));

test('legacy discussions gain source ranges on startup without changing their immutable references or history', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 1);
  await finish(service, comment, 'An existing discussion');
  delete comment.sourceRange;
  const before = JSON.parse(JSON.stringify(comment));
  await store.save();
  const recovered = new Store(path); await recovered.load();
  const restored = new Service(recovered);
  try {
    await restored.initialize();
    const migrated = recovered.state.conversations.find(item => item.id === comment.id);
    assert.equal(commentTarget(recovered.state.conversations.find(item => item.id === main.id), migrated).original, 'Second paragraph.');
    const { sourceRange, ...unchanged } = migrated;
    assert.deepEqual(unchanged, before);
    assert.deepEqual(sourceRange, { start: 18, end: 35 });
  } finally { await restored.close(); }
}));

test('ordinary comments stream a readable explanation without a proposal or a manual mode', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0);
  const streamed = [];
  service.on('event', event => {
    if (event.type === 'snapshot') {
      const answer = comment.messages.at(-1);
      if (answer?.role === 'assistant' && answer.status === 'streaming') streamed.push(answer.text);
    }
  });
  await finish(service, comment, 'Explain this');
  assert.ok(streamed.some(text => text.includes('先理解')));
  assert.ok(streamed.every(text => !text.includes('"reply":') && !text.includes('"replacement":') && !text.endsWith('\\')));
  assert.equal(comment.messages.at(-1).text, '这句话的意思是："先理解，再行动"。\n目前无需改写。');
  assert.equal(comment.messages.at(-1).rewrite, undefined);
  assert.equal(main.messages.length, 2);
}));

test('a discussion continues refining its adopted span after another paragraph changes and after restart', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1);
  const first = await paragraphComment(service, main, original, 0), second = await paragraphComment(service, main, original, 1);
  await finish(service, second, 'Changed second paragraph');
  await service.applyRewrite({ commentId: second.id, proposalId: second.messages.at(-1).rewrite.id, replacement: 'User adopted candidate' });
  await finish(service, first, 'New first paragraph, longer.');
  await service.applyRewrite({ commentId: first.id, proposalId: first.messages.at(-1).rewrite.id, replacement: first.messages.at(-1).rewrite.replacement });
  await store.save();
  const recovered = new Store(path); await recovered.load();
  const restoredMain = recovered.state.conversations.find(item => item.id === main.id);
  const restoredComment = recovered.state.conversations.find(item => item.id === second.id);
  assert.equal(commentTarget(restoredMain, restoredComment).original, 'User adopted candidate');
  await finish(service, second, 'Changed second paragraph again');
  const proposal = second.messages.at(-1).rewrite;
  assert.equal(proposal.original, 'User adopted candidate');
  assert.equal(proposal.range.start, 'New first paragraph, longer.\n\n'.length);
  assert.equal(second.messages.at(-1).text, '建议调整这段，让表达更清楚。');
  const v4 = await service.applyRewrite({ commentId: second.id, proposalId: proposal.id, replacement: proposal.replacement });
  assert.equal(v4.version, 4);
  assert.equal(v4.text, 'New first paragraph, longer.\n\nChanged second paragraph again');
  assert.equal(second.quote, 'Second paragraph.');
  assert.equal(second.answerId, original.id);
}));

test('unmappable or stale references still allow explanations without offering an unsafe replacement', async () => withService(async ({ service, path, workspace }) => {
  const main = await service.createConversation(workspace.id); await finish(service, main);
  const original = main.messages.at(-1), comment = await paragraphComment(service, main, original, 0);
  delete comment.sourceRange;
  await finish(service, comment, 'Explain this');
  assert.equal(comment.messages.at(-1).rewrite, undefined);
  comment.sourceRange = { start: 0, end: 16 };
  await finish(service, main, 'Regenerate', { regenerate: original.id });
  await finish(service, comment, 'Changed stale paragraph');
  assert.equal(comment.messages.at(-1).rewrite, undefined);
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const context = JSON.parse(log.filter(item => item.method === 'turn/start' && item.params.threadId === comment.threadId).at(-1).params.input[0].text);
  assert.equal(context.rewriteTarget, null);
  assert.match(context.rewriteUnavailable, /重新生成/);
  assert.equal(context.immutableReference.fullAnswer, original.text);
}));

test('source mapping replaces exact repeated text, Markdown wrappers, code and continuous cross-paragraph selections', () => {
  const source = '# 标题\r\n\r\n重复 **词语** 与 [链接](https://example.com)\r\n\r\n重复 词语\r\n\r\n```js\r\nconst n = 1;\r\n```';
  const content = mappedBlocks(source, 'a');
  const selected = (index, start, end) => selectionRange(source, 'a', [{ blockId: `a:${index}`, start, end }]);
  const repeat = selected(2, 3, 5);
  assert.equal(source.slice(repeat.start, repeat.end), '词语');
  assert.ok(repeat.start > source.indexOf('https://'));
  const bold = selected(1, 3, 5), link = selected(1, 8, 10);
  assert.equal(source.slice(bold.start, bold.end), '**词语**');
  assert.equal(source.slice(link.start, link.end), '[链接](https://example.com)');
  const partial = selected(1, 3, 4);
  assert.equal(source.slice(partial.start, partial.end), '词');
  assert.throws(() => selected(1, 4, 7), /跨越/);
  const code = selected(3, 6, 7);
  assert.equal(source.slice(code.start, code.end), 'n');
  const cross = selectionRange(source, 'a', [
    { blockId: 'a:1', start: 0, end: content[1].text.length },
    { blockId: 'a:2', start: 0, end: 2 }
  ]);
  assert.equal(source.slice(cross.start, cross.end), '重复 **词语** 与 [链接](https://example.com)\r\n\r\n重复');
  assert.throws(() => selectionRange(source, 'a', [{ blockId: 'a:1', start: 0, end: 1 }, { blockId: 'a:3', start: 0, end: 1 }]), /连续/);
});

test('RPC streaming, persistent independent comment threads, parent delta sync, and immutable versions', async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main);
  assert.equal(main.messages.at(-1).text, 'First paragraph.\n\nSecond paragraph.');
  assert.equal(main.tools[0].output, '/tmp/test\n');
  const original = main.messages.at(-1);
  const comment = await service.createComment({ parentId: main.id, answerId: original.id, quote: 'First paragraph.', anchors: [{ blockId: `${original.id}:0`, start: 0, end: 16 }] });
  await finish(service, comment, 'Explain this');
  assert.notEqual(main.threadId, comment.threadId);
  assert.deepEqual(comment.syncedTurnIds, parentSnapshot(main).turnIds);
  await finish(service, main, 'Updated main conclusion');
  const context = JSON.parse(commentInput(main, comment, 'Follow up').text);
  assert.equal(context.mainHistoryDelta.length, 1);
  assert.equal(context.immutableReference.fullAnswer, original.text);
  assert.equal(context.task, 'Follow up');
  await finish(service, comment, 'Follow up');
  assert.equal(JSON.parse(commentInput(main, comment, 'Again').text).mainHistoryDelta.length, 0);
  await finish(service, main, 'Regenerate', { regenerate: original.id });
  assert.equal(main.messages.at(-1).replaces, original.id);
  assert.equal(main.messages.at(-1).version, 2);
  assert.equal(comment.answerVersion, 1);
  assert.equal(comment.quote, 'First paragraph.');
  await store.save();
  const recovered = new Store(path); await recovered.load();
  assert.equal(recovered.state.conversations.find(item => item.id === comment.id).threadId, comment.threadId);
  const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const requests = log.filter(item => item.method === 'turn/start' && item.params.threadId === comment.threadId);
  assert.equal(JSON.parse(requests[0].params.input[0].text).mainHistoryDelta.length, 1);
  assert.equal(JSON.parse(requests[1].params.input[0].text).mainHistoryDelta.length, 1);
  assert.equal(requests[0].params.sandboxPolicy, undefined);
  assert.ok(log.filter(item => item.method === 'thread/start').every(item => item.params.config === undefined));
}));

test('snapshot excludes live parent turn; same-directory turns overlap and interrupt independently', async () => withService(async ({ service, workspace }) => {
  const first = await service.createConversation(workspace.id);
  const second = await service.createConversation(workspace.id);
  await finish(service, first);
  const expected = parentSnapshot(first).turnIds;
  await service.send({ id: first.id, text: 'WAIT' });
  assert.deepEqual(parentSnapshot(first).turnIds, expected);
  await service.send({ id: second.id, text: 'WAIT' });
  const secondTurn = second.activeTurn;
  assert.ok(first.activeTurn && secondTurn);
  assert.notEqual(first.threadId, second.threadId);
  assert.notEqual(first.activeTurn, secondTurn);
  await service.interrupt(first.id);
  while (first.activeTurn) await once(service, 'event');
  assert.equal(second.activeTurn, secondTurn);
  await service.send({ id: second.id, text: 'finish second' });
  while (second.activeTurn) await once(service, 'event');
  assert.equal(second.messages.at(-1).text, 'finish second');
  assert.equal(second.error, undefined);
}));

test('comment and ordinary approvals are routed to their owning threads without automatic rejection', async () => withService(async ({ service, workspace, path }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main);
  const comment = await paragraphComment(service, main, main.messages.at(-1), 0);
  await service.send({ id: comment.id, text: 'APPROVAL' });
  await waitFor(() => service.pending.size === 1);
  const commentRequest = [...service.pending.values()][0];
  assert.equal(commentRequest.view.conversationId, comment.id);
  assert.doesNotMatch(await readFile(join(path, 'rpc.jsonl'), 'utf8'), /"decision":"decline"/);
  await service.reply({ id: commentRequest.view.id, accept: true });
  await waitFor(async () => (await readFile(join(path, 'rpc.jsonl'), 'utf8')).includes('"decision":"accept"'));
  await service.interrupt(comment.id);
  while (comment.activeTurn) await once(service, 'event');
  await service.send({ id: main.id, text: 'APPROVAL' });
  while (!service.pending.size) await once(service, 'event');
  const request = [...service.pending.values()][0];
  assert.equal(request.view.conversationId, main.id);
  await service.reply({ id: request.view.id, accept: false });
  assert.equal(service.pending.size, 0);
  await assert.rejects(service.reply({ id: request.view.id, accept: true }), /已经结束/);
  await service.interrupt(main.id);
  while (main.activeTurn) await once(service, 'event');
  assert.equal(service.pending.size, 0);
  await finish(service, main, 'after approval cancellation');
}));

test('reconnecting with a different account replaces an unavailable saved model and keeps supported preferences', async () => withService(async ({ service, store }) => {
  store.state.preferences.model = 'old-account-model';
  store.state.preferences.effort = 'unsupported';
  await store.save();
  await service.connect(fixture);
  assert.equal(store.state.preferences.model, 'test-model');
  assert.equal(store.state.preferences.effort, 'medium');
  await service.connect(fixture);
  assert.equal(store.state.preferences.model, 'test-model');
  assert.equal(store.state.preferences.effort, 'medium');
  store.state.preferences.effort = 'unsupported';
  await service.connect(fixture);
  assert.equal(store.state.preferences.effort, 'medium');
}));

test('account changes refresh model capabilities without interrupting an accepted task', async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await service.send({ id: main.id, text: 'WAIT' });
  const activeTurn = main.activeTurn;
  const request = service.rpc.request.bind(service.rpc);
  service.rpc.request = (method, params, timeout) => method === 'model/list'
    ? Promise.resolve({ data: [{ model: 'new-model', displayName: 'New', isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'high' }], defaultReasoningEffort: 'high', inputModalities: ['text'] }] })
    : request(method, params, timeout);
  service.notification(service.rpc, { method: 'account/login/completed', params: { success: true } });
  await waitFor(() => store.state.preferences.model === 'new-model');
  assert.equal(store.state.preferences.effort, 'high');
  assert.equal(service.runtime.models[0].images, false);
  assert.match(service.runtime.account, /ChatGPT/);
  assert.equal(main.activeTurn, activeTurn);
  await service.interrupt(main.id);
  await waitFor(() => !main.activeTurn);
}));

test('independent MCP requests remain available between turns and resolve without a busy task', async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main);
  service.serverRequest(service.rpc, { id: 'idle-form', method: 'mcpServer/elicitation/request',
    params: { threadId: main.threadId, turnId: null, serverName: 'test', message: 'Choose', requestedSchema: { type: 'object' } } });
  assert.equal(service.snapshot().pending.length, 1);
  await finish(service, main);
  assert.equal(service.snapshot().pending.length, 1);
  service.notification(service.rpc, { method: 'serverRequest/resolved', params: { requestId: 'idle-form' } });
  assert.equal(service.snapshot().pending.length, 0);
}));

test('overlapping capability refresh waits for the latest account result', async () => withService(async ({ service, store }) => {
  const request = service.rpc.request.bind(service.rpc);
  let calls = 0;
  service.rpc.request = async (method, params, timeout) => {
    if (method !== 'model/list') return request(method, params, timeout);
    const current = ++calls;
    await delay(current === 1 ? 5 : 40);
    return { data: [{ model: `account-${current}`, displayName: 'Account', isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', inputModalities: ['text'] }] };
  };
  const first = service.refreshCapabilities();
  const latest = service.refreshCapabilities();
  await first;
  assert.equal(store.state.preferences.model, 'account-2');
  await latest;
}));

test('workspace changes release only their thread and preserve independent comment history', { timeout: 10000 }, async () => withService(async ({ service, workspace, path }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main, 'initial read');
  const threadId = main.threadId;
  const answer = main.messages.at(-1);
  const original = structuredClone(answer);
  const comment = await service.createComment({
    parentId: main.id, answerId: answer.id, quote: 'First paragraph.',
    anchors: [{ blockId: `${answer.id}:0`, start: 0, end: 16 }]
  });
  await service.send({ id: comment.id, text: 'WAIT_INDEPENDENT_READ' });
  const commentTurn = comment.activeTurn;
  const readProcess = service.rpc;
  const other = await service.addWorkspace(path);
  for (const current of [other, workspace, other, workspace]) {
    main.workspaceId = current.id;
    await finish(service, main, `switch to ${current.name}`);
    assert.equal(main.threadId, threadId);
    assert.equal(comment.activeTurn, commentTurn);
    assert.equal(comment.error, undefined);
    assert.equal(readProcess.ready, true);
  }
  assert.equal(main.messages.filter(message => message.role === 'assistant').length, 5);
  assert.deepEqual(main.messages.find(message => message.id === answer.id), original);
  assert.equal(comment.answerId, answer.id);
  await service.interrupt(comment.id);
  await waitFor(() => !comment.activeTurn);
}));

test('failed workspace handoff can resume and retry with the same history', { timeout: 10000 }, async () => withService(async ({ service, workspace, path }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main, 'initial read');
  const threadId = main.threadId;
  const history = structuredClone(main.messages);
  main.workspaceId = (await service.addWorkspace(path)).id;
  const request = service.rpc.request.bind(service.rpc);
  let failNext = true;
  service.rpc.request = (method, params, timeout) => {
    if (method === 'thread/resume' && failNext) {
      failNext = false;
      return Promise.reject(new Error('injected resume failure'));
    }
    return request(method, params, timeout);
  };
  try {
    await assert.rejects(service.send({ id: main.id, text: 'failed execution' }), /injected resume failure/);
    assert.equal(main.activeTurn, undefined);
    assert.deepEqual(main.messages, history);
    assert.equal(service.loaded.has(main.id), false);
    await finish(service, main, 'read after failed handoff');
    await finish(service, main, 'retry execution');
    assert.equal(main.threadId, threadId);
    assert.deepEqual(main.messages.slice(0, history.length), history);
  } finally { service.rpc.request = request; }
}));

test('failed unsubscribe preserves the old owner and permits a later workspace change', { timeout: 10000 }, async () => withService(async ({ service, workspace, path }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main, 'initial read');
  const threadId = main.threadId;
  const owner = service.rpc;
  main.workspaceId = (await service.addWorkspace(path)).id;
  const request = owner.request.bind(owner);
  const listeners = owner.listenerCount('notification');
  let failNext = true;
  owner.request = (method, params, timeout) => {
    if (method === 'thread/unsubscribe' && failNext) {
      failNext = false;
      return Promise.reject(new Error('injected unsubscribe failure'));
    }
    return request(method, params, timeout);
  };
  try {
    await assert.rejects(service.send({ id: main.id, text: 'failed switch' }), /injected unsubscribe failure/);
    assert.equal(service.loaded.get(main.id), owner);
    assert.equal(main.activeTurn, undefined);
    assert.equal(owner.listenerCount('notification'), listeners);
    await finish(service, main, 'continue read');
    await finish(service, main, 'retry switch');
    assert.equal(main.threadId, threadId);
    assert.equal(owner.listenerCount('notification'), listeners);
  } finally { owner.request = request; }
}));

test('first launch and ordinary new chats do not require a selected folder; existing history persists', async () => withService(async ({ service, store, path, workspace }) => {
  await service.initialize();
  const main = store.state.conversations[0];
  const chatWorkspace = store.state.workspaces.find(item => item.id === main.workspaceId);
  assert.equal(chatWorkspace.kind, 'chat');
  assert.notEqual(chatWorkspace.path, workspace.path);
  await finish(service, main);
  await service.initialize();
  assert.equal(store.state.conversations.length, 1);
  const second = await service.createConversation();
  assert.equal(second.workspaceId, main.workspaceId);
  const project = await service.createConversation(workspace.id);
  assert.equal(project.workspaceId, workspace.id);
  const ordinary = await service.createConversation();
  assert.equal(ordinary.workspaceId, main.workspaceId);
  const recovered = new Store(path); await recovered.load();
  const restored = new Service(recovered);
  try {
    await restored.initialize();
    assert.equal(recovered.state.conversations.length, 4);
    assert.equal(recovered.state.conversations[0].messages.at(-1).text, main.messages.at(-1).text);
    assert.equal(recovered.state.workspaces.filter(item => item.kind === 'chat').length, 1);
  } finally { await restored.close(); }
}));

test('Finder-style PATH supports both npm Codex version probe and read-only dialogue', async () => withService(async ({ service, path }) => {
  const bin = join(path, 'bin');
  await mkdir(bin);
  await symlink(process.execPath, join(bin, 'node'));
  const codex = join(bin, 'codex');
  await symlink(fixture, codex);
  const inheritedPath = process.env.PATH;
  try {
    process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
    await service.connect(codex);
    assert.equal(service.runtime.status, 'ready');
    assert.equal(service.runtime.version, 'codex-cli 0.142.0');
    const main = await service.createConversation();
    await finish(service, main);
    await service.connect(codex);
    await finish(service, main, 'after reconnect');
    assert.equal(service.runtime.status, 'ready');
    assert.equal(main.messages.filter(item => item.role === 'assistant').length, 2);
  } finally {
    if (inheritedPath === undefined) delete process.env.PATH; else process.env.PATH = inheritedPath;
  }
}));

test('old process exit cannot reject a new connection during initialize', async () => {
  const path = await mkdtemp(join(tmpdir(), 'aside-rpc-test-'));
  const saved = { FAKE_RPC_LOG: process.env.FAKE_RPC_LOG, FAKE_SHUTDOWN_DELAY: process.env.FAKE_SHUTDOWN_DELAY, FAKE_INITIALIZE_DELAY: process.env.FAKE_INITIALIZE_DELAY };
  const rpc = new CodexRPC();
  const disconnected = [];
  rpc.on('disconnected', error => disconnected.push(error.message));
  try {
    process.env.FAKE_RPC_LOG = join(path, 'rpc.jsonl');
    process.env.FAKE_SHUTDOWN_DELAY = '80';
    delete process.env.FAKE_INITIALIZE_DELAY;
    await rpc.start(fixture);
    rpc.stop();
    disconnected.length = 0;
    delete process.env.FAKE_SHUTDOWN_DELAY;
    process.env.FAKE_INITIALIZE_DELAY = '200';
    await rpc.start(fixture);
    assert.match(await readFile(join(path, 'rpc.jsonl'), 'utf8'), /"shutdown":/);
    assert.equal(rpc.ready, true);
    assert.deepEqual(disconnected, []);
    assert.equal((await rpc.request('model/list')).data[0].model, 'test-model');
  } finally {
    rpc.stop();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(path, { recursive: true, force: true });
  }
});

test('preparation rejects steering and save errors cannot end an accepted turn', { timeout: 10000 }, async () => withService(async ({ service, store, workspace }) => {
  const main = await service.createConversation(workspace.id);
  const other = await service.createConversation(workspace.id);
  await finish(service, main, 'warm thread');
  const notices = [];
  service.on('event', event => { if (event.type === 'notice') notices.push(event.text); });
  const save = store.save.bind(store);
  let failNext = true;
  store.save = () => {
    if (failNext) { failNext = false; return Promise.reject(new Error('ENOSPC: no space left on device')); }
    return save();
  };
  try {
    const sending = service.send({ id: main.id, text: 'WAIT' });
    await assert.rejects(service.send({ id: main.id, text: 'duplicate' }), /正在准备或结束/);
    await sending;
    assert.ok(main.activeTurn && main.activeTurn !== 'preparing');
    assert.equal(main.error, undefined);
    assert.equal(main.messages.at(-1).status, 'completed');
    assert.ok(notices.some(text => text.includes('保存失败') && text.includes('ENOSPC')));
    const turnId = main.activeTurn;
    await finish(service, other, 'other write');
    await service.terminal({ workspaceId: workspace.id, command: 'parallel command' });
    assert.equal(main.activeTurn, turnId);
    await service.interrupt(main.id);
    while (main.activeTurn) await once(service, 'event');
    await finish(service, other, 'write after interruption');
  } finally { store.save = save; }
}));

test('interruption and recovery finish running tools without changing completed history', { timeout: 10000 }, async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await finish(service, main, 'completed history');
  const completed = { ...main.tools[0] };
  await service.send({ id: main.id, text: 'WAIT_TOOL' });
  while (!main.tools.some(tool => tool.status === 'running' && tool.output)) await once(service, 'event');
  const running = main.tools.at(-1);
  await store.save();
  const recovered = new Store(path); await recovered.load();
  const restored = recovered.state.conversations.find(item => item.id === main.id);
  assert.equal(restored.activeTurn, undefined);
  assert.equal(restored.tools.at(-1).status, 'interrupted');
  assert.equal(restored.tools.at(-1).output, 'partial output\n');
  assert.deepEqual(restored.tools[0], completed);
  await service.interrupt(main.id);
  while (main.activeTurn) await once(service, 'event');
  assert.equal(running.status, 'interrupted');
  assert.equal(running.output, 'partial output\n');
  assert.deepEqual(main.tools[0], completed);
}));

test('RPC disconnection finishes running tools and allows a write after reconnect', { timeout: 10000 }, async () => withService(async ({ service, workspace }) => {
  const main = await service.createConversation(workspace.id);
  await service.send({ id: main.id, text: 'WAIT_TOOL' });
  while (!main.tools.some(tool => tool.status === 'running' && tool.output)) await once(service, 'event');
  service.rpc.stop();
  assert.equal(main.activeTurn, undefined);
  assert.equal(main.tools.at(-1).status, 'failed');
  assert.equal(main.tools.at(-1).output, 'partial output\n');
  assert.equal(service.pending.size, 0);
  await service.connect(fixture);
  await finish(service, main, 'after reconnect');
}));

test('terminal preparation can be cancelled without submitting or disturbing a newer terminal', { timeout: 10000 }, async () => withService(async ({ service, path, workspace }) => {
  const savedDelay = process.env.FAKE_INITIALIZE_DELAY;
  const events = [];
  service.on('event', event => { if (event.type === 'terminal') events.push(event); });
  try {
    process.env.FAKE_INITIALIZE_DELAY = '80';
    const preparing = service.terminal({ workspaceId: workspace.id, command: 'CANCELLED_BEFORE_EXEC' });
    await service.stopTerminal();
    assert.equal(events.at(-1).running, false);
    assert.match(events.at(-1).text, /命令未执行/);
    const current = service.terminal({ workspaceId: workspace.id, command: 'WAIT_TERMINAL' });
    while (!events.some(event => event.text === 'terminal output\n')) await once(service, 'event');
    assert.equal(service.snapshot().terminal.running, true);
    assert.equal(service.snapshot().terminal.workspaceId, workspace.id);
    assert.match(service.snapshot().terminal.output, /terminal output/);
    await preparing;
    assert.equal(events.at(-1).running, true);
    await assert.rejects(service.terminal({ workspaceId: workspace.id, command: 'duplicate' }), /仍在运行/);
    const other = await service.createConversation(workspace.id);
    await finish(service, other, 'parallel with terminal');
    assert.equal(service.snapshot().terminal.running, true);
    await service.stopTerminal();
    await current;
    assert.equal(events.at(-1).running, false);
    assert.equal(service.snapshot().terminal.running, false);
    const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(log.filter(item => item.method === 'command/exec').length, 1);
    assert.equal(log.find(item => item.method === 'command/exec').params.command.at(-1), 'WAIT_TERMINAL');
    await finish(service, other, 'write after terminal stops');
  } finally {
    if (savedDelay === undefined) delete process.env.FAKE_INITIALIZE_DELAY; else process.env.FAKE_INITIALIZE_DELAY = savedDelay;
  }
}));

test('cancelled write preparation releases its lock and ignores a late connection failure', { timeout: 10000 }, async () => withService(async ({ service, workspace }) => {
  const connection = service.connection.bind(service);
  let rejectPreparation;
  const delayed = new Promise((resolve, reject) => { rejectPreparation = reject; });
  service.connection = () => delayed;
  const events = [];
  service.on('event', event => { if (event.type === 'terminal') events.push(event); });
  const preparing = service.terminal({ workspaceId: workspace.id, command: 'CANCELLED_WRITE' });
  await service.stopTerminal();
  service.connection = connection;
  const main = await service.createConversation(workspace.id);
  await service.send({ id: main.id, text: 'WAIT' });
  const eventCount = events.length;
  rejectPreparation(new Error('late initialization failure'));
  await preparing;
  assert.equal(events.length, eventCount);
  const other = await service.createConversation(workspace.id);
  const mainTurn = main.activeTurn;
  await finish(service, other, 'parallel after cancellation');
  assert.equal(main.activeTurn, mainTurn);
  await service.interrupt(main.id);
  while (main.activeTurn) await once(service, 'event');
  await finish(service, other, 'after stop');
}));

for (const status of ['completed', 'failed', 'interrupted']) {
  test(`early ${status} and late start response/events cannot reclaim the next turn`, { timeout: 10000 }, async () => withService(async ({ service, store, path, workspace }) => {
    const main = await service.createConversation(workspace.id);
    const old = service.send({ id: main.id, text: `EARLY_${status}` });
    await waitFor(() => main.messages.length > 1 && !main.activeTurn);
    const oldAnswer = { ...main.messages.find(item => item.role === 'assistant') };
    const oldTool = { ...main.tools[0] };
    assert.equal(oldAnswer.status, status);
    assert.equal(oldTool.status, status);
    assert.equal(main.error, status === 'failed' ? 'injected early failure' : undefined);
    await service.send({ id: main.id, text: 'WAIT_NEXT' });
    const nextTurn = main.activeTurn;
    assert.ok(nextTurn && nextTurn !== oldAnswer.turnId);
    await old;
    const lateRequestId = `late-approval-after-old-response-${oldAnswer.turnId}`;
    await waitFor(async () => {
      const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      return log.some(item => item.id === lateRequestId && item.error);
    });
    assert.equal(main.activeTurn, nextTurn);
    assert.equal(main.error, undefined);
    assert.equal(service.pending.size, 0);
    assert.deepEqual(main.messages.find(item => item.id === oldAnswer.id), oldAnswer);
    assert.deepEqual(main.tools[0], oldTool);
    const other = await service.createConversation(workspace.id);
    await finish(service, other, 'parallel with next turn');
    assert.equal(main.activeTurn, nextTurn);
    const saved = await savedState(store, path);
    assert.equal(saved.conversations.find(item => item.id === main.id).activeTurn, nextTurn);
    const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    for (const requestId of [`late-approval-before-next-start-${oldAnswer.turnId}`, lateRequestId]) {
      assert.ok(log.some(item => item.id === requestId && item.error?.message === '这个任务已经结束'));
    }
    await service.interrupt(main.id);
    await waitFor(() => !main.activeTurn);
    await finish(service, other, 'write after next stops');
  }));
}

test('late start rejection does not fail a newer turn or prevent a parallel conversation', { timeout: 10000 }, async () => withService(async ({ service, store, path, workspace }) => {
  const main = await service.createConversation(workspace.id);
  const other = await service.createConversation(workspace.id);
  const old = service.send({ id: main.id, text: 'LATE_REJECT' }).catch(error => error.message);
  await waitFor(() => main.messages.length > 1 && !main.activeTurn);
  await service.send({ id: main.id, text: 'WAIT_NEXT' });
  const nextTurn = main.activeTurn;
  assert.equal(await old, 'injected late start rejection');
  await waitFor(async () => {
    const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    return log.some(item => item.id?.startsWith?.('late-approval-after-old-response-') && item.error);
  });
  assert.equal(main.activeTurn, nextTurn);
  assert.equal(main.error, undefined);
  await finish(service, other, 'parallel with next turn');
  assert.equal(main.activeTurn, nextTurn);
  assert.equal((await savedState(store, path)).conversations.find(item => item.id === main.id).activeTurn, nextTurn);
}));

for (const saveFails of [false, true]) {
  test(`preparation disconnect and late thread save ${saveFails ? 'failure' : 'success'} cannot submit or disturb a newer turn`, { timeout: 10000 }, async () => withService(async ({ service, store, path, workspace }) => {
    const main = await service.createConversation(workspace.id);
    const other = await service.createConversation(workspace.id);
    const save = store.save.bind(store);
    let entered, resolveSave, rejectSave, held = false;
    const preparation = new Promise(resolve => { entered = resolve; });
    const delayedSave = new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; });
    store.save = () => {
      if (!held && main.threadId && main.activeTurn === 'preparing') {
        held = true; entered();
        return delayedSave.then(save);
      }
      return save();
    };
    try {
      const old = service.send({ id: main.id, text: 'OLD_PREPARING' }).catch(error => error.message);
      await preparation;
      service.rpc.stop();
      assert.equal(main.activeTurn, undefined);
      const disconnectError = main.error;
      await service.connect(fixture);
      await service.send({ id: other.id, text: 'WAIT' });
      const nextTurn = other.activeTurn;
      if (saveFails) rejectSave(new Error('injected late ENOSPC'));
      else resolveSave();
      assert.match(await old, saveFails ? /ENOSPC/ : /连接已关闭/);
      assert.equal(main.error, disconnectError);
      assert.equal(other.activeTurn, nextTurn);
      const third = await service.createConversation(workspace.id);
      await finish(service, third, 'parallel with new connection');
      assert.equal(other.activeTurn, nextTurn);
      const log = (await readFile(join(path, 'rpc.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.ok(!log.some(item => item.method === 'turn/start' && item.params.input[0].text === 'OLD_PREPARING'));
      const saved = await savedState(store, path);
      assert.equal(saved.conversations.find(item => item.id === main.id).activeTurn, undefined);
      assert.equal(saved.conversations.find(item => item.id === other.id).activeTurn, nextTurn);
    } finally { store.save = save; }
  }));
}

test('comment preparation failure releases the task and allows retry and recovery', { timeout: 10000 }, async () => withService(async ({ service, store, path, workspace }) => {
  const parent = await service.createConversation(workspace.id);
  await finish(service, parent);
  const main = await paragraphComment(service, parent, parent.messages.at(-1), 0);
  const other = await service.createConversation(workspace.id);
  const request = service.rpc.request.bind(service.rpc);
  let fail = true;
  service.rpc.request = (method, params, timeout) => {
    if (method === 'thread/start' && fail) { fail = false; return Promise.reject(new Error('injected preparation failure')); }
    return request(method, params, timeout);
  };
  try {
    await assert.rejects(service.send({ id: main.id, text: 'PREPARE_READ' }), /injected preparation failure/);
    assert.equal(main.activeTurn, undefined);
    assert.equal(main.messages.length, 0);
    assert.equal(service.runtime.status, 'ready');
    await service.send({ id: main.id, text: 'WAIT_READ_RETRY' });
    await service.send({ id: other.id, text: 'WAIT_WRITE' });
    const saved = await savedState(store, path);
    assert.ok(saved.conversations.find(item => item.id === main.id).activeTurn);
    const restored = new Store(path); await restored.load();
    assert.equal(restored.state.conversations.find(item => item.id === main.id).activeTurn, undefined);
    assert.equal(restored.state.conversations.find(item => item.id === other.id).activeTurn, undefined);
    await service.interrupt(main.id);
    await service.interrupt(other.id);
    await waitFor(() => !main.activeTurn && !other.activeTurn);
  } finally {
    service.rpc.request = request;
  }
}));
