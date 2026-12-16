import { mkdir, readFile, rename, writeFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { State } from '../shared/models.js';

export const emptyState = (): State => ({
  version: 2, workspaces: [], conversations: [],
  preferences: { model: '', effort: 'medium', codexPath: '' }
});

/** One serialized writer, atomic replacement, and a recoverable previous copy. */
export class Store {
  state = emptyState();
  private tail: Promise<void> = Promise.resolve();
  constructor(public readonly directory: string) {}
  async load() {
    await mkdir(this.directory, { recursive: true });
    let corrupted = false;
    for (const name of ['state.json', 'state.backup.json']) {
      try {
        const parsed = JSON.parse(await readFile(join(this.directory, name), 'utf8'));
        if (parsed.version !== 2 || !Array.isArray(parsed.workspaces) || !Array.isArray(parsed.conversations)) throw new Error('Invalid Aside state');
        this.state = parsed;
        for (const conversation of this.state.conversations) {
          // Older clients persisted a UI mode; capability now follows the task context.
          delete (conversation as typeof conversation & { mode?: unknown }).mode;
          delete (conversation as typeof conversation & { fileRefreshPending?: unknown }).fileRefreshPending;
          if (conversation.activeTurn) conversation.error = '上次任务随 App 关闭而中断，可继续提问';
          delete conversation.activeTurn;
          for (const message of conversation.messages) if (message.status === 'streaming') message.status = 'interrupted';
          for (const message of conversation.messages) if (message.systemProposal?.status === 'applying') {
            message.systemProposal.status = 'uncertain';
            message.systemProposal.error = '上次回写随 App 关闭中断，请检查原应用后重新选择，避免重复修改';
          }
          for (const tool of conversation.tools) if (tool.status === 'running' || tool.status === 'inProgress') tool.status = 'interrupted';
        }
        return this.state;
      } catch (error: any) {
        if (error.code !== 'ENOENT') corrupted = true;
        if (error.code !== 'ENOENT' && name === 'state.backup.json') throw new Error('Aside 的数据文件损坏，请保留数据目录后恢复备份');
      }
    }
    if (corrupted) throw new Error('Aside 的数据文件损坏，未找到可恢复备份');
    return this.state;
  }
  save() {
    const content = JSON.stringify(this.state);
    const write = async () => {
      const file = join(this.directory, 'state.json');
      try { await copyFile(file, join(this.directory, 'state.backup.json')); }
      catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      await writeFile(`${file}.tmp`, content, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    };
    const operation = this.tail.then(write);
    this.tail = operation.catch(() => {});
    return operation;
  }
  flush() { return this.tail; }
}
