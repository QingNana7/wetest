import fs from "node:fs";
import path from "node:path";
import {
  SettingsManager,
  type PromptTemplate,
  type ResourceDiagnostic,
  type Skill,
} from "@earendil-works/pi-coding-agent";
import type { SkillItem, SkillSourceKind } from "../../shared/ipc-types.js";
import { isInsideDirectory, resolveCanonicalCandidate } from "../guards/path-secret-guard.js";

export interface ControlledSkillBoundaryInput {
  bundledSkillsDir: string;
  communitySkillPaths: string[];
  communityPackages: string[];
  agentHomeDir: string;
  sessionCwd: string;
}

export interface ControlledSkillClassification {
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  sourceHint: string;
}

interface ResolvedLocalRoot {
  kind: "dir" | "file";
  canonPath: string;
  displayLabel: string;
}

interface ParsedPackageRule {
  kind: "npm" | "git" | "local";
  rawSpec: string;
  npmPkgName?: string;
  canonLocalPath?: string;
  localIsDir?: boolean;
}

function normalizePathKey(absPath: string): string {
  const resolved = path.resolve(absPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function toPosixSlashes(raw: string): string {
  return raw.replace(/\\/g, "/");
}

function parseNpmPackageName(specAfterPrefix: string): string | undefined {
  const trimmed = specAfterPrefix.trim();
  if (!trimmed) return undefined;
  const match = /^(@?[^@\s]+(?:\/[^@\s]+)?)(?:@.+)?$/.exec(trimmed);
  return match?.[1] || trimmed;
}

function isGitLikeSpec(raw: string): boolean {
  return /^(?:git:|https?:\/\/|ssh:\/\/|git@|github:|gitlab:|bitbucket:)/i.test(raw);
}

function compileBoundaryRules(input: ControlledSkillBoundaryInput) {
  const canonBundledDir = resolveCanonicalCandidate(
    input.bundledSkillsDir,
    input.bundledSkillsDir
  );

  const localRoots: ResolvedLocalRoot[] = [];
  for (const rawEntry of input.communitySkillPaths) {
    const trimmed = rawEntry.trim();
    if (!trimmed) continue;
    const abs = path.resolve(trimmed);
    if (!fs.existsSync(abs)) continue;
    try {
      const canonPath = resolveCanonicalCandidate(abs, abs);
      const st = fs.statSync(canonPath);
      if (st.isDirectory()) {
        localRoots.push({
          kind: "dir",
          canonPath,
          displayLabel: path.basename(canonPath) || trimmed,
        });
      } else if (st.isFile()) {
        localRoots.push({
          kind: "file",
          canonPath,
          displayLabel: path.basename(canonPath),
        });
      }
    } catch {
      // Skip unreadable candidate path
    }
  }

  const packageRules: ParsedPackageRule[] = [];
  for (const rawPkg of input.communityPackages) {
    const trimmed = rawPkg.trim();
    if (!trimmed || trimmed.startsWith("!") || trimmed.startsWith("-")) continue;
    const cleanSpec = trimmed.startsWith("+") ? trimmed.slice(1).trim() : trimmed;
    if (!cleanSpec) continue;

    if (cleanSpec.startsWith("npm:")) {
      const npmPkgName = parseNpmPackageName(cleanSpec.slice("npm:".length));
      packageRules.push({
        kind: "npm",
        rawSpec: cleanSpec,
        npmPkgName,
      });
      continue;
    }

    if (isGitLikeSpec(cleanSpec)) {
      packageRules.push({
        kind: "git",
        rawSpec: cleanSpec,
      });
      continue;
    }

    // Local package directory/file configured in `communityPackages`
    // (`DefaultPackageManager` resolves user-scope local packages relative to `agentDir`).
    const candidateBases = [input.agentHomeDir, input.sessionCwd];
    for (const base of candidateBases) {
      const resolvedLocal = path.resolve(base, cleanSpec);
      if (!fs.existsSync(resolvedLocal)) continue;
      try {
        const canonLocal = resolveCanonicalCandidate(resolvedLocal, base);
        const st = fs.statSync(canonLocal);
        packageRules.push({
          kind: "local",
          rawSpec: cleanSpec,
          canonLocalPath: canonLocal,
          localIsDir: st.isDirectory(),
        });
        break;
      } catch {
        // Ignore broken candidate
      }
    }
  }

  const managedAgentPkgDirs =
    packageRules.length > 0
      ? ["npm", "git", "tmp"].map((sub) => {
          const rawDir = path.join(input.agentHomeDir, sub);
          return resolveCanonicalCandidate(rawDir, input.agentHomeDir);
        })
      : [];

  return {
    canonBundledDir,
    localRoots,
    packageRules,
    managedAgentPkgDirs,
    sessionCwd: input.sessionCwd,
  };
}

function classifyWithCompiledRules(
  filePath: string,
  isPromptTemplate: boolean,
  compiled: ReturnType<typeof compileBoundaryRules>
): ControlledSkillClassification | null {
  if (!filePath || !filePath.trim()) return null;
  const canonFile = resolveCanonicalCandidate(filePath, compiled.sessionCwd);

  // 1. Bundled QA Skills (`skills/` in dev or `resources/skills/` when packaged)
  if (isInsideDirectory(canonFile, compiled.canonBundledDir)) {
    const rel = toPosixSlashes(path.relative(compiled.canonBundledDir, canonFile));
    const skillFolder = rel.split("/")[0] || path.basename(canonFile);
    return {
      sourceKind: "builtin",
      sourceLabel: isPromptTemplate ? "内置模板" : "内置 QA",
      sourceHint: `内置 skills/${skillFolder}`,
    };
  }

  // 2. User-configured external local Skill directories / files (`communitySkillPaths`)
  for (const root of compiled.localRoots) {
    const matched =
      root.kind === "file"
        ? normalizePathKey(canonFile) === normalizePathKey(root.canonPath)
        : isInsideDirectory(canonFile, root.canonPath);
    if (matched) {
      return {
        sourceKind: "local-dir",
        sourceLabel: isPromptTemplate ? "本地目录 · 模板" : "本地目录",
        sourceHint: root.displayLabel,
      };
    }
  }

  // 3. User-configured `communityPackages` (`npm:...`, `git:...`, or explicit local pi-package path)
  if (compiled.packageRules.length > 0) {
    for (const rule of compiled.packageRules) {
      if (rule.kind === "local" && rule.canonLocalPath) {
        const matchedLocalPkg = rule.localIsDir
          ? isInsideDirectory(canonFile, rule.canonLocalPath)
          : normalizePathKey(canonFile) === normalizePathKey(rule.canonLocalPath);
        if (matchedLocalPkg) {
          const pkgLabel = path.basename(rule.canonLocalPath) || rule.rawSpec;
          return {
            sourceKind: "package",
            sourceLabel: isPromptTemplate ? "pi-package · 模板" : "pi-package",
            sourceHint: pkgLabel,
          };
        }
      }
    }

    const posixFile = toPosixSlashes(canonFile);
    const comparablePosix =
      process.platform === "win32" ? posixFile.toLowerCase() : posixFile;

    for (const rule of compiled.packageRules) {
      if (rule.kind === "npm" && rule.npmPkgName) {
        const needle = `/node_modules/${
          process.platform === "win32" ? rule.npmPkgName.toLowerCase() : rule.npmPkgName
        }/`;
        if (comparablePosix.includes(needle)) {
          return {
            sourceKind: "package",
            sourceLabel: isPromptTemplate ? "pi-package · 模板" : "pi-package",
            sourceHint: rule.rawSpec,
          };
        }
      }
    }

    if (compiled.managedAgentPkgDirs.some((dir) => isInsideDirectory(canonFile, dir))) {
      const gitRule = compiled.packageRules.find((r) => r.kind === "git");
      const fallbackSpec = gitRule?.rawSpec ?? compiled.packageRules[0]?.rawSpec ?? "pi-package";
      return {
        sourceKind: "package",
        sourceLabel: isPromptTemplate ? "pi-package · 模板" : "pi-package",
        sourceHint: fallbackSpec,
      };
    }
  }

  // Reject any implicit host/project paths (e.g. `~/.agents/skills`, `~/.pi/agent/skills`, `<cwd>/.agents/skills`, `<cwd>/.pi/skills`)
  return null;
}

/**
 * Layer 1 isolation: builds an in-memory Pi `SettingsManager` that disables project trust
 * (`<cwd>/.pi/*` and ancestor `.agents/skills`) and suppresses implicit user auto-discovery
 * (`~/.agents/skills` and `agentHomeDir/{skills,prompts}`) BEFORE `loadSkills()` deduplicates by name,
 * while preserving `packages: communityPackages` and `additionalSkillPaths`.
 */
export function createIsolatedSettingsManager(communityPackages: string[]): SettingsManager {
  return SettingsManager.inMemory(
    {
      compaction: { enabled: true },
      retry: { enabled: true, maxRetries: 2 },
      packages: communityPackages,
      skills: ["!**", "!*"],
      prompts: ["!**", "!*"],
      extensions: ["!**", "!*"],
      themes: ["!**", "!*"],
    },
    {
      projectTrusted: false,
    }
  );
}

export function classifyControlledResource(
  filePath: string,
  isPromptTemplate: boolean,
  boundary: ControlledSkillBoundaryInput
): ControlledSkillClassification | null {
  return classifyWithCompiledRules(filePath, isPromptTemplate, compileBoundaryRules(boundary));
}

/**
 * Layer 2 defense-in-depth: `DefaultResourceLoader` `skillsOverride` and `promptsOverride`
 * hooks that physically filter loaded skills, prompt templates, and diagnostics against the
 * canonical root allowlist (`bundledSkillsDir` + `communitySkillPaths` + `communityPackages`).
 */
export function createControlledResourceOverrides(
  getBoundary: () => ControlledSkillBoundaryInput
): {
  skillsOverride: (base: {
    skills: Skill[];
    diagnostics: ResourceDiagnostic[];
  }) => {
    skills: Skill[];
    diagnostics: ResourceDiagnostic[];
  };
  promptsOverride: (base: {
    prompts: PromptTemplate[];
    diagnostics: ResourceDiagnostic[];
  }) => {
    prompts: PromptTemplate[];
    diagnostics: ResourceDiagnostic[];
  };
} {
  return {
    skillsOverride: (base) => {
      const compiled = compileBoundaryRules(getBoundary());
      const skills = base.skills.filter(
        (s) => classifyWithCompiledRules(s.filePath, false, compiled) !== null
      );
      const diagnostics = base.diagnostics.filter(
        (d) => !d.path || classifyWithCompiledRules(d.path, false, compiled) !== null
      );
      return { skills, diagnostics };
    },
    promptsOverride: (base) => {
      const compiled = compileBoundaryRules(getBoundary());
      const prompts = base.prompts.filter(
        (pt) => classifyWithCompiledRules(pt.filePath, true, compiled) !== null
      );
      const diagnostics = base.diagnostics.filter(
        (d) => !d.path || classifyWithCompiledRules(d.path, true, compiled) !== null
      );
      return { prompts, diagnostics };
    },
  };
}

export function buildDiscoveredSkillItems(
  skills: readonly Skill[],
  prompts: readonly PromptTemplate[],
  boundary: ControlledSkillBoundaryInput
): SkillItem[] {
  const compiled = compileBoundaryRules(boundary);
  const seenNames = new Set<string>();
  const items: SkillItem[] = [];

  for (const s of skills) {
    if (seenNames.has(s.name)) continue;
    const classified = classifyWithCompiledRules(s.filePath, false, compiled);
    if (!classified) continue;
    seenNames.add(s.name);
    items.push({
      name: s.name,
      description: s.description,
      source: s.sourceInfo?.source ?? "local",
      sourceKind: classified.sourceKind,
      sourceLabel: classified.sourceLabel,
      sourceHint: classified.sourceHint,
      isPromptTemplate: false,
      filePath: s.filePath,
    });
  }

  for (const pt of prompts) {
    if (seenNames.has(pt.name)) continue;
    const classified = classifyWithCompiledRules(pt.filePath, true, compiled);
    if (!classified) continue;
    seenNames.add(pt.name);
    items.push({
      name: pt.name,
      description: pt.description,
      source: pt.sourceInfo?.source ?? "prompt-template",
      sourceKind: classified.sourceKind,
      sourceLabel: classified.sourceLabel,
      sourceHint: classified.sourceHint,
      isPromptTemplate: true,
      filePath: pt.filePath,
    });
  }

  return items;
}
