export type CustomProviderApi =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export interface ProviderPresetItem {
  id: string;
  label: string;
  subtitle: string;
  protocolBadge: string;
  defaultProviderId: string;
  defaultBaseUrl: string;
  defaultApi: CustomProviderApi;
  keyOptional?: boolean;
  isCustom?: boolean;
  placeholderModelId?: string;
  keyPlaceholder?: string;
}

export const CUSTOM_API_STYLE_OPTIONS: Array<{
  value: CustomProviderApi;
  label: string;
  hint: string;
}> = [
  {
    value: "openai-completions",
    label: "OpenAI Chat Completions (/chat/completions)",
    hint: "兼容 DeepSeek、OpenRouter、百炼、智谱、Kimi、硅基流动、vLLM、Ollama 等绝大多数端点",
  },
  {
    value: "openai-responses",
    label: "OpenAI Responses (/responses)",
    hint: "兼容 OpenAI Responses API 规范的新一代推理端点",
  },
  {
    value: "anthropic-messages",
    label: "Anthropic Messages (/v1/messages)",
    hint: "兼容 Claude 中转站、Kimi For Coding、MiniMax Anthropic 等端点",
  },
  {
    value: "google-generative-ai",
    label: "Google Generative AI (Gemini)",
    hint: "兼容 Gemini 官方与代理网关 (/v1beta/models)",
  },
];

export const PROVIDER_PRESETS: ProviderPresetItem[] = [
  {
    id: "custom",
    label: "自定义兼容端点",
    subtitle: "任意 OpenAI / Anthropic / Gemini 兼容网关或内网模型服务",
    protocolBadge: "多协议自选",
    defaultProviderId: "custom-gateway",
    defaultBaseUrl: "",
    defaultApi: "openai-completions",
    isCustom: true,
    placeholderModelId: "deepseek-chat / claude-sonnet-4-5 / gpt-4.1",
    keyPlaceholder: "sk-...（本地免密端点可留空）",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    subtitle: "官方 API · api.deepseek.com",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "deepseek",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultApi: "openai-completions",
    placeholderModelId: "deepseek-chat",
    keyPlaceholder: "sk-...",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    subtitle: "全球多模型聚合路由 · openrouter.ai",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "openrouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "anthropic/claude-sonnet-4",
    keyPlaceholder: "sk-or-v1-...",
  },
  {
    id: "alibaba-cn",
    label: "阿里云百炼 / Qwen",
    subtitle: "DashScope 兼容模式 · dashscope.aliyuncs.com",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "alibaba-cn",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "qwen-max-latest",
    keyPlaceholder: "sk-...",
  },
  {
    id: "zhipuai",
    label: "智谱 GLM 开放平台",
    subtitle: "BigModel 标准接口 · open.bigmodel.cn/api/paas/v4",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "zhipuai",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultApi: "openai-completions",
    placeholderModelId: "glm-4.5",
    keyPlaceholder: "输入智谱 API Key…",
  },
  {
    id: "zhipuai-coding-plan",
    label: "智谱 GLM Coding Plan",
    subtitle: "Coding 套餐专属端点 · open.bigmodel.cn/api/coding/paas/v4",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "zhipuai-coding-plan",
    defaultBaseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    defaultApi: "openai-completions",
    placeholderModelId: "glm-4.5",
    keyPlaceholder: "输入智谱 Coding Plan Key…",
  },
  {
    id: "moonshotai-cn",
    label: "Moonshot / Kimi",
    subtitle: "月之暗面开放平台 · api.moonshot.cn/v1",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "moonshotai-cn",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "kimi-k2-0711-preview",
    keyPlaceholder: "sk-...",
  },
  {
    id: "kimi-for-coding",
    label: "Kimi For Coding",
    subtitle: "Kimi 编程专属端点 · api.kimi.com/coding/v1",
    protocolBadge: "Anthropic 协议",
    defaultProviderId: "kimi-for-coding",
    defaultBaseUrl: "https://api.kimi.com/coding/v1",
    defaultApi: "anthropic-messages",
    placeholderModelId: "kimi-for-coding",
    keyPlaceholder: "sk-kimi-...",
  },
  {
    id: "volcengine",
    label: "火山方舟 Ark",
    subtitle: "字节跳动豆包/DeepSeek · ark.cn-beijing.volces.com",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "volcengine",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultApi: "openai-completions",
    placeholderModelId: "doubao-seed-1-6-250615 或 ep-xxx",
    keyPlaceholder: "输入火山方舟 API Key…",
  },
  {
    id: "siliconflow-cn",
    label: "硅基流动 SiliconFlow",
    subtitle: "高速开源模型推理 · api.siliconflow.cn/v1",
    protocolBadge: "OpenAI 兼容",
    defaultProviderId: "siliconflow-cn",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "Qwen/Qwen3-Coder-480B-A35B-Instruct",
    keyPlaceholder: "sk-...",
  },
  {
    id: "minimax-cn",
    label: "MiniMax Anthropic 兼容",
    subtitle: "MiniMax 官方 Claude 协议 · api.minimaxi.com/anthropic/v1",
    protocolBadge: "Anthropic 协议",
    defaultProviderId: "minimax-cn",
    defaultBaseUrl: "https://api.minimaxi.com/anthropic/v1",
    defaultApi: "anthropic-messages",
    placeholderModelId: "MiniMax-M1",
    keyPlaceholder: "输入 MiniMax API Key…",
  },
  {
    id: "ollama",
    label: "Ollama / vLLM 本地免密",
    subtitle: "本机或局域网开源模型 · 127.0.0.1:11434/v1",
    protocolBadge: "免 Key 本地",
    defaultProviderId: "ollama",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultApi: "openai-completions",
    keyOptional: true,
    placeholderModelId: "qwen2.5-coder:32b",
    keyPlaceholder: "免密本地端点可留空",
  },
];

