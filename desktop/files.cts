import { basename, isAbsolute, join, relative } from 'node:path';
import { copyFile, realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Workspace } from '../shared/models.js';

async function localPath(workspaces: Workspace[], workspaceId: string, input: string) {
  const workspace = workspaces.find(item => item.id === workspaceId);
  if (!workspace) throw new Error('工作目录不存在');
  if (typeof input !== 'string' || !input || /[\u0000-\u001f\u007f]/.test(input)) throw new Error('文件路径无效');
  if (/^[a-z][a-z\d+.-]*:/i.test(input)) {
    const url = new URL(input);
    if (url.protocol !== 'file:') throw new Error('只能保存本地文件');
    input = fileURLToPath(url);
  }
  const root = await realpath(workspace.path);
  const actual = await realpath(isAbsolute(input) ? input : join(root, input));
  return { root, actual };
}

export async function workspacePath(workspaces: Workspace[], workspaceId: string, input: string) {
  const { root, actual } = await localPath(workspaces, workspaceId, input);
  const relation = relative(root, actual);
  if (relation.startsWith('../') || relation === '..' || isAbsolute(relation)) throw new Error('文件位于工作目录之外');
  return actual;
}

export async function saveWorkspaceFile(workspaces: Workspace[], workspaceId: string, input: string,
  chooseDestination: (name: string) => Promise<string | null>) {
  const { actual: source } = await localPath(workspaces, workspaceId, input);
  if (!(await stat(source)).isFile()) throw new Error('只能保存文件');
  const destination = await chooseDestination(basename(source));
  if (!destination) return null;
  // The source can change while the native save dialog is open.
  const { actual: current } = await localPath(workspaces, workspaceId, input);
  if (current !== source) throw new Error('源文件路径已改变，请重新保存');
  if (!(await stat(current)).isFile()) throw new Error('只能保存文件');
  await copyFile(current, destination);
  return destination;
}
