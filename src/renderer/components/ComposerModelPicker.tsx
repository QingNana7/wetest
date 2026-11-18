import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronUp, Cpu, Search, Settings2, Sparkles } from "lucide-react";
import type {
  ModelCatalogOption,
  ModelCatalogState,
  QaThinkingLevel,
} from "../../shared/ipc-types.js";

const THINKING_OPTIONS: Array<{ value: QaThinkingLevel; label: string }> = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

function formatContextShort(ctx: number): string {
  if (!ctx || ctx <= 0) return "";
  if (ctx >= 1_000_000) {
    const m = ctx / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(ctx / 1000)}k`;
}

export interface ComposerModelPickerProps {
  catalog: ModelCatalogState | null;
  activeModelLabel: string;
  thinkingLevel: QaThinkingLevel;
  onSelectModel: (
    provider: string,
    modelId: string,
    thinkingLevel: QaThinkingLevel
  ) => Promise<void>;
  onChangeThinkingLevel: (level: QaThinkingLevel) => Promise<void>;
  onOpenModelSettings: () => void;
  onAfterSelectFocus?: () => void;
}

export const ComposerModelPicker: React.FC<ComposerModelPickerProps> = ({
  catalog,
  activeModelLabel,
  thinkingLevel,
  onSelectModel,
  onChangeThinkingLevel,
  onOpenModelSettings,
  onAfterSelectFocus,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(0);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const customNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const cp of catalog?.customProviders ?? []) {
      if (cp.displayName && cp.displayName !== cp.providerId) {
        map.set(cp.providerId, cp.displayName);
      }
    }
    return map;
  }, [catalog?.customProviders]);

  const configuredModels = useMemo<ModelCatalogOption[]>(
    () => (catalog?.models ?? []).filter((m) => m.configured),
    [catalog?.models]
  );

  const filteredModels = useMemo<ModelCatalogOption[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return configuredModels;
    return configuredModels.filter((m) => {
      const customLabel = customNameMap.get(m.provider)?.toLowerCase() ?? "";
      return (
        m.modelId.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        m.name.toLowerCase().includes(q) ||
        customLabel.includes(q)
      );
    });
  }, [configuredModels, customNameMap, query]);

  const groupedModels = useMemo(() => {
    const groups: Array<{
      provider: string;
      providerTitle: string;
      items: Array<{ option: ModelCatalogOption; flatIndex: number }>;
    }> = [];
    const byProvider = new Map<
      string,
      Array<{ option: ModelCatalogOption; flatIndex: number }>
    >();

    filteredModels.forEach((opt, flatIndex) => {
      const bucket = byProvider.get(opt.provider);
      if (bucket) {
        bucket.push({ option: opt, flatIndex });
      } else {
        const list = [{ option: opt, flatIndex }];
        byProvider.set(opt.provider, list);
        const friendly = customNameMap.get(opt.provider);
        groups.push({
          provider: opt.provider,
          providerTitle: friendly ? `${friendly} (${opt.provider})` : opt.provider,
          items: list,
        });
      }
    });

    return groups;
  }, [customNameMap, filteredModels]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const currentIdx = configuredModels.findIndex(
      (m) =>
        m.provider === catalog?.selectedProvider && m.modelId === catalog?.selectedModelId
    );
    setHighlightIdx(currentIdx >= 0 ? currentIdx : 0);
    const id = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [catalog?.selectedModelId, catalog?.selectedProvider, configuredModels, open]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        onAfterSelectFocus?.();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onAfterSelectFocus, open]);

  const handlePickModel = async (opt: ModelCatalogOption) => {
    setOpen(false);
    await onSelectModel(opt.provider, opt.modelId, thinkingLevel);
    onAfterSelectFocus?.();
  };

  const thinkingBadgeLabel =
    THINKING_OPTIONS.find((t) => t.value === thinkingLevel)?.label ?? "Medium";

  return (
    <div ref={wrapRef} className="composer-model-picker-wrap">
      <button
        type="button"
        className={`composer-pill-btn composer-model-trigger ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="点击秒切已就绪模型、调节思考强度或管理模型供应商"
      >
        <Cpu size={12} />
        <span className="composer-model-trigger-name">{activeModelLabel}</span>
        <span className="composer-model-thinking-chip">思考:{thinkingBadgeLabel}</span>
        <ChevronUp
          size={11}
          style={{
            opacity: 0.72,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform var(--motion-duration-fast) ease",
          }}
        />
      </button>

      {open && (
        <div
          className="composer-model-popover"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && filteredModels.length > 0) {
              e.preventDefault();
              setHighlightIdx((i) => (i + 1) % filteredModels.length);
            } else if (e.key === "ArrowUp" && filteredModels.length > 0) {
              e.preventDefault();
              setHighlightIdx(
                (i) => (i - 1 + filteredModels.length) % filteredModels.length
              );
            } else if (e.key === "Enter" && filteredModels.length > 0) {
              e.preventDefault();
              const chosen = filteredModels[highlightIdx] ?? filteredModels[0];
              if (chosen) {
                void handlePickModel(chosen);
              }
            }
          }}
        >
          {/* 顶部实时过滤搜索栏 */}
          <div className="composer-model-search-row">
            <Search size={13} style={{ color: "var(--ds-text-faint)", flexShrink: 0 }} />
            <input
              ref={searchInputRef}
              type="text"
              className="composer-model-search-input"
              placeholder={
                configuredModels.length > 0
                  ? `搜索已就绪模型 (${configuredModels.length})…`
                  : "搜索模型…"
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {/* 已就绪模型分组列表 */}
          <div className="composer-model-groups-scroll">
            {configuredModels.length === 0 ? (
              <div className="composer-model-empty">
                <div style={{ marginBottom: 8 }}>当前尚未配置任何可用的模型服务凭证</div>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setOpen(false);
                    onOpenModelSettings();
                  }}
                >
                  + 配置模型服务与 API Key
                </button>
              </div>
            ) : groupedModels.length === 0 ? (
              <div className="composer-model-empty">未找到匹配「{query}」的已就绪模型</div>
            ) : (
              groupedModels.map((grp) => (
                <div key={grp.provider} className="composer-model-group">
                  <div className="composer-model-group-label">{grp.providerTitle}</div>
                  {grp.items.map(({ option, flatIndex }) => {
                    const isSelected =
                      catalog?.selectedProvider === option.provider &&
                      catalog?.selectedModelId === option.modelId;
                    const isHighlighted = flatIndex === highlightIdx;

                    return (
                      <button
                        key={`${option.provider}/${option.modelId}`}
                        type="button"
                        className={`composer-model-option ${isSelected ? "selected" : ""} ${
                          isHighlighted ? "highlighted" : ""
                        }`}
                        onMouseEnter={() => setHighlightIdx(flatIndex)}
                        onClick={() => void handlePickModel(option)}
                      >
                        <span className="composer-model-option-id">{option.modelId}</span>
                        <span className="composer-model-option-meta">
                          {option.reasoning && (
                            <Sparkles
                              size={11}
                              style={{ color: "var(--ds-accent)", opacity: 0.85 }}
                            />
                          )}
                          <span>{formatContextShort(option.contextWindow)}</span>
                          {isSelected && (
                            <Check size={13} style={{ color: "var(--ds-accent)" }} />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          {/* 推理思考强度切换条 */}
          <div className="composer-model-thinking-bar">
            <span className="composer-model-thinking-label">推理思考强度</span>
            <div className="composer-model-thinking-seg">
              {THINKING_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`composer-thinking-seg-btn ${
                    thinkingLevel === opt.value ? "active" : ""
                  }`}
                  onClick={() => void onChangeThinkingLevel(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 底部固定供应商设置入口 */}
          <button
            type="button"
            className="composer-model-manage-btn"
            onClick={() => {
              setOpen(false);
              onOpenModelSettings();
            }}
          >
            <Settings2 size={13} />
            <span>管理模型供应商与添加新模型…</span>
          </button>
        </div>
      )}
    </div>
  );
};