export function findProviderPreset(presetId?: string): ProviderPresetItem | undefined {
  if (!presetId) return undefined;
  return PROVIDER_PRESETS.find((p) => p.id === presetId);
}

/**
 * Normalizes a user-supplied provider Base URL:
 * - Trims whitespace and trailing slashes
 * - Strips accidentally pasted operation suffixes (`/chat/completions`, `/responses`,
 *   `/v1/messages` -> keeps `/v1`, `/messages`, `:generateContent`) back to the Base URL.
 */
export function normalizeProviderBaseUrl(rawUrl: string, _api?: CustomProviderApi): string {
  let clean = rawUrl.trim().replace(/\/+$/, "");
  if (!clean) return "";

  if (/\/chat\/completions$/i.test(clean)) {
    clean = clean.replace(/\/chat\/completions$/i, "");
  } else if (/\/responses$/i.test(clean)) {
    clean = clean.replace(/\/responses$/i, "");
  } else if (/\/messages$/i.test(clean)) {
    // Preserves preceding `/v1` when input was `.../v1/messages`
    clean = clean.replace(/\/messages$/i, "");
  } else if (/\/models\/[^/]+:(?:stream)?generateContent$/i.test(clean)) {
    clean = clean.replace(/\/models\/[^/]+:(?:stream)?generateContent$/i, "");
  }

  return clean.replace(/\/+$/, "");
}

/**
 * Infers the most likely API wire protocol when a user pastes a recognizable Base URL.
 */
export function inferApiFromBaseUrl(rawUrl: string): CustomProviderApi | undefined {
  const lower = rawUrl.trim().toLowerCase();
  if (!lower) return undefined;

  if (
    lower.includes("generativelanguage.googleapis.com") ||
    lower.includes(":generatecontent") ||
    lower.includes(":streamgeneratecontent")
  ) {
    return "google-generative-ai";
  }

  if (
    lower.includes("api.anthropic.com") ||
    lower.includes("/anthropic") ||
    lower.includes("api.kimi.com/coding") ||
    /\/messages\/?$/.test(lower)
  ) {
    return "anthropic-messages";
  }

  if (/\/responses\/?$/.test(lower)) {
    return "openai-responses";
  }

  if (/\/chat\/completions\/?$/.test(lower)) {
    return "openai-completions";
  }

  return undefined;
}
