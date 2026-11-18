export type CustomProviderApi =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export interface ProviderPresetItem {
  id: string;
  label: string;
  monogram: string;
  cleanEndpoint: string;
  subtitle: string;
  protocolBadge: string;
  defaultProviderId: string;
  defaultBaseUrl: string;
  defaultApi: CustomProviderApi;
  catalogVendorId?: string;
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
    hint: "兼容 DeepSeek、OpenRouter、通义千问、智谱、月之暗面、硅基流动、vLLM、Ollama 等端点",
  },
  {
    value: "openai-responses",
    label: "OpenAI Responses (/responses)",
    hint: "兼容 OpenAI Responses API 规范端点",
  },
  {
    value: "anthropic-messages",
    label: "Anthropic Messages (/v1/messages)",
    hint: "兼容 Anthropic 官方、Kimi For Coding、MiniMax Anthropic 与 Claude 代理端点",
  },
  {
    value: "google-generative-ai",
    label: "Google Generative AI (Gemini)",
    hint: "兼容 Google Gemini 官方与代理端点 (/v1beta/models)",
  },
];

interface PresetSeed {
  id: string;
  label: string;
  monogram: string;
  cleanEndpoint: string;
  defaultProviderId?: string;
  defaultBaseUrl: string;
  defaultApi?: CustomProviderApi;
  catalogVendorId?: string;
  keyOptional?: boolean;
  isCustom?: boolean;
  placeholderModelId?: string;
  keyPlaceholder?: string;
}

function definePreset(seed: PresetSeed): ProviderPresetItem {
  const api = seed.defaultApi ?? "openai-completions";
  const protocolBadge = seed.isCustom
    ? "多协议"
    : seed.keyOptional
      ? "本地免密"
      : api === "anthropic-messages"
        ? "Anthropic"
        : api === "google-generative-ai"
          ? "Gemini"
          : api === "openai-responses"
            ? "Responses"
            : "OpenAI";

  return {
    id: seed.id,
    label: seed.label,
    monogram: seed.monogram,
    cleanEndpoint: seed.cleanEndpoint,
    subtitle: seed.cleanEndpoint,
    protocolBadge,
    defaultProviderId: seed.defaultProviderId ?? seed.id,
    defaultBaseUrl: seed.defaultBaseUrl,
    defaultApi: api,
    catalogVendorId: seed.catalogVendorId,
    keyOptional: seed.keyOptional,
    isCustom: seed.isCustom,
    placeholderModelId: seed.placeholderModelId,
    keyPlaceholder: seed.keyPlaceholder,
  };
}

