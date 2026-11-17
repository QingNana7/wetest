import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type {
  CustomProviderConfig,
  ModelCatalogOption,
  ModelCatalogState,
  ProviderAuthItem,
  QaThinkingLevel,
} from "../shared/ipc-types.js";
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
    if (!cp.providerId || !cp.baseUrl || !cp.modelId) return;
    try {
      this.modelRuntime.registerProvider(cp.providerId, {
        name: cp.displayName || cp.providerId,
        baseUrl: cp.baseUrl,
        apiKey: cp.apiKey || undefined,
        api: "openai-completions",
        models: [
          {
            id: cp.modelId,
            name: `${cp.displayName || cp.providerId} / ${cp.modelId}`,
            api: "openai-completions",
            baseUrl: cp.baseUrl,
            input: ["text", "image"],
            reasoning: true,
            contextWindow: cp.contextWindow ?? 128000,
            maxTokens: 16384,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      });
    } catch {
      // Surfaced when selected if invalid
    }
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
        return { providerId, configured: st.configured, source: st.source, modelCount: count };
      })
      .sort((a, b) =>
        a.configured !== b.configured
          ? a.configured ? -1 : 1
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
          this.modelRuntime.hasConfiguredAuth(m.provider),
      }))
      .sort((a, b) =>
        a.configured !== b.configured
          ? a.configured ? -1 : 1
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

  async saveCustomProvider(config: CustomProviderConfig): Promise<void> {
    this.configStore.upsertCustomProvider(config);
    this.registerCustomProvider(config);
    if (config.apiKey.trim()) {
      await this.modelRuntime.setRuntimeApiKey(config.providerId, config.apiKey.trim());
    }
  }
}
