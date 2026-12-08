import { createRequire } from 'node:module';
import { mkdir, copyFile, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
// The test workspace is writable; the IDE sandbox does not permit updating ~/.codex.
const codexTestHome = resolve('.aside-codex-test');
await mkdir(codexTestHome, { recursive: true, mode: 0o700 });
for (const name of ['config.toml', 'auth.json']) {
  try {
    await copyFile(join(homedir(), '.codex', name), join(codexTestHome, name));
    await chmod(join(codexTestHome, name), 0o600);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
process.env.CODEX_HOME = codexTestHome;
const require = createRequire(import.meta.url);
const { CodexRPC } = require('../dist-desktop/desktop/rpc.cjs');
const rpc = new CodexRPC();
rpc.on('request', message => rpc.reject(message.id, 'Probe does not support server requests'));
rpc.on('disconnected', () => {});
try {
  const hello = await rpc.start('/opt/homebrew/bin/codex');
  const account = await rpc.request('account/read', { refreshToken: false });
  const config = await rpc.request('config/read', { includeLayers: false });
  const models = await rpc.request('model/list', { limit: 100 });
  console.log(JSON.stringify({
    connected: Boolean(hello), accountType: account.account?.type, requiresAuth: account.requiresOpenaiAuth,
    model: config.config.model, provider: config.config.model_provider,
    integrations: { mcp: Object.keys(config.config.mcp_servers ?? {}), plugins: Object.keys(config.config.plugins ?? {}) },
    models: models.data?.map(model => ({ model: model.model, efforts: model.supportedReasoningEfforts }))
  }, null, 2));
  const thread = await rpc.request('thread/start', { cwd: process.cwd(), sandbox: 'read-only', approvalPolicy: 'never' });
  console.log('THREAD_CREATED', thread.thread.id);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { rpc.stop(); }
