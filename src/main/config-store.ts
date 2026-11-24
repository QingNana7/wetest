import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BRAND_CONFIG, type UiThemeMode } from "../shared/brand-config.js";
import type {
  CustomProviderConfig,
  CustomProviderModelItem,
  HarnessSettings,
  ProjectProfile,
} from "../shared/ipc-types.js";
import {
  normalizeProviderBaseUrl,
  type CustomProviderApi,
} from "../shared/provider-presets.js";
import { resolveRepoRoot } from "./subprocess-env.js";

function normalizeCustomProviderEntry(
  raw: CustomProviderConfig,
  fallbackApiKey = ""
): CustomProviderConfig {
  const api: CustomProviderApi = raw.api ?? "openai-completions";
  const baseUrl = normalizeProviderBaseUrl(raw.baseUrl ?? "", api);
  const seenIds = new Set<string>();
  const models: CustomProviderModelItem[] = [];

  for (const item of Array.isArray(raw.models) ? raw.models : []) {
    const id = item?.id?.trim();
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    models.push({
      id,
      name: item.name?.trim() || id,
      contextWindow:
        item.contextWindow && item.contextWindow > 0
          ? item.contextWindow
          : (raw.contextWindow ?? 128000),
      maxTokens: item.maxTokens && item.maxTokens > 0 ? item.maxTokens : 16384,
      reasoning: item.reasoning ?? true,
    });
  }

  const rawPrimaryId = raw.modelId?.trim() || models[0]?.id || "";
  if (rawPrimaryId && !seenIds.has(rawPrimaryId)) {
    models.unshift({
      id: rawPrimaryId,
      name: rawPrimaryId,
      contextWindow: raw.contextWindow ?? 128000,
      maxTokens: 16384,
      reasoning: true,
    });
  }

  const effectivePrimaryId =
    rawPrimaryId && models.some((m) => m.id === rawPrimaryId)
      ? rawPrimaryId
      : (models[0]?.id ?? "");

  let cleanHeaders: Record<string, string> | undefined;
  if (raw.headers && typeof raw.headers === "object") {
    const entries = Object.entries(raw.headers)
      .map(([k, v]) => [k.trim(), typeof v === "string" ? v.trim() : ""] as const)
      .filter(([k, v]) => Boolean(k) && Boolean(v));
    if (entries.length > 0) {
      cleanHeaders = Object.fromEntries(entries);
    }
  }

  const resolvedApiKey = raw.clearApiKey
    ? ""
    : (raw.apiKey?.trim() || fallbackApiKey.trim() || "");

  return {
    providerId: raw.providerId.trim(),
    displayName: raw.displayName?.trim() || raw.providerId.trim(),
    baseUrl,
    apiKey: resolvedApiKey,
    modelId: effectivePrimaryId,
    contextWindow:
      models.find((m) => m.id === effectivePrimaryId)?.contextWindow ??
      raw.contextWindow ??
      128000,
    presetId: raw.presetId,
    api,
    models,
    headers: cleanHeaders,
  };
}

export interface ProjectsRegistryFile {
  activeProjectId: string | null;
  projects: ProjectProfile[];
}

function slugifyProjectName(name: string): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || `project-${crypto.randomBytes(3).toString("hex")}`;
}

export class ConfigStore {
  readonly qaWorkspaceRoot: string;
  readonly agentHomeDir: string;
  private readonly projectsFilePath: string;
  private readonly settingsFilePath: string;
  private readonly sessionTitlesFilePath: string;

  constructor(customWorkspaceRoot?: string) {
    this.qaWorkspaceRoot = customWorkspaceRoot ?? path.join(resolveRepoRoot(), "qa-workspace");
    this.agentHomeDir = path.join(this.qaWorkspaceRoot, "agent-home");
    this.projectsFilePath = path.join(this.qaWorkspaceRoot, "projects.json");
    this.settingsFilePath = path.join(this.qaWorkspaceRoot, "harness-settings.json");
    this.sessionTitlesFilePath = path.join(this.qaWorkspaceRoot, "session-titles.json");

    fs.mkdirSync(this.qaWorkspaceRoot, { recursive: true });
    fs.mkdirSync(this.agentHomeDir, { recursive: true });
    this.syncGlobalPiCredentialsIfMissing();
  }

