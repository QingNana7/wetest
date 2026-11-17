import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { parseSkillBlock, type SessionManager } from "@earendil-works/pi-coding-agent";
import type { UiChatMessage, UiToolCard } from "../shared/ipc-types.js";
import { computeUserRevisionMap, type UserRevisionInfo } from "./session-tree-ops.js";

function compactDisplayPath(rawPath: string, sessionCwd?: string): string {
  if (!sessionCwd) return rawPath;
  const resolvedCwd = path.resolve(sessionCwd);
  const resolvedTarget = path.resolve(resolvedCwd, rawPath);
  const rel = path.relative(resolvedCwd, resolvedTarget);
  if (!rel) return ".";
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel;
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
  sessionCwd?: string
): string {
  if (typeof args.path === "string") {
    const shownPath = compactDisplayPath(args.path, sessionCwd);
    if (toolName === "grep" && typeof args.pattern === "string") {
      return `${args.pattern} · ${shownPath}`;
    }
    return shownPath;
  }
  if (typeof args.pattern === "string") {
    return args.pattern;
  }
  if (typeof args.url === "string") {
    return args.url;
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

export function cleanUserDisplayText(rawText: string): string {
  const skillParsed = parseSkillBlock(rawText);
  if (skillParsed) {
    const suffix = skillParsed.userMessage ? ` ${skillParsed.userMessage}` : "";
    return `/${skillParsed.name}${suffix}`;
  }
  return rawText;
}

interface MessageWithEntryMeta {
  msg: AgentMessage;
  entryId?: string;
  entryTimestamp?: string;
}

export function projectSessionTranscript(
  sessionManager: SessionManager,
  liveMessages: AgentMessage[],
  sessionCwd: string,
  reportsDir: string,
  isSessionStreaming = false
): UiChatMessage[] {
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

  // Fallback if an unpersisted preflight message exists in memory before appendMessage
  if (items.length === 0 && liveMessages.length > 0) {
    for (const m of liveMessages) {
      items.push({ msg: m });
    }
  }

  const toolResultById = new Map<
    string,
    { text: string; isError: boolean; durationMs?: number; timestamp?: number }
  >();

  for (const { msg } of items) {
    if (msg.role === "toolResult") {
      const tr = msg as {
        toolCallId: string;
        content: unknown;
        isError: boolean;
        durationMs?: number;
        timestamp?: number;
      };
      toolResultById.set(tr.toolCallId, {
        text: extractTextFromContent(tr.content),
        isError: Boolean(tr.isError),
        durationMs: tr.durationMs,
        timestamp: tr.timestamp,
      });
    }
  }

  // Precompute whether each assistant item is the final assistant step of its user turn,
  // and whether it belongs to the final user turn of the transcript.
  const isLastAssistantInTurn = new Array<boolean>(items.length).fill(false);
  const isInFinalUserTurn = new Array<boolean>(items.length).fill(false);
  let seenAssistantSinceNextUser = false;
  let seenAnyUserFromTail = false;

  for (let i = items.length - 1; i >= 0; i--) {
    const role = items[i].msg.role;
    if (!seenAnyUserFromTail) {
      isInFinalUserTurn[i] = true;
    }
    if (role === "user") {
      seenAssistantSinceNextUser = false;
      seenAnyUserFromTail = true;
    } else if (role === "assistant") {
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

  items.forEach(({ msg, entryId, entryTimestamp }, idx) => {
    if (msg.role === "user") {
      const rawText = extractTextFromContent((msg as { content: unknown }).content);
      if (!rawText.trim()) return;
      const cleanText = cleanUserDisplayText(rawText);
      const rev = entryId ? revisionMap.get(entryId) : undefined;
      currentOwnerUserEntryId = entryId;
      currentOwnerUserText = cleanText;
      currentTurnKey += 1;

      const tsMs = (msg as { timestamp?: number }).timestamp;
      const isoTs = tsMs ? new Date(tsMs).toISOString() : entryTimestamp ?? new Date().toISOString();

      uiMessages.push({
        id: entryId ?? `user-${idx}`,
        entryId,
        role: "user",
        text: cleanText,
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

      let sawAbortedToolResult = false;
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
            const resolved = path.resolve(sessionCwd, argsObj.path);
            if (resolved.startsWith(reportsDir) && resolved.endsWith(".md")) {
              reportFilePath = resolved;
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

          return {
            toolCallId: tc.id,
            toolName: tc.name,
            status,
            summary: formatToolArgsSummary(tc.name, argsObj, sessionCwd),
            argsPreview: JSON.stringify(argsObj, null, 2),
            resultPreview: tr?.text.slice(0, 1200),
            reportFilePath,
            durationMs: tr?.durationMs,
            startedAt: new Date(aMsg.timestamp ?? Date.now()).toISOString(),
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

      // Cross-step aggregation: merge consecutive prose-free tool/thinking steps within the same user turn
      const prev = uiMessages[uiMessages.length - 1];
      const canMergeIntoPrev =
        prev !== undefined &&
        prev.role === "assistant" &&
        prevAssistantTurnKey === currentTurnKey &&
        !prev.text &&
        !prev.isAborted &&
        !prev.isError;

      if (canMergeIntoPrev) {
        if (thinkingBlocks) {
          prev.thinkingText = prev.thinkingText
            ? `${prev.thinkingText}\n\n${thinkingBlocks}`
            : thinkingBlocks;
        }
        if (toolCards.length > 0) {
          prev.toolCards = [...(prev.toolCards ?? []), ...toolCards];
        }
        if (textBlocks) {
          prev.text = textBlocks;
        }
        if (isAborted) prev.isAborted = true;
        if (isError) prev.isError = true;
        if (aMsg.errorMessage) prev.errorMessage = aMsg.errorMessage;
        prev.timestamp = new Date(aMsg.timestamp ?? Date.now()).toISOString();
        return;
      }

      prevAssistantTurnKey = currentTurnKey;
      uiMessages.push({
        id: entryId ?? `assistant-${idx}`,
        entryId,
        ownerUserEntryId: currentOwnerUserEntryId,
        ownerUserText: currentOwnerUserText,
        role: "assistant",
        text: textBlocks,
        thinkingText: thinkingBlocks || undefined,
        toolCards: toolCards.length > 0 ? toolCards : undefined,
        timestamp: new Date(aMsg.timestamp ?? Date.now()).toISOString(),
        isError,
        isAborted,
        errorMessage: aMsg.errorMessage,
      });
    }
  });

  return uiMessages;
}
