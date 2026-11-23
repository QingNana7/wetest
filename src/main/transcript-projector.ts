import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { parseSkillBlock, type SessionManager } from "@earendil-works/pi-coding-agent";
import type {
  UiChatMessage,
  UiMessageAttachment,
  UiToolBadge,
  UiToolCard,
  UiWorkStep,
} from "../shared/ipc-types.js";
import { resolveCanonicalCandidate } from "./guards/path-secret-guard.js";
import { anchorCanonicalFileInDir } from "./qa-agent-extension.js";
import {
  extractAttachmentsAndCleanText,
  rewriteWorkspaceAliasInToolArgs,
} from "./services/composer-attachments.js";
import { computeUserRevisionMap, type UserRevisionInfo } from "./session-tree-ops.js";
import { redactHttpProbeArgsForPreview } from "./tools/http-probe.js";

export function compactDisplayPath(
  rawPath: string,
  sessionCwd?: string,
  projectWorkspaceDir?: string
): string {
  const baseForResolve = sessionCwd ? path.resolve(sessionCwd) : process.cwd();
  const resolvedTarget = path.resolve(baseForResolve, rawPath);

  if (projectWorkspaceDir) {
    const resolvedWs = path.resolve(projectWorkspaceDir);
    const relWs = path.relative(resolvedWs, resolvedTarget);
    if (!relWs) return "qa-workspace";
    if (!relWs.startsWith("..") && !path.isAbsolute(relWs)) {
      return `qa-workspace/${relWs.split(path.sep).join("/")}`;
    }
  }

  const normalizedSlashes = resolvedTarget.split(path.sep).join("/");
  const wsMatch = /(?:^|\/)qa-workspace\/projects\/[^/]+(?:\/(.*))?$/.exec(normalizedSlashes);
  if (wsMatch) {
    return wsMatch[1] ? `qa-workspace/${wsMatch[1]}` : "qa-workspace";
  }

  if (!sessionCwd) return rawPath;
  const rel = path.relative(baseForResolve, resolvedTarget);
  if (!rel) return ".";
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/");
  }
  return rawPath;
}

export function isAbortErrorText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed === "Aborted") return true;
  return /\b(operation aborted|request was aborted|request aborted|the operation was aborted|aborted by user|user aborted)\b/i.test(
    trimmed
  );
}