export const PROVIDER_PRESETS: ProviderPresetItem[] = [
  // 首项固定：自定义兼容端点
  definePreset({
    id: "custom",
    label: "自定义端点",
    monogram: "+",
    cleanEndpoint: "任意 OpenAI / Anthropic / Gemini 兼容地址",
    defaultProviderId: "custom-endpoint",
    defaultBaseUrl: "",
    defaultApi: "openai-completions",
    isCustom: true,
    placeholderModelId: "my-model-v2",
    keyPlaceholder: "输入 API 密钥（本地免密服务可留空）",
  }),

  // 国际主流 API Key 服务
  definePreset({
    id: "openai",
    label: "OpenAI",
    monogram: "O",
    cleanEndpoint: "api.openai.com/v1",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultApi: "openai-responses",
    catalogVendorId: "openai",
    placeholderModelId: "gpt-4.1",
    keyPlaceholder: "sk-...",
  }),
  definePreset({
    id: "anthropic",
    label: "Anthropic",
    monogram: "A",
    cleanEndpoint: "api.anthropic.com",
    defaultBaseUrl: "https://api.anthropic.com",
    defaultApi: "anthropic-messages",
    catalogVendorId: "anthropic",
    placeholderModelId: "claude-sonnet-4-5",
    keyPlaceholder: "sk-ant-...",
  }),
  definePreset({
    id: "google",
    label: "Google Gemini",
    monogram: "G",
    cleanEndpoint: "generativelanguage.googleapis.com/v1beta",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultApi: "google-generative-ai",
    catalogVendorId: "google",
    placeholderModelId: "gemini-2.5-pro",
    keyPlaceholder: "AIza...",
  }),
  definePreset({
    id: "openrouter",
    label: "OpenRouter",
    monogram: "R",
    cleanEndpoint: "openrouter.ai/api/v1",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "openrouter",
    placeholderModelId: "anthropic/claude-sonnet-4",
    keyPlaceholder: "sk-or-v1-...",
  }),
  definePreset({
    id: "groq",
    label: "Groq",
    monogram: "Q",
    cleanEndpoint: "api.groq.com/openai/v1",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "groq",
    placeholderModelId: "llama-3.3-70b-versatile",
    keyPlaceholder: "gsk_...",
  }),
  definePreset({
    id: "xai",
    label: "xAI",
    monogram: "X",
    cleanEndpoint: "api.x.ai/v1",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "xai",
    placeholderModelId: "grok-3",
    keyPlaceholder: "xai-...",
  }),
  definePreset({
    id: "mistral",
    label: "Mistral",
    monogram: "M",
    cleanEndpoint: "api.mistral.ai/v1",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "mistral",
    placeholderModelId: "mistral-large-latest",
  }),
  definePreset({
    id: "together",
    label: "Together AI",
    monogram: "T",
    cleanEndpoint: "api.together.xyz/v1",
    defaultBaseUrl: "https://api.together.xyz/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "togetherai",
  }),
  definePreset({
    id: "fireworks",
    label: "Fireworks",
    monogram: "F",
    cleanEndpoint: "api.fireworks.ai/inference/v1",
    defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "fireworks",
  }),
  definePreset({
    id: "zai",
    label: "Z.AI",
    monogram: "Z",
    cleanEndpoint: "api.z.ai/api/paas/v4",
    defaultBaseUrl: "https://api.z.ai/api/paas/v4",
    defaultApi: "openai-completions",
    catalogVendorId: "zai",
  }),
  definePreset({
    id: "zai-coding-plan",
    label: "Z.AI Coding Plan",
    monogram: "Z",
    cleanEndpoint: "api.z.ai/api/coding/paas/v4",
    defaultBaseUrl: "https://api.z.ai/api/coding/paas/v4",
    defaultApi: "openai-completions",
  }),
  definePreset({
    id: "nvidia",
    label: "NVIDIA",
    monogram: "N",
    cleanEndpoint: "integrate.api.nvidia.com/v1",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "nvidia",
  }),
  definePreset({
    id: "huggingface",
    label: "Hugging Face",
    monogram: "H",
    cleanEndpoint: "router.huggingface.co/v1",
    defaultBaseUrl: "https://router.huggingface.co/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "huggingface",
    keyPlaceholder: "hf_...",
  }),
  definePreset({
    id: "cerebras",
    label: "Cerebras",
    monogram: "C",
    cleanEndpoint: "api.cerebras.ai/v1",
    defaultBaseUrl: "https://api.cerebras.ai/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "cerebras",
  }),
  definePreset({
    id: "baseten",
    label: "Baseten",
    monogram: "B",
    cleanEndpoint: "inference.baseten.co/v1",
    defaultBaseUrl: "https://inference.baseten.co/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "baseten",
  }),
  definePreset({
    id: "vercel-ai-gateway",
    label: "Vercel AI Gateway",
    monogram: "V",
    cleanEndpoint: "ai-gateway.vercel.sh/v1",
    defaultBaseUrl: "https://ai-gateway.vercel.sh/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "vercel-ai-gateway",
  }),

  // 国内主流与本地免密服务
  definePreset({
    id: "deepseek",
    label: "DeepSeek",
    monogram: "D",
    cleanEndpoint: "api.deepseek.com",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultApi: "openai-completions",
    catalogVendorId: "deepseek",
    placeholderModelId: "deepseek-chat",
    keyPlaceholder: "sk-...",
  }),
  definePreset({
    id: "alibaba-cn",
    label: "通义千问",
    monogram: "通",
    cleanEndpoint: "dashscope.aliyuncs.com/compatible-mode/v1",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "alibaba-cn",
    placeholderModelId: "qwen-max-latest",
    keyPlaceholder: "sk-...",
  }),
  definePreset({
    id: "moonshotai-cn",
    label: "月之暗面",
    monogram: "月",
    cleanEndpoint: "api.moonshot.cn/v1",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "moonshotai-cn",
    placeholderModelId: "kimi-k2-0711-preview",
    keyPlaceholder: "sk-...",
  }),
  definePreset({
    id: "kimi-for-coding",
    label: "Kimi For Coding",
    monogram: "K",
    cleanEndpoint: "api.kimi.com/coding/v1",
    defaultBaseUrl: "https://api.kimi.com/coding/v1",
    defaultApi: "anthropic-messages",
    catalogVendorId: "kimi-for-coding",
    placeholderModelId: "kimi-for-coding",
    keyPlaceholder: "sk-kimi-...",
  }),
  definePreset({
    id: "zhipuai",
    label: "智谱 AI",
    monogram: "智",
    cleanEndpoint: "open.bigmodel.cn/api/paas/v4",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultApi: "openai-completions",
    catalogVendorId: "zhipuai",
    placeholderModelId: "glm-4.5",
  }),
  definePreset({
    id: "zhipuai-coding-plan",
    label: "智谱 AI Coding Plan",
    monogram: "智",
    cleanEndpoint: "open.bigmodel.cn/api/coding/paas/v4",
    defaultBaseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    defaultApi: "openai-completions",
    placeholderModelId: "glm-4.5",
  }),
  definePreset({
    id: "siliconflow-cn",
    label: "硅基流动",
    monogram: "硅",
    cleanEndpoint: "api.siliconflow.cn/v1",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "siliconflow-cn",
    placeholderModelId: "Qwen/Qwen3-Coder-480B-A35B-Instruct",
    keyPlaceholder: "sk-...",
  }),
  definePreset({
    id: "volcengine",
    label: "火山方舟",
    monogram: "火",
    cleanEndpoint: "ark.cn-beijing.volces.com/api/v3",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultApi: "openai-completions",
    catalogVendorId: "volcengine",
    placeholderModelId: "ep-xxx",
  }),
  definePreset({
    id: "minimax-cn",
    label: "MiniMax",
    monogram: "M",
    cleanEndpoint: "api.minimaxi.com/anthropic/v1",
    defaultBaseUrl: "https://api.minimaxi.com/anthropic/v1",
    defaultApi: "anthropic-messages",
    catalogVendorId: "minimax-cn",
    placeholderModelId: "MiniMax-M1",
  }),
  definePreset({
    id: "minimax-openai",
    label: "MiniMax (OpenAI)",
    monogram: "M",
    cleanEndpoint: "api.minimaxi.com/v1",
    defaultBaseUrl: "https://api.minimaxi.com/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "MiniMax-M1",
  }),
  definePreset({
    id: "stepfun",
    label: "阶跃星辰",
    monogram: "阶",
    cleanEndpoint: "api.stepfun.com/v1",
    defaultBaseUrl: "https://api.stepfun.com/v1",
    defaultApi: "openai-completions",
    placeholderModelId: "step-2-16k",
  }),
  definePreset({
    id: "xiaomi",
    label: "小米 MiMo",
    monogram: "米",
    cleanEndpoint: "api.xiaomimimo.com/v1",
    defaultBaseUrl: "https://api.xiaomimimo.com/v1",
    defaultApi: "openai-completions",
    catalogVendorId: "xiaomi",
    placeholderModelId: "MiMo-7B-RL",
  }),
  definePreset({
    id: "ollama",
    label: "Ollama 本地",
    monogram: "L",
    cleanEndpoint: "127.0.0.1:11434/v1",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultApi: "openai-completions",
    keyOptional: true,
    placeholderModelId: "qwen2.5-coder:32b",
    keyPlaceholder: "本地免密服务（可留空）",
  }),
];

