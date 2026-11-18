import { type Api, type Model } from "@earendil-works/pi-ai";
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
  findProviderPreset,
  normalizeProviderBaseUrl,
  pickRecommendedModels,
  PROVIDER_PRESETS,
  type CustomProviderApi,
} from "../shared/provider-presets.js";
import type { ConfigStore } from "./config-store.js";

const FORBIDDEN_CUSTOM_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
]);

const VENDOR_CATALOG_ALIASES: Record<string, string[]> = {
  together: ["together", "togetherai"],
  togetherai: ["together", "togetherai"],
  "kimi-for-coding": ["kimi-coding", "kimi-for-coding", "moonshotai-cn"],
  "alibaba-cn": ["qwen-token-plan-cn", "qwen-token-plan", "alibaba-cn"],
  zhipuai: ["zai", "zhipuai"],
  "zhipuai-coding-plan": ["zai-coding-cn", "zai"],
  "zai-coding-plan": ["zai-coding-cn", "zai"],
  "minimax-openai": ["minimax-cn", "minimax"],
};

function mapKnownApiToCustomApi(api?: string): CustomProviderApi {
  if (
    api === "openai-completions" ||
    api === "openai-responses" ||
    api === "anthropic-messages" ||
    api === "google-generative-ai"
  ) {
    return api;
  }
  if (api?.includes("anthropic")) return "anthropic-messages";
  if (api?.includes("google")) return "google-generative-ai";
  if (api?.includes("responses")) return "openai-responses";
  return "openai-completions";
}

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
      source: "live",
    });
  }

  return items;
}

export class ModelCatalogService {
  modelRuntime!: ModelRuntime;
  private readonly builtinCatalogByVendor = new Map<string, DiscoveredModelItem[]>();
  private readonly builtinRawModelsByKey = new Map<string, Model<Api>>();
  private readonly builtinVendorMeta = new Map<
    string,
    { baseUrl: string; api: CustomProviderApi; rawApi: Api }
  >();

  constructor(private readonly configStore: ConfigStore) {}

  async initialize(): Promise<void> {
    this.modelRuntime = await ModelRuntime.create({
      authPath: this.configStore.getAuthFilePath(),
      modelsPath: this.configStore.getModelsFilePath(),
      modelsStorePath: this.configStore.getModelsStoreFilePath(),
    });

    this.snapshotBuiltinCatalog();
    this.migrateInheritedBuiltinProvidersOnce();

    for (const cp of this.configStore.loadSettings().customProviders) {
      this.registerCustomProvider(cp);
    }
  }

  private snapshotBuiltinCatalog(): void {
    this.builtinCatalogByVendor.clear();
    this.builtinRawModelsByKey.clear();
    this.builtinVendorMeta.clear();

    for (const m of this.modelRuntime.getModels()) {
      this.builtinRawModelsByKey.set(`${m.provider}/${m.id}`, m);

      const list = this.builtinCatalogByVendor.get(m.provider) ?? [];
      list.push({
        id: m.id,
        name: m.name || m.id,
        contextWindow: m.contextWindow ?? 128000,
        maxTokens: m.maxTokens ?? 16384,
        source: "catalog",
      });
      this.builtinCatalogByVendor.set(m.provider, list);

      if (!this.builtinVendorMeta.has(m.provider) && m.baseUrl) {
        this.builtinVendorMeta.set(m.provider, {
          baseUrl: m.baseUrl,
          api: mapKnownApiToCustomApi(m.api),
          rawApi: m.api,
        });
      }
    }
  }

