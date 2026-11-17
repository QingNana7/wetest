import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { parseSkillBlock } from "@earendil-works/pi-coding-agent";
import type { UiChatMessage, UiToolCard } from "../shared/ipc-types.js";

export function formatToolArgsSummary(toolName: string, args: Record<string, unknown>): string {
  if (typeof args.path === "string") {
    if (toolName === "grep" && typeof args.pattern === "string") {
      return `${args.pattern} · ${args.path}`;
    }
    return args.path;
  }
  if (typeof args.pattern === "string") {
    return args.pattern;
  }
  if (typeof args.url === "string") {
    return args.url;
  }
  const keys = Object.keys(args);
  if (keys.length === 0) return "当前项目根目录";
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

export function projectTranscriptMessages(
  rawMessages: AgentMessage[],
  sessionCwd: string,
  reportsDir: string
): UiChatMessage[] {
  const toolResultById = new Map<
    string,
    { text: string; isError: boolean; durationMs?: number; timestamp?: number }
  >();

  for (const msg of rawMessages) {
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

  const uiMessages: UiChatMessage[] = [];

  rawMessages.forEach((msg, idx) => {
    if (msg.role === "user") {
      const rawText = extractTextFromContent((msg as { content: unknown }).content);
      if (!rawText.trim()) return;
      uiMessages.push({
        id: `user-${idx}`,
        role: "user",
        text: cleanUserDisplayText(rawText),
        timestamp: new Date(
          (msg as { timestamp?: number }).timestamp ?? Date.now()
        ).toISOString(),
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

          return {
            toolCallId: tc.id,
            toolName: tc.name,
            status: !tr ? "running" : isBlocked ? "blocked" : tr.isError ? "error" : "done",
            summary: formatToolArgsSummary(tc.name, argsObj),
            argsPreview: JSON.stringify(argsObj, null, 2),
            resultPreview: tr?.text.slice(0, 1200),
            reportFilePath,
            durationMs: tr?.durationMs,
            startedAt: new Date(aMsg.timestamp ?? Date.now()).toISOString(),
          };
        });

      if (!textBlocks && !thinkingBlocks && toolCards.length === 0 && !aMsg.errorMessage) {
        return;
      }

      uiMessages.push({
        id: `assistant-${idx}`,
        role: "assistant",
        text: textBlocks || (aMsg.errorMessage ? `⚠️ ${aMsg.errorMessage}` : ""),
        thinkingText: thinkingBlocks || undefined,
        toolCards: toolCards.length > 0 ? toolCards : undefined,
        timestamp: new Date(aMsg.timestamp ?? Date.now()).toISOString(),
        isError: aMsg.stopReason === "error",
      });
    }
  });

  return uiMessages;
}