const NON_CHAT_MODEL_PATTERN =
  /(embed|rerank|moderation|whisper|tts|audio|speech|dall-e|imagen|flux|stable-diffusion|deep-research|computer-use|realtime|transcribe)/i;

const RECOMMENDED_CHAT_MODEL_KEYWORDS = [
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "claude-sonnet-4",
  "gpt-5",
  "gpt-4.1",
  "deepseek-chat",
  "deepseek-reasoner",
  "qwen-max",
  "qwen3-coder",
  "glm-4.5",
  "kimi-k2",
  "kimi-for-coding",
  "minimax-m1",
  "grok-3",
  "mistral-large",
];

/**
 * Picks up to 3 recommended general chat/coding models from a discovered model list,
 * filtering out embedding, rerank, audio, image-gen, moderation, and realtime endpoints.
 */
export function pickRecommendedModels<
  T extends { id: string; name: string; contextWindow?: number; maxTokens?: number }
>(models: T[]): T[] {
  if (models.length === 0) return [];

  const chatCandidates = models.filter(
    (m) => !NON_CHAT_MODEL_PATTERN.test(m.id) && !NON_CHAT_MODEL_PATTERN.test(m.name)
  );
  const pool = chatCandidates.length > 0 ? chatCandidates : models;

  const picked: T[] = [];
  const pickedIds = new Set<string>();

  for (const kw of RECOMMENDED_CHAT_MODEL_KEYWORDS) {
    if (picked.length >= 3) break;
    const match = pool.find(
      (m) => !pickedIds.has(m.id) && m.id.toLowerCase().includes(kw)
    );
    if (match) {
      picked.push(match);
      pickedIds.add(match.id);
    }
  }

  if (picked.length > 0) {
    return picked;
  }

  return pool.slice(0, 2);
}

export function findProviderPreset(presetIdOrVendor?: string): ProviderPresetItem | undefined {
  if (!presetIdOrVendor) return undefined;
  return PROVIDER_PRESETS.find(
    (p) =>
      p.id === presetIdOrVendor ||
      p.defaultProviderId === presetIdOrVendor ||
      p.catalogVendorId === presetIdOrVendor
  );
}

export function resolveServiceMonogram(
  displayNameOrId: string,
  presetId?: string
): string {
  const preset = findProviderPreset(presetId) ?? findProviderPreset(displayNameOrId);
  if (preset && !preset.isCustom) return preset.monogram;
  const clean = displayNameOrId.trim();
  if (!clean) return "M";
  const ch = Array.from(clean)[0];
  return ch ? ch.toUpperCase() : "M";
}

export function formatCleanEndpoint(rawUrl: string): string {
  const clean = rawUrl.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return clean || "未设置地址";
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
