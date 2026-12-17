import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { SnapshotDelivery } = require('../dist-desktop/desktop/snapshots.cjs');
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');

function delivery() {
  let revision = 0, reads = 0;
  const sent = [];
  const queue = new SnapshotDelivery(() => { reads++; return { revision }; }, value => sent.push(value));
  return { queue, sent, reads: () => reads, update: () => { revision++; queue.request(); } };
}

test('snapshot delivery builds only the latest state after the renderer acknowledges', () => {
  const { queue, sent, reads, update } = delivery();
  queue.setVisible(true);
  assert.equal(reads(), 0);
  queue.setReady();
  for (let index = 0; index < 1000; index++) update();
  assert.equal(reads(), 1);
  assert.deepEqual(sent, [{ revision: 0, deliveryId: 1 }]);
  queue.acknowledge(999);
  assert.equal(sent.length, 1);
  queue.acknowledge(1);
  assert.deepEqual(sent[1], { revision: 1000, deliveryId: 2 });
  queue.acknowledge(1);
  assert.equal(sent.length, 2);
  queue.acknowledge(2);
  assert.equal(reads(), 2);
});

test('hidden windows suspend snapshots and refresh on show even without a state change', () => {
  const { queue, sent, reads, update } = delivery();
  queue.setReady();
  for (let index = 0; index < 1000; index++) update();
  assert.equal(reads(), 0);
  queue.setVisible(true);
  assert.deepEqual(sent[0], { revision: 1000, deliveryId: 1 });
  queue.setVisible(false);
  update();
  queue.acknowledge(1);
  assert.equal(reads(), 1);
  queue.setVisible(true);
  assert.deepEqual(sent[1], { revision: 1001, deliveryId: 2 });
  queue.acknowledge(2);
  queue.setVisible(false);
  queue.setVisible(true);
  assert.deepEqual(sent[2], { revision: 1001, deliveryId: 3 });
});

test('hide and show retain an unacknowledged snapshot until the renderer resumes', () => {
  const { queue, sent, update } = delivery();
  queue.setReady(); queue.setVisible(true);
  queue.setVisible(false); update(); queue.setVisible(true);
  assert.equal(sent.length, 1);
  queue.acknowledge(1);
  assert.deepEqual(sent[1], { revision: 1, deliveryId: 2 });
});

test('physical visibility gates requests and acknowledgements before native events arrive', () => {
  let visible = true, revision = 0;
  const sent = [];
  const queue = new SnapshotDelivery(() => ({ revision }), snapshot => sent.push(snapshot), () => visible);
  queue.setVisible(true); queue.setReady();
  assert.equal(sent.length, 1);
  visible = false;
  revision = 1; queue.request(); queue.acknowledge(1);
  for (let index = 0; index < 10000; index++) { revision++; queue.request(); }
  assert.equal(sent.length, 1);
  visible = true;
  // A show event still refreshes after the corresponding hide event was missed.
  queue.setVisible(true);
  assert.deepEqual(sent[1], { revision: 10001, deliveryId: 2 });
  queue.acknowledge(2);
  visible = false; queue.setVisible(false); revision++; queue.request();
  visible = true;
  // A fresh request also works if the show event has not arrived yet.
  queue.request();
  assert.deepEqual(sent[2], { revision: 10002, deliveryId: 3 });
});

test('a reload discards the old delivery and ignores acknowledgements from the old page', () => {
  const { queue, sent, update } = delivery();
  queue.setReady(); queue.setVisible(true);
  queue.reset(); update();
  queue.acknowledge(1);
  assert.equal(sent.length, 1);
  queue.setReady(); update();
  queue.acknowledge(1);
  assert.equal(sent.length, 2);
  queue.acknowledge(2);
  assert.deepEqual(sent[2], { revision: 2, deliveryId: 3 });
});

test('renderer snapshots omit full tool outputs while lazy reads preserve original records', () => {
  const store = new Store('');
  const output = '大输出'.repeat(333334);
  store.state.conversations = [{ id: 'conversation', messages: [], tools: [
    { id: 'first', output, outputRevision: 7 },
    { id: 'second', output: '另一个结果' }
  ] }];
  const service = new Service(store);
  const snapshot = service.rendererSnapshot();
  assert.equal(snapshot.state.conversations[0].tools[0].output, '');
  assert.equal(snapshot.state.conversations[0].tools[0].outputLength, output.length);
  assert.equal(snapshot.state.conversations[0].tools[0].outputRevision, 7);
  assert.equal(store.state.conversations[0].tools[0].output, output);
  assert.equal(store.state.conversations[0].tools[0].outputLength, undefined);
  assert.equal(service.snapshot().state, store.state);
  assert.ok(JSON.stringify(snapshot).length < 1000);
  assert.deepEqual(service.toolOutputs(['first']), { first: output });
  assert.deepEqual(service.toolOutputs(['second']), { second: '另一个结果' });
  assert.deepEqual(service.toolOutputs([]), {});
  assert.throws(() => service.toolOutputs(['missing']), /不存在/);
  assert.throws(() => service.toolOutputs('first'), /请求无效/);
});

test('output revisions change for new content, including replacements of equal length', () => {
  const store = new Store('');
  store.save = async () => {};
  const tool = { id: 'tool', turnId: 'turn', type: 'commandExecution', title: 'test', status: 'running', detail: '', output: '' };
  const conversation = { id: 'conversation', threadId: 'thread', activeTurn: 'turn', messages: [], tools: [tool] };
  store.state.conversations = [conversation];
  const service = new Service(store);
  const rpc = service.rpc;
  service.loaded.set(conversation.id, rpc);
  service.busy.set(conversation.id, { rpc, turnId: 'turn', userId: 'user' });
  const notify = (method, data) => service.notification(rpc, { method, params: { threadId: 'thread', turnId: 'turn', ...data } });
  notify('item/commandExecution/outputDelta', { itemId: 'tool', delta: 'abc' });
  assert.equal(tool.output, 'abc');
  assert.equal(tool.outputRevision, 1);
  notify('item/completed', { item: { id: 'tool', type: 'commandExecution', aggregatedOutput: 'xyz' } });
  assert.equal(tool.output, 'xyz');
  assert.equal(tool.outputRevision, 2);
  notify('item/completed', { item: { id: 'tool', type: 'commandExecution', aggregatedOutput: 'xyz' } });
  assert.equal(tool.outputRevision, 2);
  clearTimeout(service.timer);
});
