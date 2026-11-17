import React, { useMemo, useState } from "react";
import { Check, KeyRound, PackagePlus, Plus, X } from "lucide-react";
import type {
  CustomProviderConfig,
  ModelCatalogState,
  QaThinkingLevel,
  SkillItem,
} from "../../shared/ipc-types.js";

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
  onSaveEcosystem,
}) => {
  const initialRail = catalog.selectedProvider || catalog.providers[0]?.providerId || "google";
  const [railSelection, setRailSelection] = useState<string>(initialRail);

  const [thinkingLevel, setThinkingLevel] = useState<QaThinkingLevel>(catalog.thinkingLevel);
  const [modelFilter, setModelFilter] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  // Custom OpenAI-compatible endpoint state
  const [cpId, setCpId] = useState("custom-openai");
  const [cpName, setCpName] = useState("Custom OpenAI Endpoint");
  const [cpBaseUrl, setCpBaseUrl] = useState("");
  const [cpModelId, setCpModelId] = useState("");
  const [cpApiKey, setCpApiKey] = useState("");

  // Community skills & browser channel state
  const [skillPathsText, setSkillPathsText] = useState(catalog.communitySkillPaths.join("\n"));
  const [packagesText, setPackagesText] = useState(catalog.communityPackages.join("\n"));
  const [browserChannel, setBrowserChannel] = useState(catalog.preferredBrowserChannel);

  const isCustomPane = railSelection === "__custom__";
  const isEcosystemPane = railSelection === "__ecosystem__";

  const activeProviderInfo = catalog.providers.find((p) => p.providerId === railSelection);
  const activeCustomConfig = catalog.customProviders.find((c) => c.providerId === railSelection);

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
          <span>Provider Studio — 模型厂商、API Key 与社区 Skill 配置</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <div className="studio-split-body">
          {/* 左侧分类导轨 (Left Rail) */}
          <nav className="studio-left-rail">
            <div className="studio-rail-group-label">模型供应商</div>
            {catalog.providers.map((p) => (
              <button
                key={p.providerId}
                type="button"
                className={`studio-rail-item ${railSelection === p.providerId ? "active" : ""}`}
                onClick={() => {
                  setRailSelection(p.providerId);
                  setSavedNotice(null);
                  setModelFilter("");
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {p.providerId}
                </span>
                <span className={`badge-pill ${p.configured ? "pass" : ""}`}>
                  {p.configured ? "就绪" : p.modelCount}
                </span>
              </button>
            ))}

            <div className="studio-rail-group-label" style={{ marginTop: 8 }}>
              扩展与网关
            </div>
            <button
              type="button"
              className={`studio-rail-item ${isCustomPane ? "active" : ""}`}
              onClick={() => {
                setRailSelection("__custom__");
                setSavedNotice(null);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Plus size={12.5} /> 自定义兼容端点
              </span>
            </button>
            <button
              type="button"
              className={`studio-rail-item ${isEcosystemPane ? "active" : ""}`}
              onClick={() => {
                setRailSelection("__ecosystem__");
                setSavedNotice(null);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <PackagePlus size={12.5} /> Skills 与浏览器
              </span>
              <span className="badge-pill">{skills.length}</span>
            </button>
          </nav>

          {/* 右侧配置详情面板 */}
          <section className="studio-right-pane">
            {!isCustomPane && !isEcosystemPane && (
              <>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>{railSelection}</div>
                    <div className="form-hint">
                      凭证状态：
                      {activeProviderInfo?.configured
                        ? `已就绪 (${activeProviderInfo.source ?? "stored"})`
                        : "尚未配置 API Key"}
                      {activeCustomConfig ? ` · BaseURL: ${activeCustomConfig.baseUrl}` : ""}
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
                    API Key 掩码输入（直写本地隔离 auth.json，Windows 开箱即用）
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
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <label className="form-label">
                      选择并激活模型 ({filteredProviderModels.length})
                    </label>
                    <input
                      className="form-input"
                      style={{ height: 26, width: 170, fontSize: 11.8 }}
                      placeholder="搜索模型 ID…"
                      value={modelFilter}
                      onChange={(e) => setModelFilter(e.target.value)}
                    />
                  </div>

                  <div className="model-check-list">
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
                              <span className="form-hint">
                                {Math.round(m.contextWindow / 1000)}k ctx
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
                  <div style={{ fontSize: 12, color: "var(--ds-status-pass)" }}>✓ {savedNotice}</div>
                )}
              </>
            )}

            {isCustomPane && (
              <>
                <div style={{ fontWeight: 600, fontSize: 15 }}>添加自定义 OpenAI 兼容网关</div>
                <div className="form-hint">
                  支持接入内网大模型网关、vLLM、Ollama、DeepSeek 等任意兼容端点：
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div className="form-field">
                    <label className="form-label">Provider ID *</label>
                    <input
                      className="form-input"
                      value={cpId}
                      onChange={(e) => setCpId(e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">显示名称</label>
                    <input
                      className="form-input"
                      value={cpName}
                      onChange={(e) => setCpName(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-field">
                  <label className="form-label">Base URL *</label>
                  <input
                    className="form-input"
                    placeholder="例如 https://api.example.com/v1"
                    value={cpBaseUrl}
                    onChange={(e) => setCpBaseUrl(e.target.value)}
                  />
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div className="form-field">
                    <label className="form-label">Model ID *</label>
                    <input
                      className="form-input"
                      placeholder="例如 deepseek-chat 或 qwen-max"
                      value={cpModelId}
                      onChange={(e) => setCpModelId(e.target.value)}
                    />
                  </div>
                  <div className="form-field">
                    <label className="form-label">API Key</label>
                    <input
                      type="password"
                      className="form-input"
                      placeholder="sk-..."
                      value={cpApiKey}
                      onChange={(e) => setCpApiKey(e.target.value)}
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={!cpId.trim() || !cpBaseUrl.trim() || !cpModelId.trim()}
                    onClick={async () => {
                      await onSaveCustomProvider({
                        providerId: cpId.trim(),
                        displayName: cpName.trim() || cpId.trim(),
                        baseUrl: cpBaseUrl.trim(),
                        modelId: cpModelId.trim(),
                        apiKey: cpApiKey.trim(),
                      });
                      setRailSelection(cpId.trim());
                    }}
                  >
                    保存并启用该自定义端点
                  </button>
                </div>
              </>
            )}

            {isEcosystemPane && (
              <>
                <div style={{ fontWeight: 600, fontSize: 15 }}>社区 QA Skills 与浏览器通道</div>

                <div className="form-field">
                  <label className="form-label">受控浏览器通道优先级（Windows 推荐复用系统 Edge / Chrome）</label>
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
                  <label className="form-label">社区 pi-package 包源（每行一个，如 npm:@assertrx/dino）</label>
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
                  <div style={{ fontSize: 12, color: "var(--ds-status-pass)" }}>✓ {savedNotice}</div>
                )}

                <div className="form-field">
                  <label className="form-label">当前已发现的按需 Skills ({skills.length})</label>
                  <div className="model-check-list">
                    {skills.map((s) => (
                      <div key={s.filePath} style={{ padding: "6px 8px" }}>
                        <div style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 12 }}>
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
