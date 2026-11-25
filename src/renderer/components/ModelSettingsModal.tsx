import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  PackagePlus,
  PlugZap,
  Plus,
  RotateCw,
  Search,
  SlidersHorizontal,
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
  formatCleanEndpoint,
  inferApiFromBaseUrl,
  normalizeProviderBaseUrl,
  pickRecommendedModels,
  PROVIDER_PRESETS,
  resolveServiceMonogram,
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
    return `${m.toFixed(1)}M`;
  }
  return `${Math.round(ctx / 1000)}k`;
}

function isValidHttpUrl(raw: string): boolean {
  const clean = raw.trim();
  return /^https?:\/\/[^/\s]+/i.test(clean);
}

const ServiceMonogram: React.FC<{
  monogram: string;
  size?: 22 | 24 | 28;
  isCustom?: boolean;
}> = ({ monogram, size = 28, isCustom = false }) => (
  <span
    className={`service-monogram size-${size} ${isCustom ? "custom" : ""}`}
    aria-hidden="true"
  >
    {monogram}
  </span>
);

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
  onSaveCustomProvider,
  onDeleteCustomProvider,
  onSaveEcosystem,
}) => {
  const initialRail = useMemo(() => {
    if (
      catalog.selectedProvider &&
      catalog.customProviders.some((c) => c.providerId === catalog.selectedProvider)
    ) {
      return catalog.selectedProvider;
    }
    if (catalog.customProviders[0]) {
      return catalog.customProviders[0].providerId;
    }
    return "__add_service__";
  }, [catalog.customProviders, catalog.selectedProvider]);

  const [railSelection, setRailSelection] = useState<string>(initialRail);
  const [serviceStage, setServiceStage] = useState<"chooser" | "editor">(
    initialRail === "__add_service__" ? "chooser" : "editor"
  );
  const [changingPresetFromEditor, setChangingPresetFromEditor] = useState<boolean>(false);
  const [presetQuery, setPresetQuery] = useState("");
  const [thinkingLevel, setThinkingLevel] = useState<QaThinkingLevel>(catalog.thinkingLevel);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Unified AI Service Editor state
  const [editingExistingId, setEditingExistingId] = useState<string | null>(null);
  const [cpPresetId, setCpPresetId] = useState<string>("custom");
  const [cpId, setCpId] = useState<string>("custom-endpoint");
  const [cpName, setCpName] = useState<string>("自定义端点");
  const [cpBaseUrl, setCpBaseUrl] = useState<string>("");
  const [cpApi, setCpApi] = useState<CustomProviderApi>("openai-completions");
  const [cpApiKey, setCpApiKey] = useState<string>("");
  const [cpClearKey, setCpClearKey] = useState<boolean>(false);
  const [cpHeadersText, setCpHeadersText] = useState<string>("");
  const [cpAdvancedOpen, setCpAdvancedOpen] = useState<boolean>(false);
  const [inferredProtocolTip, setInferredProtocolTip] = useState<string | null>(null);

  // Dual-column model selector state
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModelItem[]>([]);
  const [discoverFilter, setDiscoverFilter] = useState<string>("");
  const [discoverLoading, setDiscoverLoading] = useState<boolean>(false);
  const [discoverStatus, setDiscoverStatus] = useState<{
    ok: boolean;
    source?: "live" | "catalog";
    message: string;
  } | null>(null);

  const [selectedModels, setSelectedModels] = useState<CustomProviderModelItem[]>([]);
  const [selectedFilter, setSelectedFilter] = useState<string>("");
  const [primaryModelId, setPrimaryModelId] = useState<string>("");
  const [manualModelInput, setManualModelInput] = useState<string>("");
  const [autoRecommendedNotice, setAutoRecommendedNotice] = useState<boolean>(false);

  const [testingConn, setTestingConn] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null);
  const [savingCustom, setSavingCustom] = useState<boolean>(false);

  const primaryFocusInputRef = useRef<HTMLInputElement | null>(null);
  const discoverSeqRef = useRef(0);
  const userTouchedModelsRef = useRef(false);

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

  const loadCustomIntoEditor = useCallback((cp: CustomProviderConfig) => {
    discoverSeqRef.current += 1;
    userTouchedModelsRef.current = true;
    setAutoRecommendedNotice(false);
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
    setCpAdvancedOpen(false);
    setInferredProtocolTip(null);

    const normalizedList: CustomProviderModelItem[] =
      cp.models && cp.models.length > 0
        ? cp.models.map((m) => ({ ...m }))
        : cp.modelId
          ? [{ id: cp.modelId, name: cp.modelId, contextWindow: cp.contextWindow ?? 128000 }]
          : [];
    setSelectedModels(normalizedList);
    setSelectedFilter("");
    setPrimaryModelId(cp.modelId || normalizedList[0]?.id || "");
    setManualModelInput("");
    setDiscoveredModels([]);
    setDiscoverFilter("");
    setDiscoverStatus(null);
    setTestResult(null);
    setSavedNotice(null);
  }, []);

  useEffect(() => {
    const existingCp = customMap.get(railSelection);
    if (existingCp && editingExistingId !== existingCp.providerId) {
      loadCustomIntoEditor(existingCp);
      setServiceStage("editor");
    }
  }, [customMap, editingExistingId, loadCustomIntoEditor, railSelection]);

  const buildUniqueProviderId = (baseId: string): string => {
    const clean =
      baseId
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, "-")
        .replace(/^-+|-+$/g, "") || "custom-endpoint";
    if (!customMap.has(clean)) return clean;
    let n = 2;
    while (customMap.has(`${clean}-${n}`)) {
      n += 1;
    }
    return `${clean}-${n}`;
  };

  const handleChoosePresetTile = (preset: ProviderPresetItem) => {
    discoverSeqRef.current += 1;
    setPresetQuery("");
    setTestResult(null);
    setSavedNotice(null);
    setInferredProtocolTip(null);

    if (changingPresetFromEditor && editingExistingId) {
      // Switching preset template while editing an existing service
      setCpPresetId(preset.id);
      if (!preset.isCustom) {
        setCpName(preset.label);
        setCpBaseUrl(preset.defaultBaseUrl);
      }
      setCpApi(preset.defaultApi);
      setCpAdvancedOpen(false);
      setDiscoveredModels([]);
      setDiscoverStatus(null);
      setChangingPresetFromEditor(false);
      setRailSelection(editingExistingId);
      setServiceStage("editor");
      return;
    }

    // Fresh service creation
    userTouchedModelsRef.current = false;
    setAutoRecommendedNotice(false);
    setChangingPresetFromEditor(false);
    const uniqueId = buildUniqueProviderId(preset.defaultProviderId);
    setEditingExistingId(null);
    setCpPresetId(preset.id);
    setCpId(uniqueId);
    setCpName(preset.isCustom ? "" : preset.label);
    setCpBaseUrl(preset.defaultBaseUrl);
    setCpApi(preset.defaultApi);
    setCpApiKey("");
    setCpClearKey(false);
    setCpHeadersText("");
    setCpAdvancedOpen(false);

    setSelectedModels([]);
    setSelectedFilter("");
    setPrimaryModelId("");
    setManualModelInput("");
    setDiscoveredModels([]);
    setDiscoverFilter("");
    setDiscoverStatus(null);
    setRailSelection("__add_service__");
    setServiceStage("editor");

    requestAnimationFrame(() => {
      primaryFocusInputRef.current?.focus();
    });
  };

  const activePreset = findProviderPreset(cpPresetId);
  const isCustomPresetMode = !activePreset || Boolean(activePreset.isCustom) || cpPresetId === "custom";
  const isEcosystemPane = railSelection === "__ecosystem__";
  const isServiceChooserView =
    !isEcosystemPane && railSelection === "__add_service__" && serviceStage === "chooser";
  const isCustomEditorView = !isEcosystemPane && !isServiceChooserView;

  const editingExistingConfig = editingExistingId
    ? customMap.get(editingExistingId)
    : undefined;
  const editingExistingHasKey = Boolean(editingExistingConfig?.apiKey?.trim());
  const editingExistingHasInheritedAuth = Boolean(editingExistingId && !cpClearKey);

  const hasUsableAuthForAutoFetch =
    Boolean(cpApiKey.trim()) ||
    (editingExistingHasKey && !cpClearKey) ||
    editingExistingHasInheritedAuth ||
    Boolean(activePreset?.keyOptional);

  const triggerDiscoverModels = useCallback(
    async (opts?: { autoTriggered?: boolean }) => {
      const normalizedUrl = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
      if (!normalizedUrl || !isValidHttpUrl(normalizedUrl)) {
        if (!opts?.autoTriggered) {
          setDiscoverStatus({
            ok: false,
            message: "填写有效地址（http:// 或 https://）即可获取模型列表。",
          });
        }
        return;
      }

      // Named presets never fire pointless 401 requests before an API key is provided
      if (!isCustomPresetMode && !hasUsableAuthForAutoFetch) {
        if (!opts?.autoTriggered) {
          setDiscoverStatus({
            ok: false,
            message: "请先输入 API 密钥后再获取模型列表。",
          });
        }
        return;
      }

      const seq = ++discoverSeqRef.current;
      setDiscoverLoading(true);
      try {
        const res = await window.qaDesktop.discoverProviderModels({
          providerId: !cpClearKey && editingExistingId ? editingExistingId : undefined,
          presetId: cpPresetId,
          baseUrl: normalizedUrl,
          apiKey: cpApiKey.trim() || undefined,
          api: cpApi,
          headers: parseHeadersText(cpHeadersText),
        });
        if (seq !== discoverSeqRef.current) return;

        setDiscoveredModels(res.models);
        setDiscoverStatus({
          ok: res.ok,
          source: res.source,
          message:
            res.message ||
            (res.ok ? `已获取 ${res.models.length} 个模型` : "未能获取模型列表"),
        });

        // Auto-select recommended chat models on first discovery when adding a new service
        if (
          res.ok &&
          res.models.length > 0 &&
          !editingExistingId &&
          !userTouchedModelsRef.current
        ) {
          const recommended = pickRecommendedModels(res.models);
          if (recommended.length > 0) {
            const mapped: CustomProviderModelItem[] = recommended.map((m) => ({
              id: m.id,
              name: m.name,
              contextWindow: m.contextWindow ?? 128000,
              maxTokens: m.maxTokens ?? 16384,
              reasoning: true,
            }));
            setSelectedModels(mapped);
            setPrimaryModelId(mapped[0].id);
            setAutoRecommendedNotice(true);
          }
        }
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
      cpApi,
      cpApiKey,
      cpBaseUrl,
      cpClearKey,
      cpHeadersText,
      cpPresetId,
      editingExistingId,
      hasUsableAuthForAutoFetch,
      isCustomPresetMode,
    ]
  );

  // Debounced auto-fetch `/models` when ready
  useEffect(() => {
    if (!isCustomEditorView) return;
    const normalizedUrl = normalizeProviderBaseUrl(cpBaseUrl, cpApi);
    if (!normalizedUrl || !isValidHttpUrl(normalizedUrl)) return;
    if (!isCustomPresetMode && !hasUsableAuthForAutoFetch) return;

    const timer = setTimeout(() => {
      void triggerDiscoverModels({ autoTriggered: true });
    }, 420);
    return () => clearTimeout(timer);
  }, [
    cpApi,
    cpApiKey,
    cpBaseUrl,
    cpClearKey,
    cpPresetId,
    editingExistingId,
    hasUsableAuthForAutoFetch,
    isCustomEditorView,
    isCustomPresetMode,
    triggerDiscoverModels,
  ]);

  const filteredPresets = useMemo(() => {
    const q = presetQuery.trim().toLowerCase();
    if (!q) return PROVIDER_PRESETS;
    return PROVIDER_PRESETS.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.cleanEndpoint.toLowerCase().includes(q) ||
        p.defaultProviderId.toLowerCase().includes(q)
    );
  }, [presetQuery]);

  const visibleDiscoveredModels = useMemo(() => {
    const q = discoverFilter.trim().toLowerCase();
    if (!q) return discoveredModels;
    return discoveredModels.filter(
      (m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)
    );
  }, [discoverFilter, discoveredModels]);

  const visibleSelectedModels = useMemo(() => {
    const q = selectedFilter.trim().toLowerCase();
    if (!q) return selectedModels;
    return selectedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.name && m.name.toLowerCase().includes(q))
    );
  }, [selectedFilter, selectedModels]);

  const selectedIdSet = useMemo(
    () => new Set(selectedModels.map((m) => m.id)),
    [selectedModels]
  );

  const allVisibleSelected =
    visibleDiscoveredModels.length > 0 &&
    visibleDiscoveredModels.every((m) => selectedIdSet.has(m.id));

  const handleToggleSelectAllVisible = () => {
    if (visibleDiscoveredModels.length === 0) return;
    userTouchedModelsRef.current = true;
    setAutoRecommendedNotice(false);

    if (allVisibleSelected) {
      const visibleSet = new Set(visibleDiscoveredModels.map((m) => m.id));
      setSelectedModels((prev) => {
        const next = prev.filter((m) => !visibleSet.has(m.id));
        if (!next.some((m) => m.id === primaryModelId)) {
          setPrimaryModelId(next[0]?.id ?? "");
        }
        return next;
      });
    } else {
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
    }
  };

  const toggleDiscoveredModel = (item: DiscoveredModelItem) => {
    userTouchedModelsRef.current = true;
    setAutoRecommendedNotice(false);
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

  const handleAddManualModel = () => {
    const raw = manualModelInput.trim();
    if (!raw) return;
    userTouchedModelsRef.current = true;
    setAutoRecommendedNotice(false);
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
    userTouchedModelsRef.current = true;
    setAutoRecommendedNotice(false);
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
      setInferredProtocolTip(`已自动识别协议为 ${inferred}`);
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
        presetId: cpPresetId,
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

  const handleCancelEditor = () => {
    setTestResult(null);
    setSavedNotice(null);
    if (editingExistingId) {
      const orig = customMap.get(editingExistingId);
      if (orig) {
        loadCustomIntoEditor(orig);
      }
      onClose();
      return;
    }
    setChangingPresetFromEditor(false);
    setServiceStage("chooser");
    setRailSelection("__add_service__");
  };

  const handleCancelChooser = () => {
    if (changingPresetFromEditor) {
      setChangingPresetFromEditor(false);
      if (editingExistingId) {
        setRailSelection(editingExistingId);
      }
      setServiceStage("editor");
      return;
    }
    const fallbackTarget =
      (catalog.selectedProvider && customMap.has(catalog.selectedProvider)
        ? catalog.selectedProvider
        : catalog.customProviders[0]?.providerId) ?? null;
    if (fallbackTarget) {
      setRailSelection(fallbackTarget);
      const cp = customMap.get(fallbackTarget);
      if (cp) loadCustomIntoEditor(cp);
      setServiceStage("editor");
    } else {
      onClose();
    }
  };

  const handleSaveService = async () => {
    const resolvedDisplayName =
      cpName.trim() ||
      (activePreset && !activePreset.isCustom ? activePreset.label : "自定义服务");
    const finalId = editingExistingId
      ? editingExistingId
      : cpId.trim() && cpId !== "custom-endpoint"
        ? cpId.trim()
        : buildUniqueProviderId(cpName.trim() || cpId || "custom-endpoint");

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
        displayName: resolvedDisplayName,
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
      setServiceStage("editor");
      setCpApiKey("");
      setCpClearKey(false);
      setAutoRecommendedNotice(false);
      userTouchedModelsRef.current = true;
      setSavedNotice(
        `已保存「${resolvedDisplayName}」（启用 ${finalModels.length} 个模型，默认模型：${chosenPrimary}）`
      );
    } finally {
      setSavingCustom(false);
    }
  };

  const handleOpenPresetSwitcherFromEditor = () => {
    setChangingPresetFromEditor(true);
    setPresetQuery("");
    setRailSelection("__add_service__");
    setServiceStage("chooser");
  };

  const canCancelChooser =
    changingPresetFromEditor || catalog.customProviders.length > 0;

  const serviceChipLabel = isCustomPresetMode
    ? "自定义端点"
    : activePreset?.label || cpName || cpId;
  const serviceChipEndpoint = isCustomPresetMode
    ? "任意 OpenAI / Anthropic / Gemini 兼容地址"
    : formatCleanEndpoint(cpBaseUrl || activePreset?.defaultBaseUrl || "");
  const serviceChipMonogram = isCustomPresetMode
    ? "+"
    : activePreset?.monogram || resolveServiceMonogram(serviceChipLabel, cpPresetId);

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog-card modal-card settings-studio-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 弹窗顶栏 */}
        <div className="dialog-header">
          <span>模型服务与工作台设置</span>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="form-hint">默认推理强度</span>
              <select
                className="form-input"
                style={{ height: 28, width: 104, fontSize: 12 }}
                value={thinkingLevel}
                onChange={async (e) => {
                  const lv = e.target.value as QaThinkingLevel;
                  setThinkingLevel(lv);
                  const p =
                    catalog.selectedProvider ?? catalog.customProviders[0]?.providerId ?? "";
                  const m =
                    catalog.selectedModelId ?? catalog.customProviders[0]?.modelId ?? "";
                  await onSelectModel(p, m, lv);
                }}
              >
                <option value="off">Off</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <button type="button" className="icon-btn" title="关闭" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="studio-split-body">
          {/* 左导轨极简三段结构 */}
          <nav className="studio-left-rail settings-rail">
            <button
              type="button"
              className={`studio-add-service-btn ${
                isServiceChooserView && !changingPresetFromEditor ? "active" : ""
              }`}
              onClick={() => {
                setChangingPresetFromEditor(false);
                setEditingExistingId(null);
                setRailSelection("__add_service__");
                setServiceStage("chooser");
                setSavedNotice(null);
                setTestResult(null);
              }}
            >
              <Plus size={14} />
              <span>添加模型服务</span>
            </button>

            <div className="settings-rail-middle">
              <div className="studio-rail-group-label">
                已就绪供应商 ({catalog.customProviders.length})
              </div>

              {catalog.customProviders.length === 0 ? (
                <div className="settings-rail-empty">尚未配置模型服务</div>
              ) : (
                catalog.customProviders.map((cp) => {
                  const isActive =
                    !isServiceChooserView &&
                    !isEcosystemPane &&
                    editingExistingId === cp.providerId;
                  const count = cp.models?.length || (cp.modelId ? 1 : 0);
                  const mono = resolveServiceMonogram(
                    cp.displayName || cp.providerId,
                    cp.presetId ?? cp.providerId
                  );
                  return (
                    <button
                      key={cp.providerId}
                      type="button"
                      className={`studio-rail-item ${isActive ? "active" : ""}`}
                      onClick={() => {
                        setChangingPresetFromEditor(false);
                        setRailSelection(cp.providerId);
                        loadCustomIntoEditor(cp);
                        setServiceStage("editor");
                      }}
                    >
                      <span className="studio-rail-item-main">
                        <ServiceMonogram monogram={mono} size={22} />
                        <span className="studio-rail-item-title">
                          {cp.displayName || cp.providerId}
                        </span>
                      </span>
                      <span className="badge-pill">{count}</span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="settings-rail-bottom">
              <div className="studio-rail-group-label">扩展与浏览器</div>
              <button
                type="button"
                className={`studio-rail-item ${isEcosystemPane ? "active" : ""}`}
                onClick={() => {
                  setChangingPresetFromEditor(false);
                  setRailSelection("__ecosystem__");
                  setSavedNotice(null);
                }}
              >
                <span className="studio-rail-item-main">
                  <PackagePlus size={13.5} style={{ flexShrink: 0 }} />
                  <span className="studio-rail-item-title">Skills 与浏览器</span>
                </span>
                <span className="badge-pill">{skills.length}</span>
              </button>
            </div>
          </nav>

          {/* 右侧主区域 */}
          <section
            className={`studio-right-pane ${
              isCustomEditorView ? "editor-fill-layout" : ""
            }`}
          >
            {/* 右侧视图一：「添加 AI 服务」4 列预设瓷砖选择器 */}
            {isServiceChooserView && (
              <>
                <div className="studio-chooser-topbar">
                  <h3 className="studio-view-title">添加 AI 服务</h3>
                  {canCancelChooser && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleCancelChooser}
                    >
                      取消
                    </button>
                  )}
                </div>

                <div className="studio-full-search">
                  <Search size={14} style={{ color: "var(--ds-text-faint)", flexShrink: 0 }} />
                  <input
                    type="text"
                    placeholder="筛选服务"
                    value={presetQuery}
                    onChange={(e) => setPresetQuery(e.target.value)}
                    autoFocus
                  />
                  {presetQuery && (
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 20, height: 20 }}
                      onClick={() => setPresetQuery("")}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <div className="studio-section-kicker">用 API KEY 连接</div>

                <div className="preset-tiles-scroll">
                  <div className="preset-tiles-grid">
                    {filteredPresets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className={`preset-service-tile ${
                          preset.isCustom ? "custom-entry" : ""
                        }`}
                        onClick={() => handleChoosePresetTile(preset)}
                      >
                        <ServiceMonogram
                          monogram={preset.monogram}
                          size={28}
                          isCustom={preset.isCustom}
                        />
                        <span className="preset-tile-meta">
                          <span className="preset-tile-title">{preset.label}</span>
                          <span className="preset-tile-endpoint">
                            {preset.cleanEndpoint}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* 右侧视图二：「添加 / 编辑 AI 服务」表单与双栏模型面板 */}
            {isCustomEditorView && (
              <>
                <div className="studio-editor-topbar">
                  <h3 className="studio-view-title">
                    {editingExistingId ? "编辑 AI 服务" : "添加 AI 服务"}
                  </h3>

                  <div className="studio-editor-actions">
                    <button
                      type="button"
                      className={`btn-secondary ${cpAdvancedOpen ? "active-toggle" : ""}`}
                      onClick={() => setCpAdvancedOpen((v) => !v)}
                    >
                      <SlidersHorizontal size={12.5} />
                      <span>高级设置</span>
                    </button>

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
                        <Trash2 size={12.5} />
                        <span>删除服务</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleCancelEditor}
                    >
                      取消
                    </button>

                    <button
                      type="button"
                      className="btn-primary"
                      disabled={
                        savingCustom ||
                        !cpBaseUrl.trim() ||
                        (!isCustomPresetMode && !hasUsableAuthForAutoFetch) ||
                        (selectedModels.length === 0 && !manualModelInput.trim())
                      }
                      onClick={() => void handleSaveService()}
                    >
                      <span>保存服务</span>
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

                {/* 连接字段区：自适应命名预设 vs 自定义端点 */}
                {!isCustomPresetMode ? (
                  <div className="provider-conn-section">
                    <div className="provider-two-col-row">
                      <div className="form-field">
                        <label className="form-label">服务</label>
                        <div className="provider-service-chip">
                          <span className="provider-service-chip-left">
                            <ServiceMonogram monogram={serviceChipMonogram} size={24} />
                            <span className="provider-service-chip-name">
                              {serviceChipLabel}
                            </span>
                            <span className="provider-service-chip-endpoint">
                              {serviceChipEndpoint}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="provider-chip-change-btn"
                            onClick={handleOpenPresetSwitcherFromEditor}
                          >
                            更换
                          </button>
                        </div>
                      </div>

                      <div className="form-field">
                        <div className="form-label-row">
                          <label className="form-label">API 密钥</label>
                          {((editingExistingHasKey && !cpClearKey) ||
                            cpApiKey.length > 0) && (
                            <button
                              type="button"
                              className="studio-text-link"
                              onClick={() => {
                                setCpApiKey("");
                                if (editingExistingHasKey) {
                                  setCpClearKey(true);
                                }
                              }}
                            >
                              清空
                            </button>
                          )}
                        </div>
                        <input
                          ref={primaryFocusInputRef}
                          type="password"
                          className="form-input"
                          placeholder={
                            editingExistingHasKey && !cpClearKey
                              ? "已保存密钥（留空保持不变）"
                              : activePreset?.keyOptional
                                ? "本地免密服务（可留空）"
                                : activePreset?.keyPlaceholder || "输入 API 密钥…"
                          }
                          value={cpApiKey}
                          onChange={(e) => {
                            setCpApiKey(e.target.value);
                            if (e.target.value.trim()) setCpClearKey(false);
                          }}
                        />
                      </div>
                    </div>

                    {cpAdvancedOpen && (
                      <div className="studio-advanced-panel">
                        <div className="provider-two-col-row">
                          <div className="form-field">
                            <label className="form-label">显示名称</label>
                            <input
                              className="form-input"
                              value={cpName}
                              onChange={(e) => setCpName(e.target.value)}
                            />
                          </div>

                          <div className="form-field">
                            <div className="form-label-row">
                              <label className="form-label">自定义 / 代理 Base URL</label>
                              {activePreset?.defaultBaseUrl &&
                                cpBaseUrl !== activePreset.defaultBaseUrl && (
                                  <button
                                    type="button"
                                    className="studio-text-link"
                                    onClick={() => setCpBaseUrl(activePreset.defaultBaseUrl)}
                                  >
                                    恢复官方默认地址
                                  </button>
                                )}
                            </div>
                            <input
                              className="form-input"
                              value={cpBaseUrl}
                              onChange={(e) => setCpBaseUrl(e.target.value)}
                              onBlur={handleBaseUrlBlur}
                            />
                          </div>
                        </div>

                        <div className="provider-two-col-row">
                          <div className="form-field">
                            <label className="form-label">接口格式</label>
                            <select
                              className="form-input"
                              value={cpApi}
                              onChange={(e) =>
                                setCpApi(e.target.value as CustomProviderApi)
                              }
                            >
                              {CUSTOM_API_STYLE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="form-field">
                            <label className="form-label">
                              自定义请求头（每行 `Header: Value`）
                            </label>
                            <input
                              className="form-input"
                              placeholder="例如 X-Custom-Gateway: internal"
                              value={cpHeadersText.replace(/\r?\n/g, "; ")}
                              onChange={(e) =>
                                setCpHeadersText(
                                  e.target.value
                                    .split(";")
                                    .map((s) => s.trim())
                                    .filter(Boolean)
                                    .join("\n")
                                )
                              }
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="provider-conn-section">
                    <div className="form-field">
                      <label className="form-label">服务</label>
                      <div className="provider-service-chip">
                        <span className="provider-service-chip-left">
                          <ServiceMonogram monogram="+" size={24} isCustom />
                          <span className="provider-service-chip-name">自定义端点</span>
                          <span className="provider-service-chip-endpoint">
                            任意 OpenAI / Anthropic / Gemini 兼容地址
                          </span>
                        </span>
                        <button
                          type="button"
                          className="provider-chip-change-btn"
                          onClick={handleOpenPresetSwitcherFromEditor}
                        >
                          更换
                        </button>
                      </div>
                    </div>

                    <div className="provider-two-col-row">
                      <div className="form-field">
                        <label className="form-label">名称</label>
                        <input
                          className="form-input"
                          placeholder="例如 团队模型网关 / 本地 vLLM"
                          value={cpName}
                          onChange={(e) => setCpName(e.target.value)}
                        />
                      </div>

                      <div className="form-field">
                        <div className="form-label-row">
                          <label className="form-label">Base URL</label>
                          {inferredProtocolTip && (
                            <span
                              className="form-hint"
                              style={{ color: "var(--ds-accent)", fontSize: 11 }}
                            >
                              {inferredProtocolTip}
                            </span>
                          )}
                        </div>
                        <input
                          ref={primaryFocusInputRef}
                          className="form-input"
                          placeholder="https://api.example.com/v1"
                          value={cpBaseUrl}
                          onChange={(e) => setCpBaseUrl(e.target.value)}
                          onBlur={handleBaseUrlBlur}
                        />
                      </div>
                    </div>

                    <div className="provider-two-col-row">
                      <div className="form-field">
                        <div className="form-label-row">
                          <label className="form-label">API 密钥</label>
                          {((editingExistingHasKey && !cpClearKey) ||
                            cpApiKey.length > 0) && (
                            <button
                              type="button"
                              className="studio-text-link"
                              onClick={() => {
                                setCpApiKey("");
                                if (editingExistingHasKey) {
                                  setCpClearKey(true);
                                }
                              }}
                            >
                              清空
                            </button>
                          )}
                        </div>
                        <input
                          type="password"
                          className="form-input"
                          placeholder={
                            editingExistingHasKey && !cpClearKey
                              ? "已保存密钥（留空保持不变）"
                              : "输入 API 密钥（本地免密服务可留空）"
                          }
                          value={cpApiKey}
                          onChange={(e) => {
                            setCpApiKey(e.target.value);
                            if (e.target.value.trim()) setCpClearKey(false);
                          }}
                        />
                      </div>

                      <div className="form-field">
                        <label className="form-label">接口格式</label>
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

                    {cpAdvancedOpen && (
                      <div className="studio-advanced-panel">
                        <div className="provider-two-col-row">
                          <div className="form-field">
                            <label className="form-label">Provider ID</label>
                            <input
                              className="form-input"
                              disabled={Boolean(editingExistingId)}
                              value={cpId}
                              onChange={(e) => setCpId(e.target.value)}
                            />
                          </div>
                          <div className="form-field">
                            <label className="form-label">
                              自定义请求头（每行 `Header: Value`）
                            </label>
                            <textarea
                              className="form-textarea"
                              style={{ minHeight: 42 }}
                              placeholder="X-Api-Tenant: qa-team"
                              value={cpHeadersText}
                              onChange={(e) => setCpHeadersText(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 双栏模型选择区（占满剩余高度 flex: 1; min-height: 0，左右 1fr 1fr 等宽） */}
                <div className="dual-model-panes">
                  {/* 左栏：「该服务的模型」 */}
                  <div className="dual-model-col">
                    <div className="dual-model-col-head">
                      <div className="dual-model-head-left">
                        {discoveredModels.length > 0 && (
                          <input
                            type="checkbox"
                            className="dual-model-checkbox"
                            checked={allVisibleSelected}
                            onChange={handleToggleSelectAllVisible}
                            title="全选 / 取消全选当前可见模型"
                          />
                        )}
                        <span className="form-label">该服务的模型</span>
                        <button
                          type="button"
                          className="dual-fetch-btn"
                          disabled={discoverLoading}
                          onClick={() => void triggerDiscoverModels()}
                        >
                          <RotateCw size={11} />
                          <span>{discoverLoading ? "获取中…" : "获取列表"}</span>
                        </button>
                      </div>

                      <div className="dual-compact-search">
                        <Search size={11.5} style={{ color: "var(--ds-text-faint)" }} />
                        <input
                          type="text"
                          placeholder="搜索模型 ID..."
                          value={discoverFilter}
                          onChange={(e) => setDiscoverFilter(e.target.value)}
                        />
                      </div>
                    </div>

                    {discoverStatus && discoveredModels.length > 0 && (
                      <div className="dual-model-status-hint">
                        {discoverStatus.message}
                      </div>
                    )}

                    <div className="dual-model-scroll-list">
                      {discoverLoading && discoveredModels.length === 0 ? (
                        <div className="dual-model-empty-center">
                          正在获取模型列表…
                        </div>
                      ) : discoveredModels.length === 0 ? (
                        <div className="dual-model-empty-center">
                          {!isCustomPresetMode && !hasUsableAuthForAutoFetch
                            ? "输入 API 密钥后自动获取模型列表。"
                            : isCustomPresetMode && !isValidHttpUrl(cpBaseUrl)
                              ? "填写地址即可获取模型列表。"
                              : discoverStatus?.message ||
                                "暂未获取到模型列表，可在右栏底部添加自定义模型。"}
                        </div>
                      ) : visibleDiscoveredModels.length === 0 ? (
                        <div className="dual-model-empty-center">
                          未找到匹配「{discoverFilter}」的模型
                        </div>
                      ) : (
                        visibleDiscoveredModels.map((item) => {
                          const checked = selectedIdSet.has(item.id);
                          const showSubName =
                            Boolean(item.name) &&
                            item.name !== item.id &&
                            item.name.toLowerCase() !== item.id.toLowerCase();

                          return (
                            <label
                              key={item.id}
                              className={`dual-model-item-row ${checked ? "checked" : ""}`}
                              onClick={(e) => {
                                e.preventDefault();
                                toggleDiscoveredModel(item);
                              }}
                            >
                              <span className="dual-model-item-left">
                                <input
                                  type="checkbox"
                                  className="dual-model-checkbox"
                                  checked={checked}
                                  readOnly
                                />
                                <span className="dual-model-item-texts">
                                  <span className="dual-model-item-id">{item.id}</span>
                                  {showSubName && (
                                    <span className="dual-model-item-sub">
                                      {item.name}
                                    </span>
                                  )}
                                </span>
                              </span>

                              {item.contextWindow ? (
                                <span className="dual-model-ctx-tag">
                                  {formatCtxBadge(item.contextWindow)}
                                </span>
                              ) : null}
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* 右栏：上方「模型设置」卡片 + 底部「自定义」栏 */}
                  <div className="dual-right-stack">
                    <div className="dual-model-col upper-selected-card">
                      <div className="dual-model-col-head">
                        <div className="dual-model-head-left">
                          <span className="form-label">模型设置</span>
                          <span className="badge-pill">{selectedModels.length}</span>
                        </div>

                        <div className="dual-compact-search">
                          <Search size={11.5} style={{ color: "var(--ds-text-faint)" }} />
                          <input
                            type="text"
                            placeholder="搜索已添加模型..."
                            value={selectedFilter}
                            onChange={(e) => setSelectedFilter(e.target.value)}
                          />
                        </div>
                      </div>

                      {autoRecommendedNotice && selectedModels.length > 0 && (
                        <div className="dual-model-recommend-tip">
                          已按推荐自动选择，可在列表中自由增减
                        </div>
                      )}

                      <div className="dual-model-scroll-list">
                        {selectedModels.length === 0 ? (
                          <div className="dual-model-empty-center">
                            尚未选择模型。请在模型列表中勾选。
                          </div>
                        ) : visibleSelectedModels.length === 0 ? (
                          <div className="dual-model-empty-center">
                            未找到匹配「{selectedFilter}」的已选模型
                          </div>
                        ) : (
                          visibleSelectedModels.map((m) => {
                            const isPrimary = primaryModelId === m.id;
                            return (
                              <div
                                key={m.id}
                                className={`dual-selected-row ${
                                  isPrimary ? "primary" : ""
                                }`}
                              >
                                <span className="dual-model-item-id">{m.id}</span>

                                <span className="dual-selected-actions">
                                  {m.contextWindow ? (
                                    <span className="dual-model-ctx-tag">
                                      {formatCtxBadge(m.contextWindow)}
                                    </span>
                                  ) : null}

                                  {isPrimary ? (
                                    <span className="badge-pill brand">默认</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="dual-set-default-btn"
                                      onClick={() => setPrimaryModelId(m.id)}
                                    >
                                      设为默认
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    className="icon-btn"
                                    style={{ width: 22, height: 22 }}
                                    title="移除该模型"
                                    onClick={() => handleRemoveSelectedModel(m.id)}
                                  >
                                    <X size={12.5} />
                                  </button>
                                </span>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {/* 底部「自定义」栏 */}
                    <div className="dual-custom-model-box">
                      <span className="dual-custom-label">自定义</span>
                      <input
                        type="text"
                        className="form-input"
                        style={{ flex: 1, height: 30, fontSize: 12 }}
                        placeholder="输入模型 ID，如 my-model-v2"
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
                        style={{ height: 30, padding: "0 10px", flexShrink: 0 }}
                        disabled={!manualModelInput.trim()}
                        onClick={handleAddManualModel}
                      >
                        + 添加自定义模型
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* 右侧视图三：社区 QA Skills 与浏览器通道 */}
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
                  <div className="form-label-row">
                    <label className="form-label">当前已发现的按需 Skills ({skills.length})</label>
                    <span className="form-hint">
                      严格隔离：仅加载内置 QA 技能与上方显式添加的目录 / 包
                    </span>
                  </div>
                  <div className="model-check-list" style={{ maxHeight: 240 }}>
                    {skills.map((s) => {
                      const badgeLabel =
                        s.sourceLabel ??
                        (s.source === "local" ? "内置 QA" : s.source);
                      const badgeToneClass =
                        s.sourceKind === "builtin"
                          ? "badge-pill pass"
                          : s.sourceKind === "local-dir"
                            ? "badge-pill brand"
                            : "badge-pill";
                      return (
                        <div key={s.filePath} className="discovered-skill-row">
                          <div className="discovered-skill-head">
                            <span className="discovered-skill-title-group">
                              <span className="discovered-skill-name">/{s.name}</span>
                              <span className={badgeToneClass}>{badgeLabel}</span>
                            </span>
                            {s.sourceHint ? (
                              <span className="discovered-skill-origin" title={s.filePath}>
                                {s.sourceHint}
                              </span>
                            ) : null}
                          </div>
                          <div className="form-hint">{s.description}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