  /**
   * One-time smooth migration of pre-existing `auth.json` / environment credentials into
   * unified `settings.customProviders`, recording migrated IDs in `migratedBuiltinProviders`
   * so user deletions are never resurrected on subsequent launches.
   */
  private migrateInheritedBuiltinProvidersOnce(): void {
    const settings = this.configStore.loadSettings();
    const migratedSet = new Set(settings.migratedBuiltinProviders ?? []);
    const customSet = new Set(settings.customProviders.map((c) => c.providerId));
    let changed = false;

    for (const p of this.modelRuntime.getProviders()) {
      const authStatus = this.modelRuntime.getProviderAuthStatus(p.id);
      if (!authStatus.configured) continue;
      if (customSet.has(p.id) || migratedSet.has(p.id)) continue;

      const builtinList = this.builtinCatalogByVendor.get(p.id) ?? [];
      if (builtinList.length === 0) continue;

      const preset = PROVIDER_PRESETS.find(
        (pr) =>
          !pr.isCustom &&
          (pr.id === p.id || pr.defaultProviderId === p.id || pr.catalogVendorId === p.id)
      );
      const vendorMeta = this.builtinVendorMeta.get(p.id);
      const usesOAuth = this.modelRuntime.isUsingOAuth(p.id);

      const baseUrl = usesOAuth
        ? vendorMeta?.baseUrl || preset?.defaultBaseUrl || ""
        : preset?.defaultBaseUrl || vendorMeta?.baseUrl || "";
      if (!baseUrl) continue;

      const api: CustomProviderApi = usesOAuth
        ? vendorMeta?.api ?? preset?.defaultApi ?? "openai-completions"
        : preset?.defaultApi ?? vendorMeta?.api ?? "openai-completions";

      const recommended = pickRecommendedModels(builtinList);
      if (recommended.length === 0) continue;

      const selectedList = [...recommended];
      if (settings.selectedProvider === p.id && settings.selectedModelId) {
        const prevChosen = builtinList.find((m) => m.id === settings.selectedModelId);
        if (prevChosen && !selectedList.some((m) => m.id === prevChosen.id)) {
          selectedList.unshift(prevChosen);
        }
      }

      const primaryId =
        settings.selectedProvider === p.id &&
        settings.selectedModelId &&
        selectedList.some((m) => m.id === settings.selectedModelId)
          ? settings.selectedModelId
          : selectedList[0].id;

      settings.customProviders.push({
        providerId: p.id,
        displayName: preset?.label || p.id,
        presetId: preset?.id,
        baseUrl,
        api,
        apiKey: this.configStore.readStoredProviderApiKey(p.id),
        modelId: primaryId,
        contextWindow:
          selectedList.find((m) => m.id === primaryId)?.contextWindow ?? 128000,
        models: selectedList.map((m) => ({
          id: m.id,
          name: m.name,
          contextWindow: m.contextWindow ?? 128000,
          maxTokens: m.maxTokens ?? 16384,
          reasoning: true,
        })),
      });

      migratedSet.add(p.id);
      customSet.add(p.id);
      changed = true;
    }

    if (changed) {
      settings.migratedBuiltinProviders = [...migratedSet];
      if (
        (!settings.selectedProvider ||
          !settings.customProviders.some((c) => c.providerId === settings.selectedProvider)) &&
        settings.customProviders[0]
      ) {
        settings.selectedProvider = settings.customProviders[0].providerId;
        settings.selectedModelId = settings.customProviders[0].modelId;
      }
      this.configStore.saveSettings(settings);
    }
  }

  private lookupBuiltinCatalog(
    presetId?: string,
    providerId?: string
  ): DiscoveredModelItem[] {
    const preset = findProviderPreset(presetId) ?? findProviderPreset(providerId);
    const rawCandidates = [
      preset?.catalogVendorId,
      preset?.id,
      providerId,
    ].filter((v): v is string => Boolean(v && v.trim()));

    const expandedKeys: string[] = [];
    for (const key of rawCandidates) {
      expandedKeys.push(key);
      const aliases = VENDOR_CATALOG_ALIASES[key];
      if (aliases) {
        expandedKeys.push(...aliases);
      }
    }

    for (const vendorKey of expandedKeys) {
      const found = this.builtinCatalogByVendor.get(vendorKey);
      if (found && found.length > 0) {
        return found.map((m) => ({ ...m, source: "catalog" as const }));
      }
    }
    return [];
  }

