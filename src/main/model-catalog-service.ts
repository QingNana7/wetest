import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  CustomProviderConfig,
  DiscoveredModelItem,
  ModelCatalogOption,
  ModelCatalogState,
  ProviderAuthItem,
  ProviderDiscoverRequest,
  ProviderDiscoverResult,
  ProviderTestResult,
  QaThinkingLevel,
} from "../shared/ipc-types.js";
import {
  normalizeProviderBaseUrl,
  type CustomProviderApi,
} from "../shared/provider-presets.js";
import type { ConfigStore } from "./config-store.js";

const PREFERRED_MODEL_PATTERNS = [
  "claude-sonnet-4",
  "gemini-3.1-pro",
  "gemini-pro-latest",
  "gemini-2.5-pro",
  "gemini-3",
  "gemini-2.5-flash",
  "gpt-5",
  "gpt-4.1",
  "gpt-4o",
  "deepseek",
];

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
]);

function sanitizeCustomHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== "object") return out;
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim();
    const val = typeof rawVal === "string" ? rawVal.trim() : "";
    if (!key || !val) continue;
    if (FORBIDDEN_CUSTOM_HEADERS.has(key.toLowerCase())) continue;
    out[key] = val;
  }
  return out;
}

function pickPositiveInt(...candidates: unknown[]): number | undefined {
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return Math.round(val);
    }
  }
  return undefined;
}

