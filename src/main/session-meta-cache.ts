import fs from "node:fs";
import path from "node:path";
import { cleanUserDisplayText, extractTextFromContent } from "./transcript-projector.js";

export interface ParsedSessionMetadata {
  id: string;
  sessionName?: string;
  firstUserText: string;
  messageCount: number;
  modelLabel?: string;
  updatedAt: string;
}

interface CacheRecord {
  size: number;
  mtimeMs: number;
  ino: number;
  meta: ParsedSessionMetadata;
}

function normalizeCacheKey(sessionFile: string): string {
  const resolved = path.resolve(sessionFile);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Lightweight in-memory metadata cache for Pi `.jsonl` session files.
 *
 * Windows compatibility rule:
 * - Primary Map key MUST be `path.resolve(sessionFile)` (normalized on win32),
 *   never `ino`, because `fs.statSync` on Windows can report `ino === 0` across files.
 * - `(size, mtimeMs, ino)` is used strictly for cache-invalidation comparison.
 */
export class SessionMetaCache {
  private readonly entries = new Map<string, CacheRecord>();

  readSessionMeta(sessionFile: string): ParsedSessionMetadata | null {
    const resolved = path.resolve(sessionFile);
    if (!fs.existsSync(resolved)) {
      this.remove(resolved);
      return null;
    }

    let st: fs.Stats;
    try {
      st = fs.statSync(resolved);
    } catch {
      return null;
    }

    const key = normalizeCacheKey(resolved);
    const hit = this.entries.get(key);
    if (
      hit &&
      hit.size === st.size &&
      hit.mtimeMs === st.mtimeMs &&
      hit.ino === st.ino
    ) {
      return hit.meta;
    }

    const parsed = this.parseJsonlFile(resolved, st.mtimeMs);
    this.entries.set(key, {
      size: st.size,
      mtimeMs: st.mtimeMs,
      ino: st.ino,
      meta: parsed,
    });
    return parsed;
  }

  listDirectorySessions(sessionsDir: string): Array<{ filePath: string; meta: ParsedSessionMetadata }> {
    if (!fs.existsSync(sessionsDir)) return [];
    let files: string[];
    try {
      files = fs.readdirSync(sessionsDir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      return [];
    }

    const results: Array<{ filePath: string; meta: ParsedSessionMetadata }> = [];
    for (const name of files) {
      const fullPath = path.resolve(sessionsDir, name);
      const meta = this.readSessionMeta(fullPath);
      if (meta) {
        results.push({ filePath: fullPath, meta });
      }
    }
    return results;
  }

  invalidate(sessionFile: string): void {
    this.entries.delete(normalizeCacheKey(sessionFile));
  }

  remove(sessionFile: string): void {
    this.entries.delete(normalizeCacheKey(sessionFile));
  }

  private parseJsonlFile(filePath: string, mtimeMs: number): ParsedSessionMetadata {
    const fallbackId = path.basename(filePath, ".jsonl");
    let id = fallbackId;
    let sessionName: string | undefined;
    let firstUserText = "";
    let messageCount = 0;
    let modelLabel: string | undefined;

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      const lines = raw.split(/\r?\n/);

      for (const line of lines) {
        if (!line.trim()) continue;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const entryType = obj.type;
        if (entryType === "session" && typeof obj.id === "string") {
          id = obj.id;
        } else if (entryType === "session_info" && typeof obj.name === "string" && obj.name.trim()) {
          sessionName = obj.name.trim();
        } else if (
          entryType === "model_change" &&
          typeof obj.provider === "string" &&
          typeof obj.modelId === "string"
        ) {
          modelLabel = `${obj.provider}/${obj.modelId}`;
        } else if (entryType === "message" && obj.message && typeof obj.message === "object") {
          const msg = obj.message as {
            role?: string;
            content?: unknown;
            provider?: string;
            model?: string;
          };
          if (msg.role === "user") {
            messageCount += 1;
            if (!firstUserText) {
              const extracted = cleanUserDisplayText(extractTextFromContent(msg.content)).trim();
              if (extracted) {
                firstUserText = extracted;
              }
            }
          } else if (msg.role === "assistant") {
            messageCount += 1;
            if (typeof msg.provider === "string" && typeof msg.model === "string") {
              modelLabel = `${msg.provider}/${msg.model}`;
            }
          }
        }
      }
    } catch {
      // Return safe fallback metadata if file is mid-write
    }

    return {
      id,
      sessionName,
      firstUserText,
      messageCount,
      modelLabel,
      updatedAt: new Date(mtimeMs).toISOString(),
    };
  }
}
