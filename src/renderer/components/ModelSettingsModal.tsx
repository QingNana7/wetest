import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Loader2,
  PackagePlus,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  CustomProviderConfig,
  CustomProviderModelItem,
  DiscoveredModelItem,
  ModelCatalogState,
  ProviderTestResult,
  QaThinkingLevel,
  SkillItem,
} from "../../shared/ipc-types.js";
import {
  CUSTOM_API_STYLE_OPTIONS,
  findProviderPreset,
  inferApiFromBaseUrl,
  normalizeProviderBaseUrl,
  PROVIDER_PRESETS,
  type CustomProviderApi,
  type ProviderPresetItem,
} from "../../shared/provider-presets.js";

function parseHeadersText(raw: string): Record<string, string> | undefined {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return undefined;

  const out: Record<string, string> = {};
  for (const line of lines) {
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const k = line.slice(0, colonIdx).trim();
    const v = line.slice(colonIdx + 1).trim();
    if (k && v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function serializeHeadersText(headers?: Record<string, string>): string {
  if (!headers) return "";
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function formatCtxBadge(ctx?: number): string {
  if (!ctx || ctx <= 0) return "";
  if (ctx >= 1_000_000) {
    const m = ctx / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(ctx / 1000)}k`;
}

interface ModelSettingsModalProps {
  catalog: ModelCatalogState;
  skills: SkillItem[];
  onClose: () => void;
  onSelectModel: (
    provider: string,
    modelId: string,
    thinkingLevel: QaThinkingLevel
  ) => Promise<void>;
  onSaveApiKey: (providerId: string, apiKey: string) => Promise<void>;
  onSaveCustomProvider: (config: CustomProviderConfig) => Promise<void>;
  onDeleteCustomProvider: (providerId: string) => Promise<void>;
  onSaveEcosystem: (input: {
    communitySkillPaths: string[];
    communityPackages: string[];
    preferredBrowserChannel: "auto" | "msedge" | "chrome" | "chromium";
  }) => Promise<void>;
}

export const ModelSettingsModal: React.FC<ModelSettingsModalProps> = ({
  catalog,
  skills,
  onClose,
  onSelectModel,
  onSaveApiKey,
  onSaveCustomProvider,
  onDeleteCustomProvider,
  onSaveEcosystem,
}) => {
  const initialRail = useMemo(() => {
    if (catalog.selectedProvider) return catalog.selectedProvider;
    const firstReady = catalog.providers.find((p) => p.configured);
    if (firstReady) return firstReady.providerId;
    return "__add_service__";
  }, [catalog.providers, catalog.selectedProvider]);

  const [railSelection, setRailSelection] = useState<string>(initialRail);
  const [serviceStage, setServiceStage] = useState<"chooser" | "editor">("chooser");
  const [presetQuery, setPresetQuery] = useState("");

  // Built-in provider state
  const [thinkingLevel, setThinkingLevel] = useState<QaThinkingLevel>(catalog.thinkingLevel);
  const [modelFilter, setModelFilter] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Preset / Custom multi-protocol multi-model provider editor state
  const [editingExistingId, setEditingExistingId] = useState<string | null>(null);
  const [cpPresetId, setCpPresetId] = useState<string>("custom");
  const [cpId, setCpId] = useState<string>("custom-gateway");
  const [cpName, setCpName] = useState<string>("自定义模型网关");
  const [cpBaseUrl, setCpBaseUrl] = useState<string>("");
  const [cpApi, setCpApi] = useState<CustomProviderApi>("openai-completions");
  const [cpApiKey, setCpApiKey] = useState<string>("");
  const [cpClearKey, setCpClearKey] = useState<boolean>(false);
  const [cpHeadersText, setCpHeadersText] = useState<string>("");
  const [cpAdvancedOpen, setCpAdvancedOpen] = useState<boolean>(false);
  const [inferredProtocolTip, setInferredProtocolTip] = useState<string | null>(null);

  // Dual-pane model selector state
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModelItem[]>([]);
  const [discoverFilter, setDiscoverFilter] = useState<string>("");
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false);
  const [discoverStatus, setDiscoverStatus] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const [selectedModels, setSelectedModels] = useState<CustomProviderModelItem[]>([]);
  const [primaryModelId, setPrimaryModelId] = useState<string>("");
  const [manualModelInput, setManualModelInput] = useState<string>("");

  const [testingConn, setTestingConn] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [savingCustom, setSavingCustom] = useState<boolean>(false);

  const presetKeyInputRef = useRef<HTMLInputElement | null>(null);
  const discoverSeqRef = useRef(0);

  // Community skills & browser channel state
  const [skillPathsText, setSkillPathsText] = useState(catalog.communitySkillPaths.join("\n"));
  const [packagesText, setPackagesText] = useState(catalog.communityPackages.join("\n"));
  const [browserChannel, setBrowserChannel] = useState(catalog.preferredBrowserChannel);

  const customMap = useMemo(() => {
    const m = new Map<string, CustomProviderConfig>();
    for (const cp of catalog.customProviders) {
      m.set(cp.providerId, cp);
    }
    return m;
  }, [catalog.customProviders]);

  const readyProviders = useMemo(
    () => catalog.providers.filter((p) => p.configured || customMap.has(p.providerId)),
    [catalog.providers, customMap]
  );

  const unconfiguredBuiltinProviders = useMemo(
    () => catalog.providers.filter((p) => !p.configured && !customMap.has(p.providerId)),
    [catalog.providers, customMap]
  );

  const loadCustomIntoEditor = useCallback((cp: CustomProviderConfig) => {
    setEditingExistingId(cp.providerId);
    const preset = findProviderPreset(cp.presetId) ?? findProviderPreset(cp.providerId);
    const resolvedPresetId = preset ? preset.id : (cp.presetId || "custom");
    setCpPresetId(resolvedPresetId);
    setCpId(cp.providerId);
    setCpName(cp.displayName || cp.providerId);
    setCpBaseUrl(cp.baseUrl);
    setCpApi(cp.api ?? "openai-completions");
    setCpApiKey("");
    setCpClearKey(false);
    setCpHeadersText(serializeHeadersText(cp.headers));
    setCpAdvancedOpen(!preset || Boolean(preset.isCustom));
    setInferredProtocolTip(null);

    const normalizedList: CustomProviderModelItem[] =
      cp.models && cp.models.length > 0
        ? cp.models.map((m) => ({ ...m }))
        : cp.modelId
          ? [{ id: cp.modelId, name: cp.modelId, contextWindow: cp.contextWindow ?? 128000 }]
          : [];
    setSelectedModels(normalizedList);
    setPrimaryModelId(cp.modelId || normalizedList[0]?.id || "");
    setManualModelInput("");
    setDiscoveredModels([]);
    setDiscoverFilter("");
    setDiscoverStatus(null);
    setTestResult(null);
  }, []);

  // Sync editor automatically if initial or selected rail item is an existing custom provider
  useEffect(() => {
    const existingCp = customMap.get(railSelection);
    if (existingCp && editingExistingId !== existingCp.providerId) {
      loadCustomIntoEditor(existingCp);
    }
  }, [customMap, editingExistingId, loadCustomIntoEditor, railSelection]);

  const buildUniqueProviderId = (baseId: string): string => {
    const clean = baseId
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || "custom-gateway";
    if (!customMap.has(clean)) return clean;
    let n = 2;
    while (customMap.has(`${clean}-${n}`)) {
      n += 1;
    }
    return `${clean}-${n}`;
  };

  const startPresetCreation = (preset: ProviderPresetItem) => {
    const uniqueId = buildUniqueProviderId(preset.defaultProviderId);
    setEditingExistingId(null);
    setCpPresetId(preset.id);
    setCpId(uniqueId);
    setCpName(preset.isCustom ? "自定义兼容端点" : preset.label);
    setCpBaseUrl(preset.defaultBaseUrl);
    setCpApi(preset.defaultApi);
    setCpApiKey("");
    setCpClearKey(false);
    setCpHeadersText("");
    setCpAdvancedOpen(Boolean(preset.isCustom));
    setInferredProtocolTip(null);

    setSelectedModels([]);
    setPrimaryModelId("");
    setManualModelInput("");
    setDiscoveredModels([]);
    setDiscoverFilter("");
    setDiscoverStatus(null);
    setTestResult(null);
    setSavedNotice(null);
    setServiceStage("editor");

    requestAnimationFrame(() => {
      presetKeyInputRef.current?.focus();
    });
  };

  const activePreset = findProviderPreset(cpPresetId);
  const isCustomEditorView =
    (railSelection === "__add_service__" && serviceStage === "editor") ||
    customMap.has(railSelection);
  const isServiceChooserView =
    railSelection === "__add_service__" && serviceStage === "chooser";
  const isEcosystemPane = railSelection === "__ecosystem__";
  const isBuiltinProviderPane =
    !isServiceChooserView && !isCustomEditorView && !isEcosystemPane;

  const editingExistingConfig = editingExistingId
    ? customMap.get(editingExistingId)
    : undefined;
  const editingExistingHasKey = Boolean(editingExistingConfig?.apiKey?.trim());

  const triggerDiscoverModels = useCallback(
    async (opts?: { silentIfEmptyKey?: boolean }) => {
      const normalizedUrl = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
      if (!normalizedUrl || !/^https?:\/\//i.test(normalizedUrl)) {
        if (!opts?.silentIfEmptyKey) {
          setDiscoverStatus({
            ok: false,
            message: "请先填写以 http:// 或 https:// 开头的 Base URL",
          });
        }
        return;
      }

      const hasUsableKey =
        Boolean(cpApiKey.trim()) || (editingExistingHasKey && !cpClearKey);
      const isLocalOrKeyOptional =
        Boolean(activePreset?.keyOptional) ||
        /\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0)(:|\/|$)/i.test(normalizedUrl);

      if (opts?.silentIfEmptyKey && !hasUsableKey && !isLocalOrKeyOptional) {
        return;
      }

      const seq = ++discoverSeqRef.current;
      setDiscoverLoading(true);
      try {
        const res = await window.qaDesktop.discoverProviderModels({
          providerId:
            !cpClearKey && editingExistingId ? editingExistingId : undefined,
          baseUrl: normalizedUrl,
          apiKey: cpApiKey.trim() || undefined,
          api: cpApi,
          headers: parseHeadersText(cpHeadersText),
        });
        if (seq !== discoverSeqRef.current) return;
        setDiscoveredModels(res.models);
        setDiscoverStatus({
          ok: res.ok,
          message:
            res.message ||
            (res.ok ? `发现 ${res.models.length} 个模型` : "未能获取模型列表"),
        });
      } catch (err) {
        if (seq !== discoverSeqRef.current) return;
        setDiscoverStatus({
          ok: false,
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (seq === discoverSeqRef.current) {
          setDiscoverLoading(false);
        }
      }
    },
    [
      activePreset?.keyOptional,
      cpApi,
      cpApiKey,
      cpBaseUrl,
      cpClearKey,
      cpHeadersText,
      editingExistingHasKey,
      editingExistingId,
    ]
  );

  // Debounced auto-fetch `/models` whenever Base URL / API Key / Protocol is ready
  useEffect(() => {
    if (!isCustomEditorView) return;
    const timer = setTimeout(() => {
      void triggerDiscoverModels({ silentIfEmptyKey: true });
    }, 450);
    return () => clearTimeout(timer);
  }, [
    cpApi,
    cpApiKey,
    cpBaseUrl,
    cpClearKey,
    editingExistingId,
    isCustomEditorView,
    triggerDiscoverModels,
  ]);

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    if (!q) return PROVIDER_PRESETS;
    return PROVIDER_PRESETS.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.protocolBadge.toLowerCase().includes(q)
    );
  }, [presetQuery]);

  const visibleDiscoveredModels = useMemo(() => {
    const q = discoverFilter.trim().toLowerCase();
    if (!q) return discoveredModels;
    return discoveredModels.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    );
  }, [discoverFilter, discoveredModels]);

  const selectedIdSet = useMemo(
    () => new Set(selectedModels.map((m) => m.id)),
    [selectedModels]
  );

  const toggleDiscoveredModel = (item: DiscoveredModelItem) => {
    setSelectedModels((prev) => {
      const exists = prev.some((m) => m.id === item.id);
      if (exists) {
        const next = prev.filter((m) => m.id !== item.id);
        if (primaryModelId === item.id) {
          setPrimaryModelId(next[0]?.id ?? "");
        }
        return next;
      }
      const added: CustomProviderModelItem = {
        id: item.id,
        name: item.name,
        contextWindow: item.contextWindow ?? 128000,
        maxTokens: item.maxTokens ?? 16384,
        reasoning: true,
      };
      const next = [...prev, added];
      if (!primaryModelId || !prev.some((m) => m.id === primaryModelId)) {
        setPrimaryModelId(item.id);
      }
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    if (visibleDiscoveredModels.length === 0) return;
    setSelectedModels((prev) => {
      const existingMap = new Map(prev.map((m) => [m.id, m]));
      for (const d of visibleDiscoveredModels) {
        if (!existingMap.has(d.id)) {
          existingMap.set(d.id, {
            id: d.id,
            name: d.name,
            contextWindow: d.contextWindow ?? 128000,
            maxTokens: d.maxTokens ?? 16384,
            reasoning: true,
          });
        }
      }
      const next = [...existingMap.values()];
      if (!primaryModelId && next[0]) {
        setPrimaryModelId(next[0].id);
      }
      return next;
    });
  };

  const handleAddManualModel = () => {
    const raw = manualModelInput.trim();
    if (!raw) return;
    setManualModelInput("");
    setSelectedModels((prev) => {
      if (prev.some((m) => m.id === raw)) return prev;
      const next = [
        ...prev,
        { id: raw, name: raw, contextWindow: 128000, maxTokens: 16384, reasoning: true },
      ];
      if (!primaryModelId) {
        setPrimaryModelId(raw);
      }
      return next;
    });
    if (!primaryModelId) {
      setPrimaryModelId(raw);
    }
  };

  const handleRemoveSelectedModel = (id: string) => {
    setSelectedModels((prev) => {
      const next = prev.filter((m) => m.id !== id);
      if (primaryModelId === id) {
        setPrimaryModelId(next[0]?.id ?? "");
      }
      return next;
    });
  };

  const handleBaseUrlBlur = () => {
    const cleaned = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
    if (cleaned && cleaned !== cpBaseUrl) {
      setCpBaseUrl(cleaned);
    }
    const inferred = inferApiFromBaseUrl(cpBaseUrl);
    if (inferred && inferred !== cpApi) {
      setCpApi(inferred);
      setInferredProtocolTip(`已根据地址特征自动切换协议为 ${inferred}`);
    } else {
      setInferredProtocolTip(null);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setTestResult(null);
    try {
      const cleanedUrl = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
      const fallbackModel =
        primaryModelId || selectedModels[0]?.id || manualModelInput.trim() || undefined;
      const res = await window.qaDesktop.testProviderConnection({
        providerId: !cpClearKey && editingExistingId ? editingExistingId : undefined,
        baseUrl: cleanedUrl,
        apiKey: cpApiKey.trim() || undefined,
        api: cpApi,
        headers: parseHeadersText(cpHeadersText),
        modelId: fallbackModel,
      });
      setTestResult(res);
    } finally {
      setTestingConn(false);
    }
  };

  const handleSaveCustomEndpoint = async () => {
    const finalId = (editingExistingId ?? cpId).trim();
    const cleanedUrl = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
    let finalModels = [...selectedModels];
    if (finalModels.length === 0 && manualModelInput.trim()) {
      const mId = manualModelInput.trim();
      finalModels = [
        { id: mId, name: mId, contextWindow: 128000, maxTokens: 16384, reasoning: true },
      ];
    }
    if (!finalId || !cleanedUrl || finalModels.length === 0) return;

    const chosenPrimary =
      primaryModelId && finalModels.some((m) => m.id === primaryModelId)
        ? primaryModelId
        : finalModels[0].id;

    setSavingCustom(true);
    try {
      await onSaveCustomProvider({
        providerId: finalId,
        displayName: cpName.trim() || finalId,
        baseUrl: cleanedUrl,
        apiKey: cpApiKey.trim(),
        clearApiKey: cpClearKey || undefined,
        modelId: chosenPrimary,
        contextWindow:
          finalModels.find((m) => m.id === chosenPrimary)?.contextWindow ?? 128000,
        presetId: cpPresetId,
        api: cpApi,
        models: finalModels,
        headers: parseHeadersText(cpHeadersText),
      });
      setEditingExistingId(finalId);
      setRailSelection(finalId);
      setCpApiKey("");
      setCpClearKey(false);
      setSavedNotice(
        `已保存 ${cpName.trim() || finalId}（共启用 ${finalModels.length} 个模型，默认激活 ${chosenPrimary}）`
      );
    } finally {
      setSavingCustom(false);
    }
  };

  const activeProviderInfo = catalog.providers.find((p) => p.providerId === railSelection);

  const filteredProviderModels = useMemo(() => {
    const q = modelFilter.trim().toLowerCase();
    return catalog.models.filter(
      (m) =>
        m.provider === railSelection &&
        (!q || m.modelId.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
    );
  }, [catalog.models, railSelection, modelFilter]);

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog-card studio-wide" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>Provider Studio — 模型服务预设、多协议自动拉取与 Skill 生态</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="studio-split-body">
          {/* 左侧分类导轨 (Left Rail) */}
          <nav className="studio-left-rail">
            <button
              type="button"
              className={`studio-add-service-btn ${
                railSelection === "__add_service__" ? "active" : ""
              }`}
              onClick={() => {
                setRailSelection("__add_service__");
                setServiceStage("chooser");
                setEditingExistingId(null);
                setSavedNotice(null);
                setTestResult(null);
              }}
            >
              <Plus size={13.5} />
              <span>添加模型服务</span>
            </button>

            {readyProviders.length > 0 && (
              <>
                <div className="studio-rail-group-label" style={{ marginTop: 6 }}>
                  已就绪供应商 ({readyProviders.length})
                </div>
                {readyProviders.map((p) => {
                  const cp = customMap.get(p.providerId);
                  const displayTitle = cp?.displayName || p.providerId;
                  return (
                    <button
                      key={p.providerId}
                      type="button"
                      className={`studio-rail-item ${
                        railSelection === p.providerId ? "active" : ""
                      }`}
                      onClick={() => {
                        setRailSelection(p.providerId);
                        if (cp) {
                          loadCustomIntoEditor(cp);
                        }
                        setSavedNotice(null);
                        setModelFilter("");
                      }}
                    >
                      <span className="studio-rail-item-title">{displayTitle}</span>
                      <span className="badge-pill pass">{p.modelCount || "就绪"}</span>
                    </button>
                  );
                })}
              </>
            )}

            {unconfiguredBuiltinProviders.length > 0 && (
              <>
                <div className="studio-rail-group-label" style={{ marginTop: 8 }}>
                  内置待配置 ({unconfiguredBuiltinProviders.length})
                </div>
                {unconfiguredBuiltinProviders.map((p) => (
                  <button
                    key={p.providerId}
                    type="button"
                    className={`studio-rail-item ${
                      railSelection === p.providerId ? "active" : ""
                    }`}
                    onClick={() => {
                      setRailSelection(p.providerId);
                      setEditingExistingId(null);
                      setSavedNotice(null);
                      setModelFilter("");
                    }}
                  >
                    <span className="studio-rail-item-title">{p.providerId}</span>
                    <span className="badge-pill">{p.modelCount}</span>
                  </button>
                ))}
              </>
            )}

            <div className="studio-rail-group-label" style={{ marginTop: 8 }}>
              扩展与浏览器
            </div>
            <button
              type="button"
              className={`studio-rail-item ${isEcosystemPane ? "active" : ""}`}
              onClick={() => {
                setRailSelection("__ecosystem__");
                setEditingExistingId(null);
                setSavedNotice(null);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <PackagePlus size={12.5} /> Skills 与浏览器
              </span>
              <span className="badge-pill">{skills.length}</span>
            </button>
          </nav>

          {/* 右侧详情面板 */}
          <section className="studio-right-pane">
            {/* 1. 可搜索预设服务瓷砖网格 (ServiceChooser) */}
            {isServiceChooserView && (
              <>
                <div className="studio-pane-head">
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>选择模型服务预设或自定义网关</div>
                    <div className="form-hint">
                      内置常用国内外模型服务官方地址与协议，填入 API Key 即可自动拉取 `/models` 多模型列表
                    </div>
                  </div>
                  <div className="studio-inline-search">
                    <Search size={13} style={{ color: "var(--ds-text-faint)" }} />
                    <input
                      type="text"
                      placeholder="搜索 DeepSeek / 百炼 / 智谱 / Kimi / Ollama…"
                      value={presetQuery}
                      onChange={(e) => setPresetQuery(e.target.value)}
                    />
                  </div>
                </div>

                <div className="preset-tiles-grid">
                  {filteredPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`preset-service-tile ${preset.isCustom ? "custom-entry" : ""}`}
                      onClick={() => startPresetCreation(preset)}
                    >
                      <div className="preset-tile-top">
                        <span className="preset-tile-title">
                          {preset.isCustom ? `+ ${preset.label}` : preset.label}
                        </span>
                        <span
                          className={`badge-pill ${preset.isCustom ? "brand" : ""}`}
                          style={{ fontSize: 10.5 }}
                        >
                          {preset.protocolBadge}
                        </span>
                      </div>
                      <div className="preset-tile-sub">{preset.subtitle}</div>
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* 2. 预设 / 自定义多协议多模型配置与双栏选模面板 */}
            {isCustomEditorView && (
              <>
                <div className="studio-editor-topbar">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    {!editingExistingId && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ height: 28, padding: "0 9px" }}
                        onClick={() => setServiceStage("chooser")}
                      >
                        <ArrowLeft size={12.5} /> 更换预设
                      </button>
                    )}
                    <span className="badge-pill brand">
                      {activePreset && !activePreset.isCustom
                        ? activePreset.label
                        : cpName || cpId}
                    </span>
                    <span className="form-hint" style={{ fontFamily: "var(--font-mono)" }}>
                      {cpApi}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 7, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={testingConn || !cpBaseUrl.trim()}
                      onClick={() => void handleTestConnection()}
                    >
                      {testingConn ? (
                        <Loader2 size={12.5} />
                      ) : (
                        <PlugZap size={12.5} />
                      )}
                      <span>测试连接</span>
                    </button>

                    {editingExistingId && (
                      <button
                        type="button"
                        className="btn-secondary danger-outline"
                        onClick={async () => {
                          const target = editingExistingId;
                          await onDeleteCustomProvider(target);
                          setEditingExistingId(null);
                          setRailSelection("__add_service__");
                          setServiceStage("chooser");
                        }}
                      >
                        <Trash2 size={12.5} /> 删除端点
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn-primary"
                      disabled={
                        savingCustom ||
                        !(editingExistingId ?? cpId).trim() ||
                        !cpBaseUrl.trim() ||
                        (selectedModels.length === 0 && !manualModelInput.trim())
                      }
                      onClick={() => void handleSaveCustomEndpoint()}
                    >
                      <Check size={13} />
                      <span>
                        保存并启用
                        {selectedModels.length > 0 ? ` (${selectedModels.length})` : ""}
                      </span>
                    </button>
                  </div>
                </div>

                {testResult && (
                  <div
                    className={`studio-status-banner ${testResult.ok ? "ok" : "fail"}`}
                  >
                    <span>
                      {testResult.ok ? "✓" : "⚠️"} {testResult.message}
                    </span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
                      {testResult.latencyMs}ms
                    </span>
                  </div>
                )}

                {savedNotice && (
                  <div className="studio-status-banner ok">
                    <span>✓ {savedNotice}</span>
                  </div>
                )}

                {/* 连接参数区：预设精简模式 vs 自定义完整模式 */}
                {activePreset && !activePreset.isCustom ? (
                  <div className="studio-conn-box">
                    <div className="form-field">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <label className="form-label">
                          <KeyRound
                            size={12}
                            style={{ verticalAlign: "middle", marginRight: 4 }}
                          />
                          API Key {activePreset.keyOptional ? "（本地免密可留空）" : ""}
                        </label>
                        {editingExistingHasKey && !cpClearKey && (
                          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span className="badge-pill pass">已存密钥</span>
                            <button
                              type="button"
                              className="studio-text-link"
                              onClick={() => {
                                setCpClearKey(true);
                                setCpApiKey("");
                              }}
                            >
                              清空已存密钥
                            </button>
                          </span>
                        )}
                      </div>
                      <input
                        ref={presetKeyInputRef}
                        type="password"
                        className="form-input"
                        placeholder={
                          editingExistingHasKey && !cpClearKey
                            ? "已保存密钥（留空保持不变，输入新值则覆盖）"
                            : activePreset.keyPlaceholder || "sk-..."
                        }
                        value={cpApiKey}
                        onChange={(e) => {
                          setCpApiKey(e.target.value);
                          if (e.target.value.trim()) setCpClearKey(false);
                        }}
                      />
                    </div>

                    <button
                      type="button"
                      className="studio-advanced-toggle"
                      onClick={() => setCpAdvancedOpen((v) => !v)}
                    >
                      {cpAdvancedOpen ? (
                        <ChevronDown size={13} />
                      ) : (
                        <ChevronRight size={13} />
                      )}
                      <span>
                        高级设置（Base URL: {cpBaseUrl || "未填"} · 协议: {cpApi}）
                      </span>
                    </button>

                    {cpAdvancedOpen && (
                      <div className="studio-advanced-grid">
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                          <div className="form-field">
                            <label className="form-label">显示名称</label>
                            <input
                              className="form-input"
                              value={cpName}
                              onChange={(e) => setCpName(e.target.value)}
                            />
                          </div>
                          <div className="form-field">
                            <label className="form-label">Provider ID</label>
                            <input
                              className="form-input"
                              disabled={Boolean(editingExistingId)}
                              value={cpId}
                              onChange={(e) => setCpId(e.target.value)}
                            />
                          </div>
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr", gap: 10 }}>
                          <div className="form-field">
                            <label className="form-label">Base URL（支持替换为企业反代地址）</label>
                            <input
                              className="form-input"
                              value={cpBaseUrl}
                              onChange={(e) => setCpBaseUrl(e.target.value)}
                              onBlur={handleBaseUrlBlur}
                            />
                          </div>
                          <div className="form-field">
                            <label className="form-label">接口协议 (API Style)</label>
                            <select
                              className="form-input"
                              value={cpApi}
                              onChange={(e) => setCpApi(e.target.value as CustomProviderApi)}
                            >
                              {CUSTOM_API_STYLE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="form-field">
                          <label className="form-label">
                            自定义请求头 Headers（可选，每行 `Header-Name: value`）
                          </label>
                          <textarea
                            className="form-textarea"
                            style={{ minHeight: 48 }}
                            placeholder="例如 X-Custom-Gateway: internal"
                            value={cpHeadersText}
                            onChange={(e) => setCpHeadersText(e.target.value)}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="studio-conn-box">
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <div className="form-field">
                        <label className="form-label">显示名称 *</label>
                        <input
                          className="form-input"
                          placeholder="例如 团队 Claude 网关 / 本地 vLLM"
                          value={cpName}
                          onChange={(e) => setCpName(e.target.value)}
                        />
                      </div>
                      <div className="form-field">
                        <label className="form-label">Provider ID *</label>
                        <input
                          className="form-input"
                          disabled={Boolean(editingExistingId)}
                          value={cpId}
                          onChange={(e) => setCpId(e.target.value)}
                        />
                      </div>
                    </div>

                    <div className="form-field">
                      <label className="form-label">
                        Base URL *（粘贴含 `/chat/completions` 或 `/v1/messages` 失焦自动裁齐）
                      </label>
                      <input
                        ref={presetKeyInputRef}
                        className="form-input"
                        placeholder="例如 https://api.example.com/v1 或 http://127.0.0.1:11434/v1"
                        value={cpBaseUrl}
                        onChange={(e) => setCpBaseUrl(e.target.value)}
                        onBlur={handleBaseUrlBlur}
                      />
                      {inferredProtocolTip && (
                        <div className="form-hint" style={{ color: "var(--ds-accent)" }}>
                          ✨ {inferredProtocolTip}
                        </div>
                      )}
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <div className="form-field">
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                          }}
                        >
                          <label className="form-label">API Key（本地 Ollama/vLLM 可留空）</label>
                          {editingExistingHasKey && !cpClearKey && (
                            <button
                              type="button"
                              className="studio-text-link"
                              onClick={() => {
                                setCpClearKey(true);
                                setCpApiKey("");
                              }}
                            >
                              清空已存密钥
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          className="form-input"
                          placeholder={
                            editingExistingHasKey && !cpClearKey
                              ? "已保存密钥（留空保持不变）"
                              : "sk-...（免密端点留空即可）"
                          }
                          value={cpApiKey}
                          onChange={(e) => {
                            setCpApiKey(e.target.value);
                            if (e.target.value.trim()) setCpClearKey(false);
                          }}
                        />
                      </div>

                      <div className="form-field">
                        <label className="form-label">接口协议 (API Style)</label>
                        <select
                          className="form-input"
                          value={cpApi}
                          onChange={(e) => setCpApi(e.target.value as CustomProviderApi)}
                        >
                          {CUSTOM_API_STYLE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="studio-advanced-toggle"
                      onClick={() => setCpHeadersText((prev) => (prev ? prev : " "))}
                      style={{ display: cpHeadersText ? "none" : "inline-flex" }}
                    >
                      <Plus size={12} /> 添加自定义请求头 (Headers)
                    </button>

                    {cpHeadersText !== "" && (
                      <div className="form-field">
                        <label className="form-label">
                          自定义请求头 Headers（每行 `Header-Name: value`）
                        </label>
                        <textarea
                          className="form-textarea"
                          style={{ minHeight: 46 }}
                          placeholder="例如 X-Api-Tenant: qa-team"
                          value={cpHeadersText === " " ? "" : cpHeadersText}
                          onChange={(e) => setCpHeadersText(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* 双栏模型选择器 (ModelSelectionPanes) */}
                <div className="dual-model-panes">
                  {/* 左栏：远程 /models 自动拉取列表 */}
                  <div className="dual-model-col">
                    <div className="dual-model-col-head">
                      <span className="form-label">
                        服务端返回模型 ({discoveredModels.length})
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        {visibleDiscoveredModels.length > 0 && (
                          <button
                            type="button"
                            className="studio-text-link"
                            onClick={handleSelectAllVisible}
                          >
                            全选可见
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ height: 24, padding: "0 8px", fontSize: 11.2 }}
                          disabled={discoverLoading}
                          onClick={() => void triggerDiscoverModels()}
                        >
                          <RefreshCw size={11} />
                          <span>{discoverLoading ? "拉取中…" : "拉取 /models"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="dual-model-filter-bar">
                      <Search size={12} style={{ color: "var(--ds-text-faint)" }} />
                      <input
                        type="text"
                        placeholder="过滤远程模型 ID…"
                        value={discoverFilter}
                        onChange={(e) => setDiscoverFilter(e.target.value)}
                      />
                    </div>

                    {discoverStatus && (
                      <div
                        className={`dual-model-status-hint ${
                          discoverStatus.ok ? "ok" : "muted"
                        }`}
                      >
                        {discoverStatus.message}
                      </div>
                    )}

                    <div className="dual-model-scroll-list">
                      {visibleDiscoveredModels.length === 0 ? (
                        <div className="form-hint" style={{ padding: 12, lineHeight: 1.5 }}>
                          {discoverLoading
                            ? "正在向端点请求可用模型列表…"
                            : "填入 Base URL 与 API Key 后将自动拉取 `/models`；若网关未开放列表接口，可直接在右栏下方手动输入 Model ID 添加。"}
                        </div>
                      ) : (
                        visibleDiscoveredModels.map((item) => {
                          const checked = selectedIdSet.has(item.id);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              className={`model-check-row ${checked ? "selected" : ""}`}
                              onClick={() => toggleDiscoveredModel(item)}
                            >
                              <span
                                style={{
                                  fontFamily: "var(--font-mono)",
                                  fontSize: 11.8,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {item.id}
                              </span>
                              <span
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexShrink: 0,
                                }}
                              >
                                {item.contextWindow && (
                                  <span className="form-hint">
                                    {formatCtxBadge(item.contextWindow)}
                                  </span>
                                )}
                                {checked && (
                                  <Check size={13} style={{ color: "var(--ds-accent)" }} />
                                )}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* 右栏：已启用模型 + 手动输入追加 */}
                  <div className="dual-model-col">
                    <div className="dual-model-col-head">
                      <span className="form-label">
                        已启用模型 ({selectedModels.length})
                      </span>
                      <span className="form-hint">点击模型设为默认激活</span>
                    </div>

                    <div className="dual-model-scroll-list">
                      {selectedModels.length === 0 ? (
                        <div className="form-hint" style={{ padding: 12, lineHeight: 1.5 }}>
                          从左栏点击勾选模型，或在下方手动输入 Model ID 添加。
                        </div>
                      ) : (
                        selectedModels.map((m) => {
                          const isPrimary = primaryModelId === m.id;
                          return (
                            <div
                              key={m.id}
                              className={`model-check-row ${isPrimary ? "selected" : ""}`}
                              onClick={() => setPrimaryModelId(m.id)}
                            >
                              <span
                                style={{
                                  fontFamily: "var(--font-mono)",
                                  fontSize: 11.8,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {m.id}
                              </span>
                              <span
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 6,
                                  flexShrink: 0,
                                }}
                              >
                                {isPrimary && (
                                  <span className="badge-pill brand" style={{ fontSize: 10 }}>
                                    默认
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="icon-btn"
                                  style={{ width: 20, height: 20 }}
                                  title="移除该模型"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRemoveSelectedModel(m.id);
                                  }}
                                >
                                  <X size={12} />
                                </button>
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>

                    <div className="dual-model-manual-bar">
                      <input
                        type="text"
                        className="form-input"
                        style={{ flex: 1, height: 29, fontSize: 12 }}
                        placeholder={
                          activePreset?.placeholderModelId
                            ? `手动输入如 ${activePreset.placeholderModelId}`
                            : "手动输入 Model ID（如 deepseek-chat / ep-xxx）"
                        }
                        value={manualModelInput}
                        onChange={(e) => setManualModelInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddManualModel();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ height: 29, padding: "0 10px" }}
                        disabled={!manualModelInput.trim()}
                        onClick={handleAddManualModel}
                      >
                        <Plus size={12.5} /> 添加
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* 3. 内置模型供应商凭证与列表面板 */}
            {isBuiltinProviderPane && (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>{railSelection}</div>
                    <div className="form-hint">
                      凭证状态：
                      {activeProviderInfo?.configured
                        ? `已就绪 (${activeProviderInfo.source ?? "stored"})`
                        : "尚未配置 API Key"}
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="form-label">推理强度:</span>
                    <select
                      className="form-input"
                      style={{ height: 29, width: 106 }}
                      value={thinkingLevel}
                      onChange={(e) => setThinkingLevel(e.target.value as QaThinkingLevel)}
                    >
                      <option value="off">Off</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                    </select>
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">
                    <KeyRound size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
                    官方 API Key 掩码输入（直写本地隔离 auth.json，如需自定义代理地址请点击左上角「+ 添加模型服务」）
                  </label>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input
                      type="password"
                      className="form-input"
                      style={{ flex: 1 }}
                      placeholder={`输入 ${railSelection} API Key…`}
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        await onSaveApiKey(railSelection, apiKeyInput);
                        setApiKeyInput("");
                        setSavedNotice(`已更新 ${railSelection} 的 API Key`);
                      }}
                    >
                      保存凭证
                    </button>
                  </div>
                </div>

                <div className="form-field">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <label className="form-label">
                      选择并激活内置目录模型 ({filteredProviderModels.length})
                    </label>
                    <input
                      className="form-input"
                      style={{ height: 26, width: 180, fontSize: 11.8 }}
                      placeholder="搜索模型 ID…"
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                    />
                  </div>

                  <div className="model-check-list" style={{ maxHeight: 260 }}>
                    {filteredProviderModels.length === 0 ? (
                      <div className="form-hint" style={{ padding: 10 }}>
                        暂无匹配的模型条目
                      </div>
                    ) : (
                      filteredProviderModels.map((m) => {
                        const isSelected =
                          catalog.selectedProvider === m.provider &&
                          catalog.selectedModelId === m.modelId;
                        return (
                          <button
                            key={m.modelId}
                            type="button"
                            className={`model-check-row ${isSelected ? "selected" : ""}`}
                            onClick={async () => {
                              await onSelectModel(m.provider, m.modelId, thinkingLevel);
                              setSavedNotice(`已切换至 ${m.provider}/${m.modelId}`);
                            }}
                          >
                            <span style={{ fontFamily: "var(--font-mono)" }}>{m.modelId}</span>
                            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              {m.reasoning && (
                                <Sparkles size={11} style={{ color: "var(--ds-accent)" }} />
                              )}
                              <span className="form-hint">
                                {formatCtxBadge(m.contextWindow)} ctx
                              </span>
                              {isSelected && (
                                <Check size={13.5} style={{ color: "var(--ds-accent)" }} />
                              )}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                {savedNotice && (
                  <div style={{ fontSize: 12, color: "var(--ds-status-pass)" }}>
                    ✓ {savedNotice}
                  </div>
                )}
              </>
            )}

            {/* 4. 社区 QA Skills 与浏览器通道 */}
            {isEcosystemPane && (
              <>
                <div style={{ fontWeight: 600, fontSize: 15 }}>社区 QA Skills 与浏览器通道</div>

                <div className="form-field">
                  <label className="form-label">
                    受控浏览器通道优先级（Windows 推荐复用系统 Edge / Chrome）
                  </label>
                  <select
                    className="form-input"
                    value={browserChannel}
                    onChange={(e) =>
                      setBrowserChannel(
                        e.target.value as "auto" | "msedge" | "chrome" | "chromium"
                      )
                    }
                  >
                    <option value="auto">自动检测 (优先本机 Edge / Chrome 免下载)</option>
                    <option value="msedge">Microsoft Edge (msedge)</option>
                    <option value="chrome">Google Chrome (chrome)</option>
                    <option value="chromium">Playwright Chromium</option>
                  </select>
                </div>

                <div className="form-field">
                  <label className="form-label">外部本地 Skill 目录（每行一个路径）</label>
                  <textarea
                    className="form-textarea"
                    placeholder="例如 D:\qa-skills 或 /path/to/skills"
                    value={skillPathsText}
                    onChange={(e) => setSkillPathsText(e.target.value)}
                  />
                </div>

                <div className="form-field">
                  <label className="form-label">
                    社区 pi-package 包源（每行一个，如 npm:@assertrx/dino）
                  </label>
                  <textarea
                    className="form-textarea"
                    placeholder="例如 npm:@assertrx/dino"
                    value={packagesText}
                    onChange={(e) => setPackagesText(e.target.value)}
                  />
                </div>

                <div>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={async () => {
                      await onSaveEcosystem({
                        communitySkillPaths: skillPathsText
                          .split(/\r?\n/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                        communityPackages: packagesText
                          .split(/\r?\n/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                        preferredBrowserChannel: browserChannel,
                      });
                      setSavedNotice("已重载 DefaultResourceLoader 技能目录");
                    }}
                  >
                    保存并热重载 Skills
                  </button>
                </div>

                {savedNotice && (
                  <div style={{ fontSize: 12, color: "var(--ds-status-pass)" }}>
                    ✓ {savedNotice}
                  </div>
                )}

                <div className="form-field">
                  <label className="form-label">当前已发现的按需 Skills ({skills.length})</label>
                  <div className="model-check-list">
                    {skills.map((s) => (
                      <div key={s.filePath} style={{ padding: "6px 8px" }}>
                        <div
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontWeight: 600,
                            fontSize: 12,
                          }}
                        >
                          /{s.name}
                        </div>
                        <div className="form-hint">{s.description}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            完成关闭
          </button>
        </div>
      </div>
    </div>
  );
};