export function formatToolArgsSummary(
  toolName: string,
  args: Record<string, unknown>,
  sessionCwd?: string,
  projectWorkspaceDir?: string
): string {
  if (toolName === "http_probe") {
    const method =
      typeof args.method === "string" && args.method.trim()
        ? args.method.trim().toUpperCase()
        : "GET";
    const url = typeof args.url === "string" ? args.url.trim() : "";
    const concurrency =
      typeof args.concurrency === "number" && args.concurrency > 1
        ? args.concurrency
        : 1;
    return `${method} ${url}${concurrency > 1 ? ` ×${concurrency}` : ""}`.trim();
  }
  if (toolName === "run_tests") {
    if (Array.isArray(args.caseIds)) {
      const validIds = args.caseIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim());
      if (validIds.length > 0) {
        return validIds.join(", ");
      }
    }
    if (typeof args.file === "string" && args.file.trim()) {
      let normalizedFile = args.file.trim();
      if (sessionCwd && projectWorkspaceDir) {
        const tempObj: Record<string, unknown> = { path: normalizedFile };
        rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
        normalizedFile = String(tempObj.path);
      }
      return compactDisplayPath(normalizedFile, sessionCwd, projectWorkspaceDir);
    }
    if (typeof args.grep === "string" && args.grep.trim()) {
      return `grep: ${args.grep.trim()}`;
    }
    const track = typeof args.track === "string" ? args.track.trim().toLowerCase() : "auto";
    if (track === "api") return "api suites";
    if (track === "e2e") return "e2e suites";
    return "all suites";
  }
  if (typeof args.path === "string") {
    let normalizedPath = args.path;
    if (sessionCwd && projectWorkspaceDir) {
      const tempObj: Record<string, unknown> = { path: args.path };
      rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
      normalizedPath = String(tempObj.path);
    }
    const shownPath = compactDisplayPath(normalizedPath, sessionCwd, projectWorkspaceDir);
    if (toolName === "grep" && typeof args.pattern === "string") {
      return `${args.pattern} · ${shownPath}`;
    }
    return shownPath;
  }
  if (typeof args.filename === "string" && args.filename.trim()) {
    let normalizedFilename = args.filename;
    if (projectWorkspaceDir) {
      const tempObj: Record<string, unknown> = { filename: args.filename };
      rewriteWorkspaceAliasInToolArgs(
        tempObj,
        projectWorkspaceDir ?? sessionCwd,
        projectWorkspaceDir
      );
      normalizedFilename = String(tempObj.filename);
    }
    return compactDisplayPath(
      normalizedFilename,
      projectWorkspaceDir ?? sessionCwd,
      projectWorkspaceDir
    );
  }
  if (Array.isArray(args.paths) && args.paths.length > 0) {
    const shown = args.paths
      .filter((p): p is string => typeof p === "string")
      .map((p) => {
        let normalizedItem = p;
        if (sessionCwd && projectWorkspaceDir) {
          const tempObj: Record<string, unknown> = { path: p };
          rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, projectWorkspaceDir);
          normalizedItem = String(tempObj.path);
        }
        return compactDisplayPath(normalizedItem, sessionCwd, projectWorkspaceDir);
      });
    if (shown.length > 0) return shown.join(", ");
  }
  if (typeof args.pattern === "string") {
    return args.pattern;
  }
  if (typeof args.url === "string") {
    return args.url;
  }
  if (typeof args.element === "string" && args.element.trim()) {
    return typeof args.text === "string" && args.text.trim()
      ? `${args.element} ← "${args.text.slice(0, 28)}"`
      : args.element;
  }
  if (typeof args.target === "string" && args.target.trim()) {
    return args.target;
  }
  const keys = Object.keys(args);
  if (keys.length === 0) return ".";
  const preview = JSON.stringify(args);
  return preview.length > 72 ? `${preview.slice(0, 72)}…` : preview;
}