export function parseDiscoveredModelsPayload(
  payload: unknown,
  api: CustomProviderApi
): DiscoveredModelItem[] {
  const rootObj =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;

  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(rootObj?.data)
      ? (rootObj.data as unknown[])
      : Array.isArray(rootObj?.models)
        ? (rootObj.models as unknown[])
        : [];

  const seen = new Set<string>();
  const items: DiscoveredModelItem[] = [];

  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const rawIdCandidate =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id.trim()
        : typeof rec.slug === "string" && rec.slug.trim()
          ? rec.slug.trim()
          : typeof rec.model === "string" && rec.model.trim()
            ? rec.model.trim()
            : typeof rec.name === "string" && rec.name.trim()
              ? rec.name.trim()
              : "";

    if (!rawIdCandidate) continue;

    const cleanId =
      api === "google-generative-ai" || rawIdCandidate.startsWith("models/")
        ? rawIdCandidate.replace(/^models\//, "")
        : rawIdCandidate;

    if (!cleanId || seen.has(cleanId)) continue;
    seen.add(cleanId);

    const rawName =
      typeof rec.display_name === "string" && rec.display_name.trim()
        ? rec.display_name.trim()
        : typeof rec.displayName === "string" && rec.displayName.trim()
          ? rec.displayName.trim()
          : typeof rec.name === "string" && rec.name.trim()
            ? rec.name.trim().replace(/^models\//, "")
            : cleanId;

    const topProvider =
      rec.top_provider && typeof rec.top_provider === "object"
        ? (rec.top_provider as Record<string, unknown>)
        : undefined;

    const contextWindow = pickPositiveInt(
      rec.context_window,
      rec.context_length,
      rec.contextWindow,
      rec.inputTokenLimit,
      rec.max_context_length,
      topProvider?.context_length
    );

    const maxTokens = pickPositiveInt(
      rec.max_output_tokens,
      rec.max_tokens,
      rec.max_completion_tokens,
      rec.outputTokenLimit,
      rec.maxTokens,
      topProvider?.max_completion_tokens
    );

    items.push({
      id: cleanId,
      name: rawName || cleanId,
      contextWindow,
      maxTokens,
    });
  }

  return items;
}

export class ModelCatalogService {
  modelRuntime!: ModelRuntime;

  constructor(private readonly configStore: ConfigStore) {}

  async initialize(): Promise<void> {
    this.modelRuntime = await ModelRuntime.create({
      authPath: this.configStore.getAuthFilePath(),
      modelsPath: this.configStore.getModelsFilePath(),
      modelsStorePath: this.configStore.getModelsStoreFilePath(),
    });
    for (const cp of this.configStore.loadSettings().customProviders) {
      this.registerCustomProvider(cp);
    }
  }

  registerCustomProvider(cp: CustomProviderConfig): void {
    if (!cp.providerId) return;
    try {
      this.modelRuntime.unregisterProvider(cp.providerId);
    } catch {
      // Ignore when provider was not previously registered as an extension provider
    }

    const api: CustomProviderApi = cp.api ?? "openai-completions";
    const baseUrl = normalizeProviderBaseUrl(cp.baseUrl ?? "", api);
    const modelEntries =
      Array.isArray(cp.models) && cp.models.length > 0
        ? cp.models
        : cp.modelId?.trim()
          ? [{ id: cp.modelId.trim(), contextWindow: cp.contextWindow }]
          : [];

    if (!baseUrl || modelEntries.length === 0) return;

    const trimmedKey = (
      cp.apiKey?.trim() ||
      this.configStore.readStoredProviderApiKey(cp.providerId) ||
      ""
    ).trim();

    const cleanHeaders = sanitizeCustomHeaders(cp.headers);

    try {
      this.modelRuntime.registerProvider(cp.providerId, {
        name: cp.displayName || cp.providerId,
        baseUrl,
        apiKey: trimmedKey ? trimmedKey : "local-no-key",
        authHeader: trimmedKey ? undefined : false,
        api,
        headers: Object.keys(cleanHeaders).length > 0 ? cleanHeaders : undefined,
        models: modelEntries
          .filter((m) => Boolean(m.id?.trim()))
          .map((m) => ({
            id: m.id.trim(),
            name: m.name?.trim() && m.name.trim() !== m.id.trim()
              ? `${cp.displayName || cp.providerId} / ${m.name.trim()}`
              : `${cp.displayName || cp.providerId} / ${m.id.trim()}`,
            api,
            baseUrl,
            input: ["text", "image"],
            reasoning: m.reasoning ?? true,
            contextWindow:
              m.contextWindow && m.contextWindow > 0
                ? m.contextWindow
                : (cp.contextWindow ?? 128000),
            maxTokens: m.maxTokens && m.maxTokens > 0 ? m.maxTokens : 16384,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          })),
      });
    } catch {
      // Surfaced when selected if invalid
    }
  }

  async discoverProviderModels(req: ProviderDiscoverRequest): Promise<ProviderDiscoverResult> {
    const api: CustomProviderApi = req.api ?? "openai-completions";
    const cleanBase = normalizeProviderBaseUrl(req.baseUrl ?? "", api);
    if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) {
      return {
        ok: false,
        models: [],
        message: "请输入以 http:// 或 https:// 开头的有效 Base URL",
      };
    }

    const effectiveKey =
      req.apiKey?.trim() ||
      (req.providerId ? this.configStore.readStoredProviderApiKey(req.providerId) : "") ||
      "";
    const extraHeaders = sanitizeCustomHeaders(req.headers);

    const candidateUrls: string[] = [];
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...extraHeaders,
    };

    if (api === "google-generative-ai") {
      const bases = /\/v\d+(?:beta\d*)?$/i.test(cleanBase)
        ? [`${cleanBase}/models`]
        : [`${cleanBase}/v1beta/models`, `${cleanBase}/models`];
      for (const u of bases) {
        candidateUrls.push(
          effectiveKey ? `${u}${u.includes("?") ? "&" : "?"}key=${encodeURIComponent(effectiveKey)}` : u
        );
      }
      if (effectiveKey) {
        headers["x-goog-api-key"] = effectiveKey;
      }
    } else if (api === "anthropic-messages") {
      candidateUrls.push(`${cleanBase}/models`);
      if (!/\/v\d+$/i.test(cleanBase)) {
        candidateUrls.push(`${cleanBase}/v1/models`);
      }
      headers["anthropic-version"] = headers["anthropic-version"] ?? "2023-06-01";
      if (effectiveKey) {
        headers["x-api-key"] = effectiveKey;
      }
    } else {
      candidateUrls.push(`${cleanBase}/models`);
      if (!/\/v\d+(?:beta\d*)?$/i.test(cleanBase)) {
        candidateUrls.push(`${cleanBase}/v1/models`);
      }
      if (effectiveKey) {
        headers.Authorization = `Bearer ${effectiveKey}`;
      }
    }

    let lastStatus: number | undefined;
    let lastErrorDetail = "";

    for (const url of candidateUrls) {
      try {
        const res = await fetch(url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(10_000),
        });
        lastStatus = res.status;

        if (res.ok) {
          const json = (await res.json()) as unknown;
          const models = parseDiscoveredModelsPayload(json, api);
          return {
            ok: true,
            models,
            resolvedBaseUrl: cleanBase,
            status: res.status,
            message:
              models.length > 0
                ? `成功拉取 ${models.length} 个可用模型`
                : "连接成功，服务端返回模型列表为空，可在下方手动输入 Model ID 添加",
          };
        }

        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            models: [],
            resolvedBaseUrl: cleanBase,
            status: res.status,
            message: `鉴权失败 (HTTP ${res.status})：请检查 API Key 是否正确`,
          };
        }

        if (res.status === 404 || res.status === 405) {
          continue;
        }

        const bodySnippet = (await res.text().catch(() => "")).slice(0, 140).trim();
        lastErrorDetail = `HTTP ${res.status}${bodySnippet ? `: ${bodySnippet}` : ""}`;
      } catch (err) {
        lastErrorDetail = err instanceof Error ? err.message : String(err);
      }
    }

    if (lastStatus === 404 || lastStatus === 405) {
      return {
        ok: false,
        models: [],
        resolvedBaseUrl: cleanBase,
        status: lastStatus,
        message: "该端点未开放 /models 列表接口，可在下方手动输入 Model ID 添加",
      };
    }

    return {
      ok: false,
      models: [],
      resolvedBaseUrl: cleanBase,
      status: lastStatus,
      message: lastErrorDetail
        ? `无法拉取模型列表（${lastErrorDetail}）`
        : "无法连接至模型端点，请检查 Base URL 或网络代理",
    };
  }

  async testProviderConnection(
    req: ProviderDiscoverRequest & { modelId?: string }
  ): Promise<ProviderTestResult> {
    const t0 = Date.now();
    const disc = await this.discoverProviderModels(req);
    const firstLatency = Math.max(1, Date.now() - t0);

    if (disc.ok) {
      return {
        ok: true,
        latencyMs: firstLatency,
        message:
          disc.models.length > 0
            ? `连接成功，发现 ${disc.models.length} 个可用模型`
            : "连接成功，端点响应正常",
      };
    }

    const probeModelId = req.modelId?.trim();
    if ((disc.status === 404 || disc.status === 405) && probeModelId) {
      const api: CustomProviderApi = req.api ?? "openai-completions";
      const cleanBase = normalizeProviderBaseUrl(req.baseUrl ?? "", api);
      const effectiveKey =
        req.apiKey?.trim() ||
        (req.providerId ? this.configStore.readStoredProviderApiKey(req.providerId) : "") ||
        "";
      const extraHeaders = sanitizeCustomHeaders(req.headers);

      const probeTargets: Array<{
        url: string;
        headers: Record<string, string>;
        body: Record<string, unknown>;
      }> = [];

      if (api === "anthropic-messages") {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "anthropic-version": "2023-06-01",
          ...extraHeaders,
        };
        if (effectiveKey) headers["x-api-key"] = effectiveKey;
        const body = {
          model: probeModelId,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        };
        if (/\/v\d+$/i.test(cleanBase)) {
          probeTargets.push({ url: `${cleanBase}/messages`, headers, body });
        } else {
          probeTargets.push({ url: `${cleanBase}/v1/messages`, headers, body });
          probeTargets.push({ url: `${cleanBase}/messages`, headers, body });
        }
      } else if (api === "openai-responses") {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...extraHeaders,
        };
        if (effectiveKey) headers.Authorization = `Bearer ${effectiveKey}`;
        const body = { model: probeModelId, max_output_tokens: 16, input: "ping" };
        if (/\/v\d+$/i.test(cleanBase)) {
          probeTargets.push({ url: `${cleanBase}/responses`, headers, body });
        } else {
          probeTargets.push({ url: `${cleanBase}/v1/responses`, headers, body });
          probeTargets.push({ url: `${cleanBase}/responses`, headers, body });
        }
      } else if (api === "google-generative-ai") {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...extraHeaders,
        };
        if (effectiveKey) headers["x-goog-api-key"] = effectiveKey;
        const prefix = /\/v\d+(?:beta\d*)?$/i.test(cleanBase) ? cleanBase : `${cleanBase}/v1beta`;
        const q = effectiveKey ? `?key=${encodeURIComponent(effectiveKey)}` : "";
        probeTargets.push({
          url: `${prefix}/models/${encodeURIComponent(probeModelId)}:generateContent${q}`,
          headers,
          body: {
            contents: [{ parts: [{ text: "ping" }] }],
            generationConfig: { maxOutputTokens: 1 },
          },
        });
      } else {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          ...extraHeaders,
        };
        if (effectiveKey) headers.Authorization = `Bearer ${effectiveKey}`;
        const body = {
          model: probeModelId,
          max_tokens: 1,
          messages: [{ role: "user", content: "ping" }],
        };
        probeTargets.push({ url: `${cleanBase}/chat/completions`, headers, body });
        if (!/\/v\d+(?:beta\d*)?$/i.test(cleanBase)) {
          probeTargets.push({ url: `${cleanBase}/v1/chat/completions`, headers, body });
        }
      }

      for (const target of probeTargets) {
        try {
          const res = await fetch(target.url, {
            method: "POST",
            headers: target.headers,
            body: JSON.stringify(target.body),
            signal: AbortSignal.timeout(10_000),
          });
          const latencyMs = Math.max(1, Date.now() - t0);
          if (res.ok) {
            return {
              ok: true,
              latencyMs,
              message: `连接与鉴权成功（模型 ${probeModelId} 探测响应正常）`,
            };
          }
          if (res.status === 404 && probeTargets.length > 1) {
            continue;
          }
          const errSnippet = (await res.text().catch(() => "")).slice(0, 140).trim();
          return {
            ok: false,
            latencyMs,
            message: `探测请求返回 HTTP ${res.status}${errSnippet ? `：${errSnippet}` : ""}`,
          };
        } catch (err) {
          return {
            ok: false,
            latencyMs: Math.max(1, Date.now() - t0),
            message: `探测请求异常：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }
    }

    return {
      ok: false,
      latencyMs: firstLatency,
      message: disc.message || "连接测试未通过",
    };
  }

  async pickEffectiveModel() {
    const settings = this.configStore.loadSettings();
    if (settings.selectedProvider && settings.selectedModelId) {
      const explicit = this.modelRuntime.getModel(
        settings.selectedProvider,
        settings.selectedModelId
      );
      if (explicit) return explicit;
    }
    const available = await this.modelRuntime.getAvailable();
    if (available.length > 0) {
      for (const pat of PREFERRED_MODEL_PATTERNS) {
        const matched = available.find((m) => m.id.toLowerCase().includes(pat));
        if (matched) return matched;
      }
      return available[0];
    }
    return this.modelRuntime.getModels()[0];
  }

  async buildCatalogState(activeOverride?: {
    provider?: string;
    modelId?: string;
    thinkingLevel?: QaThinkingLevel;
  }): Promise<ModelCatalogState> {
    const settings = this.configStore.loadSettings();
    const customProviderSet = new Set(settings.customProviders.map((c) => c.providerId));
    const allModels = this.modelRuntime.getModels();
    const availableSet = new Set(
      (await this.modelRuntime.getAvailable()).map((m) => `${m.provider}/${m.id}`)
    );

    const providerCounts = new Map<string, number>();
    for (const m of allModels) {
      providerCounts.set(m.provider, (providerCounts.get(m.provider) ?? 0) + 1);
    }

    for (const p of [
      "anthropic",
      "google",
      "openai",
      "openrouter",
      "deepseek",
      ...settings.customProviders.map((c) => c.providerId),
    ]) {
      if (!providerCounts.has(p)) providerCounts.set(p, 0);
    }

    const providers: ProviderAuthItem[] = [...providerCounts.entries()]
      .map(([providerId, count]) => {
        const st = this.modelRuntime.getProviderAuthStatus(providerId);
        const isConfigured = st.configured || customProviderSet.has(providerId);
        return {
          providerId,
          configured: isConfigured,
          source: st.source ?? (customProviderSet.has(providerId) ? "stored" : undefined),
          modelCount: count,
        };
      })
      .sort((a, b) =>
        a.configured !== b.configured
          ? a.configured
            ? -1
            : 1
          : a.providerId.localeCompare(b.providerId)
      );

    const models: ModelCatalogOption[] = allModels
      .map((m) => ({
        provider: m.provider,
        modelId: m.id,
        name: m.name || m.id,
        reasoning: Boolean(m.reasoning),
        contextWindow: m.contextWindow ?? 128000,
        configured:
          availableSet.has(`${m.provider}/${m.id}`) ||
          this.modelRuntime.hasConfiguredAuth(m.provider) ||
          customProviderSet.has(m.provider),
      }))
      .sort((a, b) =>
        a.configured !== b.configured
          ? a.configured
            ? -1
            : 1
          : `${a.provider}/${a.modelId}`.localeCompare(`${b.provider}/${b.modelId}`)
      );

    return {
      providers,
      models,
      selectedProvider: activeOverride?.provider ?? settings.selectedProvider,
      selectedModelId: activeOverride?.modelId ?? settings.selectedModelId,
      thinkingLevel: activeOverride?.thinkingLevel ?? settings.thinkingLevel,
      customProviders: settings.customProviders,
      communitySkillPaths: settings.communitySkillPaths,
      communityPackages: settings.communityPackages,
      preferredBrowserChannel: settings.preferredBrowserChannel,
    };
  }

  async saveProviderApiKey(providerId: string, apiKey: string): Promise<void> {
    this.configStore.persistProviderApiKey(providerId, apiKey);
    if (apiKey.trim()) await this.modelRuntime.setRuntimeApiKey(providerId, apiKey.trim());
    else await this.modelRuntime.removeRuntimeApiKey(providerId);
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<CustomProviderConfig> {
    const savedSettings = this.configStore.upsertCustomProvider(config);
    const normalized =
      savedSettings.customProviders.find((c) => c.providerId === config.providerId.trim()) ??
      config;
    this.registerCustomProvider(normalized);
    if (normalized.apiKey.trim()) {
      await this.modelRuntime.setRuntimeApiKey(normalized.providerId, normalized.apiKey.trim());
    } else {
      try {
        await this.modelRuntime.removeRuntimeApiKey(normalized.providerId);
      } catch {
        // Ignore if no runtime credential existed
      }
    }
    return normalized;
  }

  async deleteCustomProvider(providerId: string): Promise<void> {
    this.configStore.deleteCustomProvider(providerId);
    try {
      this.modelRuntime.unregisterProvider(providerId);
    } catch {
      // Ignore if not registered as extension provider
    }
    try {
      await this.modelRuntime.removeRuntimeApiKey(providerId);
    } catch {
      // Ignore if no runtime credential existed
    }
  }
}