  /**
   * On machines that already used Pi CLI (`~/.pi/agent`), seed missing credentials/models
   * into our isolated `qa-workspace/agent-home` so existing setups work with zero friction,
   * while clean Windows machines can configure keys directly from the Settings modal.
   */
  syncGlobalPiCredentialsIfMissing(): void {
    const globalPiDir = path.join(os.homedir(), ".pi", "agent");
    if (!fs.existsSync(globalPiDir)) return;

    for (const filename of ["auth.json", "models.json", "models-store.json"]) {
      const src = path.join(globalPiDir, filename);
      const dst = path.join(this.agentHomeDir, filename);
      if (!fs.existsSync(src)) continue;
      if (!fs.existsSync(dst)) {
        try {
          fs.copyFileSync(src, dst);
        } catch {
          // Ignore copy errors
        }
      }
    }
  }

  readGlobalDefaultModelHint(): { provider?: string; model?: string } {
    const globalSettings = path.join(os.homedir(), ".pi", "agent", "settings.json");
    if (!fs.existsSync(globalSettings)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(globalSettings, "utf-8")) as {
        defaultProvider?: string;
        defaultModel?: string;
      };
      return { provider: raw.defaultProvider, model: raw.defaultModel };
    } catch {
      return {};
    }
  }

  getAuthFilePath(): string {
    return path.join(this.agentHomeDir, "auth.json");
  }

  getModelsFilePath(): string {
    return path.join(this.agentHomeDir, "models.json");
  }

  getModelsStoreFilePath(): string {
    return path.join(this.agentHomeDir, "models-store.json");
  }

  ensureProjectWorkspaceDirs(slug: string): {
    projectWorkspaceDir: string;
    sessionsDir: string;
    casesDir: string;
    suitesDir: string;
    reportsDir: string;
    evidenceDir: string;
    attachmentsDir: string;
  } {
    const projectWorkspaceDir = path.join(this.qaWorkspaceRoot, "projects", slug);
    const sessionsDir = path.join(projectWorkspaceDir, "sessions");
    const casesDir = path.join(projectWorkspaceDir, "cases");
    const suitesDir = path.join(projectWorkspaceDir, "suites");
    const reportsDir = path.join(projectWorkspaceDir, "reports");
    const evidenceDir = path.join(projectWorkspaceDir, "evidence");
    const attachmentsDir = path.join(projectWorkspaceDir, "attachments");

    for (const d of [
      projectWorkspaceDir,
      sessionsDir,
      casesDir,
      suitesDir,
      reportsDir,
      evidenceDir,
      attachmentsDir,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }
    return {
      projectWorkspaceDir,
      sessionsDir,
      casesDir,
      suitesDir,
      reportsDir,
      evidenceDir,
      attachmentsDir,
    };
  }

  loadProjectsRegistry(): ProjectsRegistryFile {
    if (!fs.existsSync(this.projectsFilePath)) {
      return { activeProjectId: null, projects: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.projectsFilePath, "utf-8")) as ProjectsRegistryFile;
      return {
        activeProjectId: parsed.activeProjectId ?? null,
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      };
    } catch {
      return { activeProjectId: null, projects: [] };
    }
  }

  saveProjectsRegistry(reg: ProjectsRegistryFile): void {
    fs.writeFileSync(this.projectsFilePath, JSON.stringify(reg, null, 2), "utf-8");
  }

  upsertProject(input: {
    id?: string;
    name: string;
    rootDir: string;
    frontendUrl: string;
    apiBaseUrl: string;
  }): { registry: ProjectsRegistryFile; project: ProjectProfile } {
    const resolvedRoot = path.resolve(input.rootDir.trim());
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      throw new Error(`目标项目目录不存在或不是文件夹：${resolvedRoot}`);
    }

    const reg = this.loadProjectsRegistry();
    const now = new Date().toISOString();
    const cleanName = input.name.trim() || path.basename(resolvedRoot);

    let existing = input.id ? reg.projects.find((p) => p.id === input.id) : undefined;
    if (!existing) {
      existing = reg.projects.find((p) => path.resolve(p.rootDir) === resolvedRoot);
    }

    if (existing) {
      existing.name = cleanName;
      existing.rootDir = resolvedRoot;
      existing.frontendUrl = input.frontendUrl.trim();
      existing.apiBaseUrl = input.apiBaseUrl.trim();
      existing.updatedAt = now;
      reg.activeProjectId = existing.id;
      this.ensureProjectWorkspaceDirs(existing.slug);
      this.saveProjectsRegistry(reg);
      return { registry: reg, project: existing };
    }

    const baseSlug = slugifyProjectName(cleanName);
    let slug = baseSlug;
    let counter = 2;
    while (reg.projects.some((p) => p.slug === slug)) {
      slug = `${baseSlug}-${counter++}`;
    }

    const created: ProjectProfile = {
      id: crypto.randomUUID(),
      name: cleanName,
      slug,
      rootDir: resolvedRoot,
      frontendUrl: input.frontendUrl.trim(),
      apiBaseUrl: input.apiBaseUrl.trim(),
      createdAt: now,
      updatedAt: now,
    };

    reg.projects.unshift(created);
    reg.activeProjectId = created.id;
    this.ensureProjectWorkspaceDirs(created.slug);
    this.saveProjectsRegistry(reg);
    return { registry: reg, project: created };
  }

  deleteProject(projectId: string): ProjectsRegistryFile {
    const reg = this.loadProjectsRegistry();
    reg.projects = reg.projects.filter((p) => p.id !== projectId);
    if (reg.activeProjectId === projectId) {
      reg.activeProjectId = reg.projects[0]?.id ?? null;
    }
    this.saveProjectsRegistry(reg);
    return reg;
  }

  setActiveProject(projectId: string): ProjectProfile {
    const reg = this.loadProjectsRegistry();
    const found = reg.projects.find((p) => p.id === projectId);
    if (!found) {
      throw new Error(`未找到对应的项目配置 (${projectId})`);
    }
    reg.activeProjectId = found.id;
    this.ensureProjectWorkspaceDirs(found.slug);
    this.saveProjectsRegistry(reg);
    return found;
  }

  getActiveProject(): ProjectProfile | null {
    const reg = this.loadProjectsRegistry();
    if (!reg.activeProjectId) return reg.projects[0] ?? null;
    return reg.projects.find((p) => p.id === reg.activeProjectId) ?? reg.projects[0] ?? null;
  }

  loadSettings(): HarnessSettings {
    const hint = this.readGlobalDefaultModelHint();
    const defaults: HarnessSettings = {
      theme: BRAND_CONFIG.defaultTheme,
      selectedProvider: hint.provider,
      selectedModelId: hint.model,
      thinkingLevel: "medium",
      customProviders: [],
      migratedBuiltinProviders: [],
      communitySkillPaths: [],
      communityPackages: [],
      preferredBrowserChannel: "auto",
    };

    if (!fs.existsSync(this.settingsFilePath)) {
      return defaults;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(this.settingsFilePath, "utf-8")) as Partial<HarnessSettings>;
      const normalizedTheme: UiThemeMode =
        parsed.theme === "light" || parsed.theme === "dark"
          ? parsed.theme
          : BRAND_CONFIG.defaultTheme;
      const rawCustom = Array.isArray(parsed.customProviders) ? parsed.customProviders : [];
      const normalizedCustom = rawCustom
        .filter((cp) => Boolean(cp && typeof cp.providerId === "string" && cp.providerId.trim()))
        .map((cp) => normalizeCustomProviderEntry(cp, this.readAuthFileApiKey(cp.providerId)));
      return {
        theme: normalizedTheme,
        selectedProvider: parsed.selectedProvider ?? defaults.selectedProvider,
        selectedModelId: parsed.selectedModelId ?? defaults.selectedModelId,
        thinkingLevel: parsed.thinkingLevel ?? "medium",
        customProviders: normalizedCustom,
        migratedBuiltinProviders: Array.isArray(parsed.migratedBuiltinProviders)
          ? parsed.migratedBuiltinProviders.filter((id): id is string => typeof id === "string")
          : [],
        communitySkillPaths: Array.isArray(parsed.communitySkillPaths) ? parsed.communitySkillPaths : [],
        communityPackages: Array.isArray(parsed.communityPackages) ? parsed.communityPackages : [],
        preferredBrowserChannel: parsed.preferredBrowserChannel ?? "auto",
      };
    } catch {
      return defaults;
    }
  }

  saveSettings(settings: HarnessSettings): void {
    fs.writeFileSync(this.settingsFilePath, JSON.stringify(settings, null, 2), "utf-8");
  }

  saveTheme(theme: UiThemeMode): UiThemeMode {
    const normalized: UiThemeMode = theme === "light" ? "light" : "dark";
    const settings = this.loadSettings();
    settings.theme = normalized;
    this.saveSettings(settings);
    return normalized;
  }

  private readAuthFileApiKey(providerId: string): string {
    const authPath = this.getAuthFilePath();
    if (!fs.existsSync(authPath)) return "";
    try {
      const current = JSON.parse(fs.readFileSync(authPath, "utf-8")) as Record<
        string,
        { key?: string } | undefined
      >;
      const val = current[providerId]?.key;
      return typeof val === "string" ? val.trim() : "";
    } catch {
      return "";
    }
  }

  readStoredProviderApiKey(providerId: string): string {
    const fromAuth = this.readAuthFileApiKey(providerId);
    if (fromAuth) return fromAuth;
    if (fs.existsSync(this.settingsFilePath)) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(this.settingsFilePath, "utf-8")
        ) as Partial<HarnessSettings>;
        const match = parsed.customProviders?.find((c) => c.providerId === providerId);
        if (match?.apiKey?.trim()) return match.apiKey.trim();
      } catch {
        // Ignore
      }
    }
    return "";
  }

  /**
   * Persist API key into isolated `auth.json` so it survives app restarts on clean Windows/Mac machines.
   */
  persistProviderApiKey(providerId: string, apiKey: string): void {
    const authPath = this.getAuthFilePath();
    let current: Record<string, unknown> = {};
    if (fs.existsSync(authPath)) {
      try {
        current = JSON.parse(fs.readFileSync(authPath, "utf-8")) as Record<string, unknown>;
      } catch {
        current = {};
      }
    }
    const trimmed = apiKey.trim();
    if (trimmed) {
      current[providerId] = { type: "api_key", key: trimmed };
    } else {
      delete current[providerId];
    }
    fs.writeFileSync(authPath, JSON.stringify(current, null, 2), "utf-8");
  }

  upsertCustomProvider(custom: CustomProviderConfig): HarnessSettings {
    const settings = this.loadSettings();
    const idx = settings.customProviders.findIndex((c) => c.providerId === custom.providerId);
    const isNewService = idx < 0;
    const fallbackKey =
      (idx >= 0 ? settings.customProviders[idx].apiKey : "") ||
      this.readAuthFileApiKey(custom.providerId);
    const normalized = normalizeCustomProviderEntry(custom, fallbackKey);

    if (idx >= 0) {
      settings.customProviders[idx] = normalized;
    } else {
      settings.customProviders.push(normalized);
    }

    const activeValid = settings.customProviders.some(
      (c) => c.providerId === settings.selectedProvider
    );
    if (
      isNewService ||
      !activeValid ||
      settings.selectedProvider === normalized.providerId
    ) {
      settings.selectedProvider = normalized.providerId;
      settings.selectedModelId = normalized.modelId;
    }

    this.saveSettings(settings);
    if (normalized.apiKey.trim()) {
      this.persistProviderApiKey(normalized.providerId, normalized.apiKey.trim());
    } else if (custom.clearApiKey) {
      this.persistProviderApiKey(normalized.providerId, "");
    }
    return settings;
  }

  deleteCustomProvider(providerId: string): HarnessSettings {
    const settings = this.loadSettings();
    settings.customProviders = settings.customProviders.filter(
      (c) => c.providerId !== providerId
    );
    const migrated = new Set(settings.migratedBuiltinProviders ?? []);
    migrated.add(providerId);
    settings.migratedBuiltinProviders = [...migrated];
    this.persistProviderApiKey(providerId, "");
    if (settings.selectedProvider === providerId) {
      const nextFallback = settings.customProviders[0];
      settings.selectedProvider = nextFallback?.providerId;
      settings.selectedModelId = nextFallback?.modelId;
    }
    this.saveSettings(settings);
    return settings;
  }

  getCustomSessionTitle(sessionFile: string): string | undefined {
    if (!fs.existsSync(this.sessionTitlesFilePath)) return undefined;
    try {
      const map = JSON.parse(fs.readFileSync(this.sessionTitlesFilePath, "utf-8")) as Record<string, string>;
      return map[path.resolve(sessionFile)];
    } catch {
      return undefined;
    }
  }

  setCustomSessionTitle(sessionFile: string, title: string): void {
    let map: Record<string, string> = {};
    if (fs.existsSync(this.sessionTitlesFilePath)) {
      try {
        map = JSON.parse(fs.readFileSync(this.sessionTitlesFilePath, "utf-8")) as Record<string, string>;
      } catch {
        map = {};
      }
    }
    map[path.resolve(sessionFile)] = title.trim();
    fs.writeFileSync(this.sessionTitlesFilePath, JSON.stringify(map, null, 2), "utf-8");
  }

  /**
   * First-run credential & model configuration seeding from a sibling workspace
   * (e.g. local `PiScope` workspace -> isolated `WeTest` workspace) without copying
   * bound projects or session history, and forcing `theme: BRAND_CONFIG.defaultTheme`.
   */
  seedModelCredentialsFromSiblingIfEmpty(siblingQaWorkspaceRoot: string): void {
    const cleanSibling = siblingQaWorkspaceRoot?.trim();
    if (!cleanSibling) return;

    const resolvedSibling = path.resolve(cleanSibling);
    if (resolvedSibling === path.resolve(this.qaWorkspaceRoot)) return;
    if (!fs.existsSync(resolvedSibling)) return;
    if (fs.existsSync(this.settingsFilePath)) return;

    const siblingAgentHome = path.join(resolvedSibling, "agent-home");
    const srcAuthPath = path.join(siblingAgentHome, "auth.json");
    if (fs.existsSync(srcAuthPath)) {
      try {
        const srcAuth = JSON.parse(fs.readFileSync(srcAuthPath, "utf-8")) as Record<
          string,
          unknown
        >;
        if (srcAuth && typeof srcAuth === "object") {
          const dstAuthPath = this.getAuthFilePath();
          let dstAuth: Record<string, unknown> = {};
          if (fs.existsSync(dstAuthPath)) {
            try {
              const parsedDst = JSON.parse(fs.readFileSync(dstAuthPath, "utf-8"));
              if (parsedDst && typeof parsedDst === "object") {
                dstAuth = parsedDst as Record<string, unknown>;
              }
            } catch {
              dstAuth = {};
            }
          }

          let changed = false;
          for (const [providerId, entryVal] of Object.entries(srcAuth)) {
            if (!providerId.trim() || !entryVal || typeof entryVal !== "object") {
              continue;
            }
            const rec = entryVal as Record<string, unknown>;
            if ("key" in rec && typeof rec.key === "string" && !rec.key.trim()) {
              continue;
            }
            const hasNonEmptyField = Object.values(rec).some(
              (v) =>
                (typeof v === "string" && v.trim().length > 0) ||
                (typeof v === "number" && Number.isFinite(v)) ||
                typeof v === "boolean"
            );
            if (!hasNonEmptyField) continue;
            dstAuth[providerId] = entryVal;
            changed = true;
          }

          if (changed) {
            fs.writeFileSync(dstAuthPath, JSON.stringify(dstAuth, null, 2), "utf-8");
          }
        }
      } catch {
        // Ignore malformed sibling auth.json
      }
    }

    for (const filename of ["models.json", "models-store.json"]) {
      const srcFile = path.join(siblingAgentHome, filename);
      const dstFile = path.join(this.agentHomeDir, filename);
      if (fs.existsSync(srcFile) && !fs.existsSync(dstFile)) {
        try {
          fs.copyFileSync(srcFile, dstFile);
        } catch {
          // Ignore copy errors
        }
      }
    }

    const srcSettingsPath = path.join(resolvedSibling, "harness-settings.json");
    if (!fs.existsSync(srcSettingsPath)) return;

    try {
      const parsed = JSON.parse(
        fs.readFileSync(srcSettingsPath, "utf-8")
      ) as Partial<HarnessSettings>;
      const hint = this.readGlobalDefaultModelHint();
      const rawCustom = Array.isArray(parsed.customProviders)
        ? parsed.customProviders
        : [];
      const normalizedCustom = rawCustom
        .filter((cp) =>
          Boolean(cp && typeof cp.providerId === "string" && cp.providerId.trim())
        )
        .map((cp) =>
          normalizeCustomProviderEntry(cp, this.readAuthFileApiKey(cp.providerId))
        );

      const seededSettings: HarnessSettings = {
        theme: BRAND_CONFIG.defaultTheme,
        selectedProvider: parsed.selectedProvider ?? hint.provider,
        selectedModelId: parsed.selectedModelId ?? defaultsOrUndefined(parsed.selectedModelId),
        thinkingLevel: parsed.thinkingLevel ?? "medium",
        customProviders: normalizedCustom,
        migratedBuiltinProviders: Array.isArray(parsed.migratedBuiltinProviders)
          ? parsed.migratedBuiltinProviders.filter(
              (id): id is string => typeof id === "string"
            )
          : [],
        communitySkillPaths: Array.isArray(parsed.communitySkillPaths)
          ? parsed.communitySkillPaths
          : [],
        communityPackages: Array.isArray(parsed.communityPackages)
          ? parsed.communityPackages
          : [],
        preferredBrowserChannel: parsed.preferredBrowserChannel ?? "auto",
      };

      if (!seededSettings.selectedModelId && hint.model) {
        seededSettings.selectedModelId = hint.model;
      }

      this.saveSettings(seededSettings);

      for (const cp of seededSettings.customProviders) {
        const trimmedKey = cp.apiKey?.trim();
        if (trimmedKey) {
          this.persistProviderApiKey(cp.providerId, trimmedKey);
        }
      }
    } catch {
      // Ignore malformed sibling harness-settings.json
    }
  }
}

function defaultsOrUndefined(val?: string): string | undefined {
  return val?.trim() ? val.trim() : undefined;
}
