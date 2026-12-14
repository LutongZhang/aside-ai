export type ModelProvider = {
  kind: 'codex' | 'deepseek' | 'qwen' | 'glm' | 'kimi' | 'custom';
  baseUrl: string;
  model: string;
  images: boolean;
};
export type ProviderInput = { provider: ModelProvider; codexPath: string; apiKey?: string };
export type ProviderModel = {
  id: string; images: boolean; contextWindow: number; efforts: string[]; defaultEffort: string;
};
type ProviderPreset = {
  baseUrl: string; editableAddress?: boolean; supportsOutputSchema?: boolean; keyHint: string; models: ProviderModel[];
};
export const providerLabels: Record<ModelProvider['kind'], string> = {
  codex: '本机 Codex', deepseek: 'DeepSeek', qwen: '千问 Qwen', glm: '智谱 GLM', kimi: 'Kimi',
  custom: '自定义 Responses 服务'
};
// Official Responses model capabilities; shared by settings and the Codex catalog.
export const providerPresets: Record<Exclude<ModelProvider['kind'], 'codex' | 'custom'>, ProviderPreset> = {
  deepseek: {
    baseUrl: 'https://api.deepseek.com', keyHint: '填写 DeepSeek 开放平台 API Key。',
    models: [
      { id: 'deepseek-flash', images: true, contextWindow: 1048576, efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
      { id: 'deepseek-v4-pro', images: false, contextWindow: 1048576, efforts: ['low', 'high', 'max'], defaultEffort: 'high' }
    ]
  },
  qwen: {
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', editableAddress: true,
    keyHint: '填写阿里云百炼按量计费 API Key；可将地址替换为所在地域的百炼专属域名。Coding Plan 的 Chat Completions 地址不适用于此接入。',
    models: [
      { id: 'qwen4-max', images: true, contextWindow: 983616, efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
      { id: 'qwen3.8-max', images: true, contextWindow: 983616, efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'xhigh' },
      { id: 'qwen3.8-flash', images: true, contextWindow: 983616, efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'xhigh' },
      { id: 'qwen3.7-max', images: false, contextWindow: 1000000, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'qwen3.7-plus', images: true, contextWindow: 1000000, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'qwen3.6-flash', images: true, contextWindow: 1000000, efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' }
    ]
  },
  glm: {
    baseUrl: 'https://open.bigmodel.cn/api/v1', supportsOutputSchema: false,
    keyHint: '填写智谱开放平台 API Key，使用官方 Responses 接口。',
    models: [
      { id: 'glm-5.4', images: true, contextWindow: 1048576, efforts: ['high', 'max'], defaultEffort: 'max' },
      { id: 'glm-5.3', images: false, contextWindow: 1048576, efforts: ['high', 'max'], defaultEffort: 'max' },
      { id: 'glm-5.2', images: false, contextWindow: 1048576, efforts: ['high', 'max'], defaultEffort: 'max' }
    ]
  },
  kimi: {
    baseUrl: 'https://api.moonshot.cn/v1', keyHint: '填写 Kimi 开放平台（Moonshot）API Key，使用 K3 系列 Responses 接口。',
    models: [
      { id: 'kimi-k3.1-pro', images: true, contextWindow: 1048576, efforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      { id: 'kimi-k3.1-pro-highspeed', images: true, contextWindow: 1048576, efforts: ['low', 'high', 'max'], defaultEffort: 'max' },
      { id: 'kimi-k3', images: true, contextWindow: 1048576, efforts: ['low', 'high', 'max'], defaultEffort: 'max' }
    ]
  }
};
export function providerPreset(kind: ModelProvider['kind']) {
  return kind === 'codex' || kind === 'custom' ? undefined : providerPresets[kind];
}
export function providerModel(provider: ModelProvider) {
  return providerPreset(provider.kind)?.models.find(model => model.id === provider.model);
}
export function defaultProvider(kind: ModelProvider['kind'] = 'codex'): ModelProvider {
  const preset = providerPreset(kind), model = preset?.models[0];
  return { kind, baseUrl: preset?.baseUrl ?? '', model: model?.id ?? '', images: model?.images ?? false };
}