  registerCustomProvider(cp: CustomProviderConfig): void {
    if (!cp.providerId) return;
    try {
      this.modelRuntime.unregisterProvider(cp.providerId);
    } catch {
      // Ignore when provider was not previously registered as an extension provider
    }

    // After unregistering extension layer, inspect underlying inherited credential state
    // (e.g. `auth.json` OAuth / stored key or environment variable).
    const baseAuthStatus = this.modelRuntime.getProviderAuthStatus(cp.providerId);
    const hasInheritedAuth = baseAuthStatus.configured;
    const usesOAuth = this.modelRuntime.isUsingOAuth(cp.providerId);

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

    // 3-way auth resolution:
    // 1) Explicit plaintext key -> pass `apiKey: trimmedKey`
    // 2) Blank key + underlying inherited auth (OAuth / env) -> pass `undefined` to preserve native auth
    // 3) Blank key + no underlying auth (local Ollama / vLLM) -> pass `apiKey: "local-no-key", authHeader: false`
    const resolvedApiKey = trimmedKey
      ? trimmedKey
      : hasInheritedAuth
        ? undefined
        : "local-no-key";
    const resolvedAuthHeader = !trimmedKey && !hasInheritedAuth ? false : undefined;

    try {
      this.modelRuntime.registerProvider(cp.providerId, {
        name: cp.displayName || cp.providerId,
        baseUrl,
        apiKey: resolvedApiKey,
        authHeader: resolvedAuthHeader,
        api,
        headers: Object.keys(cleanHeaders).length > 0 ? cleanHeaders : undefined,
        models: modelEntries
          .filter((m) => Boolean(m.id?.trim()))
          .map((m) => {
            const cleanId = m.id.trim();
            const builtinModel = this.builtinRawModelsByKey.get(
              `${cp.providerId}/${cleanId}`
            );
            const effectiveModelApi: Api =
              usesOAuth && builtinModel ? builtinModel.api : api;
            const effectiveModelBaseUrl =
              usesOAuth && builtinModel?.baseUrl ? builtinModel.baseUrl : baseUrl;

            return {
              id: cleanId,
              name:
                m.name?.trim() && m.name.trim() !== cleanId
                  ? `${cp.displayName || cp.providerId} / ${m.name.trim()}`
                  : `${cp.displayName || cp.providerId} / ${cleanId}`,
              api: effectiveModelApi,
              baseUrl: effectiveModelBaseUrl,
              input: builtinModel?.input ? [...builtinModel.input] : ["text", "image"],
              reasoning: m.reasoning ?? builtinModel?.reasoning ?? true,
              thinkingLevelMap: builtinModel?.thinkingLevelMap,
              promptCache: builtinModel?.promptCache,
              compat: builtinModel?.compat,
              contextWindow:
                m.contextWindow && m.contextWindow > 0
                  ? m.contextWindow
                  : (builtinModel?.contextWindow ?? cp.contextWindow ?? 128000),
              maxTokens:
                m.maxTokens && m.maxTokens > 0
                  ? m.maxTokens
                  : (builtinModel?.maxTokens ?? 16384),
              cost: builtinModel?.cost ?? {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
              },
            };
          }),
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
        message: "填写有效地址（http:// 或 https://）即可获取模型列表",
      };
    }

    const effectiveKey =
      req.apiKey?.trim() ||
      (req.providerId ? this.configStore.readStoredProviderApiKey(req.providerId) : "") ||
      "";
    const hasNonPlainInheritedAuth = Boolean(
      !effectiveKey &&
        req.providerId &&
        this.modelRuntime.getProviderAuthStatus(req.providerId).configured
    );

    const staticFallbackModels = this.lookupBuiltinCatalog(req.presetId, req.providerId);

    // When editing an existing provider backed by OAuth or environment credentials (no plaintext key
    // available for raw `/models` fetch), fall back immediately if static catalog exists and live call 401s.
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
          effectiveKey
            ? `${u}${u.includes("?") ? "&" : "?"}key=${encodeURIComponent(effectiveKey)}`
            : u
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
          if (models.length === 0 && staticFallbackModels.length > 0) {
            return {
              ok: true,
              source: "catalog",
              models: staticFallbackModels,
              resolvedBaseUrl: cleanBase,
              status: res.status,
              message: "该服务未开放动态列表，已加载内置模型目录",
            };
          }
          return {
            ok: true,
            source: "live",
            models,
            resolvedBaseUrl: cleanBase,
            status: res.status,
            message:
              models.length > 0
                ? `已获取 ${models.length} 个可用模型`
                : "连接成功，服务端返回模型列表为空，可在右栏底部添加自定义模型",
          };
        }

        if (res.status === 401 || res.status === 403) {
          if (hasNonPlainInheritedAuth && staticFallbackModels.length > 0) {
            return {
              ok: true,
              source: "catalog",
              models: staticFallbackModels,
              resolvedBaseUrl: cleanBase,
              status: res.status,
              message: "该服务未开放动态列表，已加载内置模型目录",
            };
          }
          return {
            ok: false,
            models: [],
            resolvedBaseUrl: cleanBase,
            status: res.status,
            message: `鉴权失败 (HTTP ${res.status})：请检查 API 密钥是否正确`,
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

    if (lastStatus === 404 || lastStatus === 405 || hasNonPlainInheritedAuth) {
      if (staticFallbackModels.length > 0) {
        return {
          ok: true,
          source: "catalog",
          models: staticFallbackModels,
          resolvedBaseUrl: cleanBase,
          status: lastStatus,
          message: "该服务未开放动态列表，已加载内置模型目录",
        };
      }
      if (lastStatus === 404 || lastStatus === 405) {
        return {
          ok: false,
          models: [],
          resolvedBaseUrl: cleanBase,
          status: lastStatus,
          message: "该端点未开放 /models 列表接口，可在右栏底部添加自定义模型",
        };
      }
    }

    return {
      ok: false,
      models: [],
      resolvedBaseUrl: cleanBase,
      status: lastStatus,
      message: lastErrorDetail
        ? `无法获取模型列表（${lastErrorDetail}）`
        : "无法连接至模型端点，请检查 Base URL 或网络代理",
    };
  }

  async testProviderConnection(
    req: ProviderDiscoverRequest & { modelId?: string }
  ): Promise<ProviderTestResult> {
    const t0 = Date.now();
    const disc = await this.discoverProviderModels(req);
    const firstLatency = Math.max(1, Date.now() - t0);

    // Only treat live `/models` HTTP responses as a verified network connection!
    if (disc.ok && disc.source === "live") {
      return {
        ok: true,
        latencyMs: firstLatency,
        message:
          disc.models.length > 0
            ? `连接成功，发现 ${disc.models.length} 个可用模型`
            : "连接成功，端点响应正常",
      };
    }

    const probeModelId = req.modelId?.trim() || disc.models[0]?.id;
    if ((disc.source === "catalog" || disc.status === 404 || disc.status === 405) && probeModelId) {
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

  /**
   * Resolves the effective active model strictly from user-configured `customProviders`
   * (falling back to an internal placeholder only when 0 services are configured so idle
   * `AgentSession` creation never crashes).
   */
  async pickEffectiveModel() {
    const settings = this.configStore.loadSettings();
    const configuredIds = new Set(settings.customProviders.map((c) => c.providerId));

    if (
      settings.selectedProvider &&
      settings.selectedModelId &&
      configuredIds.has(settings.selectedProvider)
    ) {
      const explicit = this.modelRuntime.getModel(
        settings.selectedProvider,
        settings.selectedModelId
      );
      if (explicit) return explicit;
    }

    for (const cp of settings.customProviders) {
      if (cp.modelId) {
        const primary = this.modelRuntime.getModel(cp.providerId, cp.modelId);
        if (primary) return primary;
      }
      for (const item of cp.models ?? []) {
        const candidate = this.modelRuntime.getModel(cp.providerId, item.id);
        if (candidate) return candidate;
      }
    }

    return this.modelRuntime.getModels()[0];
  }

  /**
   * Strictly converges `providers` and `models` to `settings.customProviders` ONLY —
   * never leaking 40+ unconfigured built-in vendors or un-checked misc models into the UI.
   */
  async buildCatalogState(activeOverride?: {
    provider?: string;
    modelId?: string;
    thinkingLevel?: QaThinkingLevel;
  }): Promise<ModelCatalogState> {
    const settings = this.configStore.loadSettings();
    const configuredIds = new Set(settings.customProviders.map((c) => c.providerId));

    const providers: ProviderAuthItem[] = settings.customProviders.map((cp) => ({
      providerId: cp.providerId,
      configured: true,
      source: cp.apiKey?.trim() ? "stored" : "runtime",
      modelCount: cp.models?.length || (cp.modelId ? 1 : 0),
    }));

    const models: ModelCatalogOption[] = [];
    for (const cp of settings.customProviders) {
      const entries =
        cp.models && cp.models.length > 0
          ? cp.models
          : cp.modelId
            ? [
                {
                  id: cp.modelId,
                  name: cp.modelId,
                  contextWindow: cp.contextWindow ?? 128000,
                  reasoning: true,
                },
              ]
            : [];

      for (const entry of entries) {
        const cleanId = entry.id?.trim();
        if (!cleanId) continue;
        const runtimeModel = this.modelRuntime.getModel(cp.providerId, cleanId);
        models.push({
          provider: cp.providerId,
          modelId: cleanId,
          name: entry.name?.trim() || runtimeModel?.name || cleanId,
          reasoning: entry.reasoning ?? Boolean(runtimeModel?.reasoning ?? true),
          contextWindow:
            entry.contextWindow && entry.contextWindow > 0
              ? entry.contextWindow
              : (runtimeModel?.contextWindow ?? cp.contextWindow ?? 128000),
          configured: true,
        });
      }
    }

    let resolvedProvider: string | undefined;
    let resolvedModelId: string | undefined;

    if (
      activeOverride?.provider &&
      activeOverride?.modelId &&
      configuredIds.has(activeOverride.provider) &&
      models.some(
        (m) =>
          m.provider === activeOverride.provider && m.modelId === activeOverride.modelId
      )
    ) {
      resolvedProvider = activeOverride.provider;
      resolvedModelId = activeOverride.modelId;
    } else if (
      settings.selectedProvider &&
      settings.selectedModelId &&
      models.some(
        (m) =>
          m.provider === settings.selectedProvider &&
          m.modelId === settings.selectedModelId
      )
    ) {
      resolvedProvider = settings.selectedProvider;
      resolvedModelId = settings.selectedModelId;
    } else if (models[0]) {
      resolvedProvider = models[0].provider;
      resolvedModelId = models[0].modelId;
    }

    return {
      providers,
      models,
      selectedProvider: resolvedProvider,
      selectedModelId: resolvedModelId,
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
    } else if (config.clearApiKey) {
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
    try {
      await this.modelRuntime.logout(providerId);
    } catch {
      // Ignore if no OAuth/stored credential existed
    }
  }
}