export function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "type" in part) {
        const typed = part as { type: string; text?: string };
        if (typed.type === "text" && typeof typed.text === "string") {
          return typed.text;
        }
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function extractImagesFromContent(
  content: unknown
): Array<{ mimeType: string; data: string }> {
  if (!Array.isArray(content)) return [];
  const images: Array<{ mimeType: string; data: string }> = [];
  for (const part of content) {
    if (part && typeof part === "object" && "type" in part) {
      const typed = part as { type: string; mimeType?: string; data?: string };
      if (
        typed.type === "image" &&
        typeof typed.data === "string" &&
        typed.data.length > 0
      ) {
        images.push({
          mimeType: typeof typed.mimeType === "string" ? typed.mimeType : "image/png",
          data: typed.data,
        });
      }
    }
  }
  return images;
}

function normalizeSkillDisplayPrefix(rawText: string): string {
  const skillParsed = parseSkillBlock(rawText);
  if (skillParsed) {
    const suffix = skillParsed.userMessage ? ` ${skillParsed.userMessage}` : "";
    return `/${skillParsed.name}${suffix}`;
  }
  if (rawText.startsWith("/skill:")) {
    return `/${rawText.slice("/skill:".length)}`;
  }
  return rawText;
}

export function cleanUserDisplayText(rawText: string): string {
  const normalized = normalizeSkillDisplayPrefix(rawText);
  return extractAttachmentsAndCleanText(normalized, []).cleanText;
}

export function projectUserContent(
  content: unknown,
  projectWorkspaceDir?: string
): { cleanText: string; attachments?: UiMessageAttachment[] } {
  const rawText = extractTextFromContent(content);
  const rawImages = extractImagesFromContent(content);
  const normalized = normalizeSkillDisplayPrefix(rawText);
  const { cleanText, attachments } = extractAttachmentsAndCleanText(
    normalized,
    rawImages,
    projectWorkspaceDir
  );
  return {
    cleanText,
    attachments: attachments.length > 0 ? attachments : undefined,
  };
}

interface MessageWithEntryMeta {
  msg: AgentMessage;
  entryId?: string;
  entryTimestamp?: string;
}

function messageSignature(m: AgentMessage): string {
  const role = m.role;
  const ts = (m as { timestamp?: number }).timestamp ?? "";
  const tcId = role === "toolResult" ? ((m as { toolCallId?: string }).toolCallId ?? "") : "";
  const txt = extractTextFromContent((m as { content?: unknown }).content);
  return `${role}|${ts}|${tcId}|${txt}`;
}

function isMeaningfulAssistantMessage(m: AgentMessage): boolean {
  if (m.role !== "assistant") return false;
  const aMsg = m as {
    content?: Array<{ type: string; text?: string; thinking?: string }>;
    stopReason?: string;
    errorMessage?: string;
  };
  if (aMsg.errorMessage || aMsg.stopReason === "aborted" || aMsg.stopReason === "error") {
    return true;
  }
  const arr = Array.isArray(aMsg.content) ? aMsg.content : [];
  for (const b of arr) {
    if (b.type === "toolCall") return true;
    if (b.type === "text" && b.text?.trim()) return true;
    if (b.type === "thinking" && b.thinking?.trim()) return true;
  }
  return false;
}

export function projectSessionTranscript(
  sessionManager: SessionManager,
  liveMessages: AgentMessage[],
  sessionCwd: string,
  reportsDir: string,
  isSessionStreaming = false,
  projectWorkspaceDir?: string
): UiChatMessage[] {
  const effectiveWorkspaceDir = projectWorkspaceDir
    ? path.resolve(projectWorkspaceDir)
    : path.dirname(path.resolve(reportsDir));
  const casesDir = path.join(effectiveWorkspaceDir, "cases");
  const projection = sessionManager.buildSessionProjection();
  const revisionMap: Map<string, UserRevisionInfo> = computeUserRevisionMap(sessionManager);

  const items: MessageWithEntryMeta[] = [];
  for (const pe of projection.entries) {
    for (const m of pe.messages) {
      items.push({
        msg: m,
        entryId: pe.sourceEntry.id,
        entryTimestamp: pe.sourceEntry.timestamp,
      });
    }
  }

  // Merge any unpersisted tail messages from `liveMessages` (`record.session.messages`)
  // for BOTH empty sessions and sessions that already have historical turns (since Pi SDK
  // emits `agent_start` / `message_start` / `message_end` BEFORE `sessionManager.appendMessage`).
  if (liveMessages.length > 0) {
    if (items.length === 0) {
      for (const m of liveMessages) {
        items.push({ msg: m });
      }
    } else {
      const lastPersisted = items[items.length - 1].msg;
      const lastSig = messageSignature(lastPersisted);
      let matchIdx = -1;
      for (let i = liveMessages.length - 1; i >= 0; i--) {
        if (liveMessages[i] === lastPersisted || messageSignature(liveMessages[i]) === lastSig) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx >= 0) {
        for (let k = matchIdx + 1; k < liveMessages.length; k++) {
          items.push({ msg: liveMessages[k] });
        }
      } else if (liveMessages.length > projection.messages.length) {
        const existingSigs = new Set(items.map((it) => messageSignature(it.msg)));
        for (let k = projection.messages.length; k < liveMessages.length; k++) {
          const m = liveMessages[k];
          if (!existingSigs.has(messageSignature(m))) {
            items.push({ msg: m });
          }
        }
      }
    }
  }

  const toolResultById = new Map<
    string,
    {
      text: string;
      isError: boolean;
      durationMs?: number;
      timestamp?: number;
      badges?: UiToolBadge[];
    }
  >();

  for (const { msg } of items) {
    if (msg.role === "toolResult") {
      const tr = msg as {
        toolCallId: string;
        content: unknown;
        isError: boolean;
        durationMs?: number;
        timestamp?: number;
        details?: { badges?: unknown };
      };
      const rawBadges = tr.details?.badges;
      const badges = Array.isArray(rawBadges)
        ? rawBadges.filter(
            (b): b is UiToolBadge =>
              Boolean(b) &&
              typeof b === "object" &&
              typeof (b as UiToolBadge).label === "string" &&
              typeof (b as UiToolBadge).tone === "string"
          )
        : undefined;
      toolResultById.set(tr.toolCallId, {
        text: extractTextFromContent(tr.content),
        isError: Boolean(tr.isError),
        durationMs: tr.durationMs,
        timestamp: tr.timestamp,
        badges: badges && badges.length > 0 ? badges : undefined,
      });
    }
  }

  // Precompute whether each meaningful assistant item is the final assistant step of its user turn,
  // and whether it belongs to the final user turn of the transcript.
  const isLastAssistantInTurn = new Array<boolean>(items.length).fill(false);
  const isInFinalUserTurn = new Array<boolean>(items.length).fill(false);
  let seenAssistantSinceNextUser = false;
  let seenAnyUserFromTail = false;

  for (let i = items.length - 1; i >= 0; i--) {
    const m = items[i].msg;
    if (!seenAnyUserFromTail) {
      isInFinalUserTurn[i] = true;
    }
    if (m.role === "user") {
      seenAssistantSinceNextUser = false;
      seenAnyUserFromTail = true;
    } else if (isMeaningfulAssistantMessage(m)) {
      if (!seenAssistantSinceNextUser) {
        isLastAssistantInTurn[i] = true;
        seenAssistantSinceNextUser = true;
      }
    }
  }

  const uiMessages: UiChatMessage[] = [];
  let currentOwnerUserEntryId: string | undefined;
  let currentOwnerUserText: string | undefined;
  let currentTurnKey = 0;
  let prevAssistantTurnKey = -1;
  let currentTurnStartMs: number | undefined;
  let currentTurnEndMs: number | undefined;
  let currentTurnToolDurationSumMs = 0;

  items.forEach(({ msg, entryId, entryTimestamp }, idx) => {
    if (msg.role === "user") {
      const { cleanText, attachments } = projectUserContent(
        (msg as { content: unknown }).content,
        projectWorkspaceDir
      );
      if (!cleanText.trim() && (!attachments || attachments.length === 0)) return;
      const rev = entryId ? revisionMap.get(entryId) : undefined;
      currentOwnerUserEntryId = entryId;
      currentOwnerUserText = cleanText;
      currentTurnKey += 1;
      currentTurnStartMs = undefined;
      currentTurnEndMs = undefined;
      currentTurnToolDurationSumMs = 0;

      const tsMs = (msg as { timestamp?: number }).timestamp;
      const isoTs = tsMs ? new Date(tsMs).toISOString() : entryTimestamp ?? new Date().toISOString();

      uiMessages.push({
        id: entryId ?? `user-${idx}`,
        entryId,
        role: "user",
        text: cleanText,
        attachments,
        timestamp: isoTs,
        activeRevision: rev?.activeRevision,
        revisionCount: rev?.revisionCount,
        siblingEntryIds: rev?.siblingEntryIds,
      });
    } else if (msg.role === "assistant") {
      const aMsg = msg as {
        content: Array<
          | { type: "text"; text: string }
          | { type: "thinking"; thinking: string }
          | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
        >;
        stopReason?: string;
        errorMessage?: string;
        timestamp?: number;
      };
      const contentArr = Array.isArray(aMsg.content) ? aMsg.content : [];
      const textBlocks = contentArr
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      const thinkingBlocks = contentArr
        .filter((b): b is { type: "thinking"; thinking: string } => b.type === "thinking")
        .map((b) => b.thinking)
        .join("\n")
        .trim();

      const turnSettled = !isInFinalUserTurn[idx] || !isSessionStreaming;
      const isTailStepOfTurn = isLastAssistantInTurn[idx];
      const stepStartMs =
        aMsg.timestamp ?? (entryTimestamp ? Date.parse(entryTimestamp) : Date.now());
      const stepIsoTs = new Date(stepStartMs).toISOString();

      let sawAbortedToolResult = false;
      let stepMaxToolEndMs = stepStartMs;
      let stepToolDurSum = 0;

      const toolCards: UiToolCard[] = contentArr
        .filter(
          (
            b
          ): b is {
            type: "toolCall";
            id: string;
            name: string;
            arguments: Record<string, unknown>;
          } => b.type === "toolCall"
        )
        .map((tc) => {
          const argsObj = tc.arguments ?? {};
          const tr = toolResultById.get(tc.id);
          const trAborted = Boolean(tr?.isError && isAbortErrorText(tr.text));
          if (trAborted) {
            sawAbortedToolResult = true;
          }
          const isBlocked = Boolean(tr?.isError && tr.text.includes("拦截"));
          let reportFilePath: string | undefined;
          if (
            (tc.name === "write" || tc.name === "edit") &&
            !tr?.isError &&
            typeof argsObj.path === "string"
          ) {
            const tempObj: Record<string, unknown> = { path: argsObj.path };
            rewriteWorkspaceAliasInToolArgs(tempObj, sessionCwd, effectiveWorkspaceDir);
            const resolved = resolveCanonicalCandidate(String(tempObj.path), sessionCwd);
            if (resolved.toLowerCase().endsWith(".md")) {
              reportFilePath =
                anchorCanonicalFileInDir(resolved, reportsDir) ??
                anchorCanonicalFileInDir(resolved, casesDir);
            }
          }

          const isUnfinishedAborted =
            !tr && (aMsg.stopReason === "aborted" || (turnSettled && isTailStepOfTurn));

          let status: UiToolCard["status"];
          if (!tr) {
            status = isUnfinishedAborted ? "aborted" : "running";
          } else if (trAborted) {
            status = "aborted";
          } else if (isBlocked) {
            status = "blocked";
          } else if (tr.isError) {
            status = "error";
          } else {
            status = "done";
          }

          if (tr?.durationMs !== undefined && tr.durationMs > 0) {
            stepToolDurSum += tr.durationMs;
          }
          const tcEndMs = tr?.timestamp ?? (tr?.durationMs ? stepStartMs + tr.durationMs : stepStartMs);
          if (tcEndMs > stepMaxToolEndMs) {
            stepMaxToolEndMs = tcEndMs;
          }

          const safePreviewObj =
            tc.name === "http_probe" ? redactHttpProbeArgsForPreview(argsObj) : argsObj;

          return {
            toolCallId: tc.id,
            toolName: tc.name,
            status,
            summary: formatToolArgsSummary(tc.name, argsObj, sessionCwd, projectWorkspaceDir),
            argsPreview: JSON.stringify(safePreviewObj, null, 2),
            resultPreview: tr?.text.slice(0, 1200),
            reportFilePath,
            badges: tr?.badges,
            durationMs: tr?.durationMs,
            startedAt: stepIsoTs,
            completedAt: tr ? new Date(tcEndMs).toISOString() : undefined,
          };
        });

      // Detect both LLM-stream abort (`stopReason === "aborted"`) and mid-tool-execution abort
      // (`stopReason === "toolUse"` on the final step of a settled turn / `"Operation aborted"` toolResult)
      const isToolStepInterrupted =
        isTailStepOfTurn &&
        turnSettled &&
        (sawAbortedToolResult || aMsg.stopReason === "toolUse");

      const isAborted = aMsg.stopReason === "aborted" || isToolStepInterrupted;
      const isError = !isAborted && aMsg.stopReason === "error";

      if (
        !textBlocks &&
        !thinkingBlocks &&
        toolCards.length === 0 &&
        !aMsg.errorMessage &&
        !isAborted &&
        !isError
      ) {
        return;
      }

      // Separate intermediate work process (`workSteps`) from final user-facing answer (`text`):
      // - Every `thinkingBlocks` enters `workSteps` (`kind: "thinking"`).
      // - If this sub-step calls tools OR is followed by further assistant sub-steps in the same turn,
      //   any `textBlocks` is an intermediate commentary (`kind: "commentary"`), followed by `toolCards`.
      // - ONLY when `isTailStepOfTurn && toolCards.length === 0` does `textBlocks` become `msg.text`.
      const isIntermediateWorkStep = toolCards.length > 0 || !isTailStepOfTurn;
      const stepWorkSteps: UiWorkStep[] = [];

      if (thinkingBlocks) {
        stepWorkSteps.push({
          id: `think-${entryId ?? idx}`,
          kind: "thinking",
          text: thinkingBlocks,
          isStreaming: false,
        });
      }

      let stepFinalText = "";
      if (isIntermediateWorkStep) {
        if (textBlocks) {
          stepWorkSteps.push({
            id: `comm-${entryId ?? idx}`,
            kind: "commentary",
            text: textBlocks,
            timestamp: stepIsoTs,
          });
        }
        for (const card of toolCards) {
          stepWorkSteps.push({
            id: `tool-${card.toolCallId}`,
            kind: "tool",
            card,
          });
        }
      } else {
        stepFinalText = textBlocks;
      }

      const stepEndMs = Math.max(stepMaxToolEndMs, stepStartMs + stepToolDurSum);
      currentTurnToolDurationSumMs += stepToolDurSum;

      // Whole-turn unification (`projectTurnProcess`): merge ALL assistant sub-steps within the
      // same `currentTurnKey` into ONE `UiChatMessage (role: "assistant")`.
      const prev = uiMessages[uiMessages.length - 1];
      const isSameTurnAssistant =
        prev !== undefined &&
        prev.role === "assistant" &&
        prevAssistantTurnKey === currentTurnKey;

      if (isSameTurnAssistant) {
        // Keep `prev.id` untouched for stable React key across streaming/settled states,
        // while advancing `prev.entryId` to the latest persisted entry of this turn so
        // `Fork` captures the complete multi-step tool chain + final answer.
        if (entryId) {
          prev.entryId = entryId;
        }

        if (prev.text) {
          prev.workSteps = [
            ...(prev.workSteps ?? []),
            {
              id: `comm-demoted-${idx}`,
              kind: "commentary",
              text: prev.text,
              timestamp: prev.timestamp,
            },
          ];
          prev.text = "";
        }

        if (stepWorkSteps.length > 0) {
          prev.workSteps = [...(prev.workSteps ?? []), ...stepWorkSteps];
        }

        if (thinkingBlocks) {
          prev.thinkingText = prev.thinkingText
            ? `${prev.thinkingText}\n\n${thinkingBlocks}`
            : thinkingBlocks;
        }
        if (toolCards.length > 0) {
          prev.toolCards = [...(prev.toolCards ?? []), ...toolCards];
        }
        if (stepFinalText) {
          prev.text = stepFinalText;
        }

        if (prev.workSteps && prev.workSteps.length > 0) {
          if (currentTurnStartMs === undefined) {
            currentTurnStartMs = stepStartMs;
          }
          currentTurnEndMs = Math.max(currentTurnEndMs ?? stepEndMs, stepEndMs);
          prev.workStartedAt = new Date(currentTurnStartMs).toISOString();
          prev.workEndedAt = new Date(currentTurnEndMs).toISOString();
          prev.workDurationMs = Math.max(
            currentTurnEndMs - currentTurnStartMs,
            currentTurnToolDurationSumMs
          );
        }

        if (isAborted) prev.isAborted = true;
        if (isError) prev.isError = true;
        if (aMsg.errorMessage) prev.errorMessage = aMsg.errorMessage;
        prev.timestamp = stepIsoTs;
        return;
      }

      prevAssistantTurnKey = currentTurnKey;
      const hasWork = stepWorkSteps.length > 0;
      if (hasWork) {
        currentTurnStartMs = stepStartMs;
        currentTurnEndMs = stepEndMs;
      }

      uiMessages.push({
        id: entryId ?? `assistant-${idx}`,
        entryId,
        ownerUserEntryId: currentOwnerUserEntryId,
        ownerUserText: currentOwnerUserText,
        role: "assistant",
        text: stepFinalText,
        thinkingText: thinkingBlocks || undefined,
        toolCards: toolCards.length > 0 ? toolCards : undefined,
        workSteps: hasWork ? stepWorkSteps : undefined,
        workStartedAt: hasWork ? new Date(stepStartMs).toISOString() : undefined,
        workEndedAt: hasWork ? new Date(stepEndMs).toISOString() : undefined,
        workDurationMs: hasWork
          ? Math.max(stepEndMs - stepStartMs, currentTurnToolDurationSumMs)
          : undefined,
        timestamp: stepIsoTs,
        isError,
        isAborted,
        errorMessage: aMsg.errorMessage,
      });
    }
  });

  return uiMessages;
}
