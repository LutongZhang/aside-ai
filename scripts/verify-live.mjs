import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { Store } = require('../dist-desktop/desktop/store.cjs');
const { Service } = require('../dist-desktop/desktop/service.cjs');
process.env.CODEX_HOME = resolve('.aside-codex-test');
const store = new Store(resolve('.aside-live-test'));
await store.load();
const service = new Service(store);
service.on('event', event => { if (event.type === 'notice') console.log('NOTICE', event.text); });
function waitForTurn(id) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { service.off('event', onEvent); reject(new Error('Real model response exceeded 150 seconds')); }, 150000);
    function onEvent(event) {
      if (event.type !== 'snapshot') return;
      const conversation = event.snapshot.state.conversations.find(item => item.id === id);
      if (conversation && !conversation.activeTurn) {
        clearTimeout(timer); service.off('event', onEvent);
        if (conversation.error) reject(new Error(conversation.error)); else resolve(conversation);
      }
    }
    service.on('event', onEvent);
  });
}
async function ask(conversation, text) {
  await service.send({ id: conversation.id, text, mode: 'read' });
  if (conversation.activeTurn) await waitForTurn(conversation.id);
  console.log(conversation.kind.toUpperCase(), conversation.messages.filter(item => item.role === 'assistant').at(-1)?.text);
}
try {
  await service.connect('/opt/homebrew/bin/codex');
  await service.preferences({ effort: 'low' });
  const workspace = await service.addWorkspace(process.cwd());
  const main = await service.createConversation(workspace.id);
  await ask(main, '只用中文解释 MVCC 是什么，分两段，总共不超过 120 字。请记住我们现在的示例参数是 timeout=3000。不要调用任何工具。');
  const answer = main.messages.filter(item => item.role === 'assistant').at(-1);
  if (!answer) throw new Error('No assistant response');
  const comment = await service.createComment({ parentId: main.id, answerId: answer.id, quote: answer.text.slice(0, 30), anchors: [{ blockId: `${answer.id}:0`, start: 0, end: 30 }] });
  await ask(comment, '原文说的是什么？顺便告诉我主对话当前的 timeout 参数是多少。不要调用工具，回答 50 字以内。');
  await ask(main, '更新结论：示例参数现在是 timeout=10000。请简短确认，不要调用工具。');
  await ask(comment, '主对话最新的 timeout 参数是多少？解释它与我引用原文当时的区别。不要调用工具，回答 80 字以内。');
  console.log('LIVE_PASS', JSON.stringify({ mainId: main.id, commentId: comment.id, independentThreads: main.threadId !== comment.threadId, syncedTurns: comment.syncedTurnIds.length, quoteUnchanged: comment.quote === answer.text.slice(0, 30) }));
} catch (error) { console.error('LIVE_FAIL', error.message); process.exitCode = 1; }
finally { await service.close(); }
