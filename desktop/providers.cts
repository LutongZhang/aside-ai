import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { providerLabels, providerPreset, providerModel, type ModelProvider, type ProviderModel } from '../shared/providers.js';

export type SecretEncryption = { encrypt(value: string): Buffer | Promise<Buffer>; decrypt(value: Buffer): string | Promise<string> };

/** Credentials never enter preferences, snapshots or command-line arguments. */
export class Credentials {
  constructor(private directory: string, private encryption: SecretEncryption) {}
  private path(provider: ModelProvider) {
    const id = createHash('sha256').update(`${provider.kind}:${provider.baseUrl}`).digest('hex');
    return join(this.directory, 'credentials', `${id}.bin`);
  }
  async read(provider: ModelProvider) {
    try { return await this.encryption.decrypt(await readFile(this.path(provider))); }
    catch (error: any) { if (error.code === 'ENOENT') return ''; throw new Error('无法解密模型密钥，请在设置中重新填写'); }
  }
  async save(provider: ModelProvider, key: string) {
    const encrypted = await this.encryption.encrypt(key);
    const path = this.path(provider);
    await mkdir(join(this.directory, 'credentials'), { recursive: true, mode: 0o700 });
    await writeFile(`${path}.tmp`, encrypted, { mode: 0o600 });
    await rename(`${path}.tmp`, path);
  }
}

export function normalizeProvider(input: ModelProvider): ModelProvider {
  if (!input || !Object.hasOwn(providerLabels, input.kind)) throw new Error('请选择模型服务');
  if (input.kind === 'codex') return { kind: 'codex', baseUrl: '', model: '', images: false };
  const preset = providerPreset(input.kind);
  const address = preset && !preset.editableAddress ? preset.baseUrl : input.baseUrl?.trim();
  let url: URL;
  try { url = new URL(address); } catch { throw new Error('请填写完整的模型服务地址'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('服务地址应为 HTTP(S) 地址，密钥请单独填写');
  }
  const model = input.model?.trim();
  if (!model || /[\r\n]/.test(model)) throw new Error('请填写模型名称');
  const selected = preset?.models.find(item => item.id === model);
  if (preset && !selected) throw new Error(`请选择支持的 ${providerLabels[input.kind]} 模型`);
  return { kind: input.kind, baseUrl: url.href.replace(/\/+$/, ''), model,
    images: selected?.images ?? Boolean(input.images) };
}

export const providerId = (provider?: ModelProvider) => provider && provider.kind !== 'codex' ? `aside_${provider.kind}` : undefined;

function catalogModel(model: ProviderModel, kind: ModelProvider['kind'], priority: number) {
  const deepseek = kind === 'deepseek';
  return {
    slug: model.id, display_name: model.id, description: `${providerLabels[kind]} · Responses API`,
    base_instructions: 'You are a coding agent. Help the user complete tasks in their workspace. Read relevant files, use available tools, verify results, and report them accurately.',
    default_reasoning_level: model.defaultEffort,
    supported_reasoning_levels: model.efforts.map(effort => ({ effort, description: `${effort} reasoning` })),
    shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority,
    input_modalities: model.images ? ['text', 'image'] : ['text'],
    context_window: model.contextWindow, effective_context_window_percent: 95,
    truncation_policy: { mode: 'tokens', limit: 10000 },
    supports_reasoning_summaries: deepseek, default_reasoning_summary: 'none',
    support_verbosity: deepseek, default_verbosity: 'low',
    supports_parallel_tool_calls: kind !== 'qwen', apply_patch_tool_type: 'freeform',
    prefer_websockets: false, supports_image_detail_original: (deepseek || kind === 'qwen') && model.images,
    supports_search_tool: (deepseek && model.images) || kind === 'glm' || kind === 'kimi', web_search_tool_type: 'text',
    experimental_supported_tools: [], default_service_tier: null,
    tool_mode: null, multi_agent_version: 'v2', use_responses_lite: false,
    include_skills_usage_instructions: false, auto_review_model_override: null,
    max_context_window: model.contextWindow, auto_compact_token_limit: null,
    comp_hash: '3000', reasoning_summary_format: 'experimental',
    minimal_client_version: '0.164.0', availability_nux: null, upgrade: null, model_messages: null
  };
}

export async function providerLaunch(directory: string, provider: ModelProvider | undefined, credentials?: Credentials) {
  const id = providerId(provider);
  if (!id || !provider) return { args: [] as string[], env: {} as NodeJS.ProcessEnv };
  const key = await credentials?.read(provider);
  if (!key) throw new Error('请在设置中填写此模型服务的 API Key');
  const path = join(directory, `models-${provider.kind}.json`);
  const definitions = providerPreset(provider.kind)?.models ?? [{
    id: provider.model, images: provider.images, contextWindow: 128000, efforts: [], defaultEffort: 'none'
  }];
  const models = definitions.map((model, index) => catalogModel(model, provider.kind, index + 1));
  await mkdir(directory, { recursive: true });
  await writeFile(path, JSON.stringify({ models }), { mode: 0o600 });
  const value = (text: string) => JSON.stringify(text);
  const overrides = [
    `model_provider=${value(id)}`, `model=${value(provider.model)}`, `model_catalog_json=${value(path)}`,
    `model_providers.${id}={name=${value(providerLabels[provider.kind])},base_url=${value(provider.baseUrl)},wire_api="responses",env_key="ASIDE_MODEL_API_KEY",requires_openai_auth=false}`,
    `model_reasoning_effort=${value(providerModel(provider)?.defaultEffort ?? 'none')}`
  ];
  return { args: overrides.flatMap(value => ['-c', value]), env: { ASIDE_MODEL_API_KEY: key } as NodeJS.ProcessEnv };
}
