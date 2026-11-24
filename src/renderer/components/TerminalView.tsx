import React, { useCallback, useEffect, useRef, useState } from "react";
import { RotateCw, ShieldCheck, Square, Trash2 } from "lucide-react";
import type {
  ProjectProfile,
  TerminalOutputChunk,
  TerminalSessionState,
} from "../../shared/ipc-types.js";
import { ThemedSelectDropdown } from "./ThemedSelectDropdown.js";

interface AnsiSpan {
  text: string;
  fgVar?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const SGR_FG_VARS: Record<number, string> = {
  30: "var(--ds-ansi-black)",
  31: "var(--ds-ansi-red)",
  32: "var(--ds-ansi-green)",
  33: "var(--ds-ansi-yellow)",
  34: "var(--ds-ansi-blue)",
  35: "var(--ds-ansi-magenta)",
  36: "var(--ds-ansi-cyan)",
  37: "var(--ds-ansi-white)",
  90: "var(--ds-ansi-bright-black)",
  91: "var(--ds-ansi-bright-red)",
  92: "var(--ds-ansi-bright-green)",
  93: "var(--ds-ansi-bright-yellow)",
  94: "var(--ds-ansi-bright-blue)",
  95: "var(--ds-ansi-bright-magenta)",
  96: "var(--ds-ansi-bright-cyan)",
  97: "var(--ds-ansi-bright-white)",
};

function map256ColorToToken(idx: number): string | undefined {
  if (idx < 0 || idx > 255) return undefined;
  if (idx < 8) return SGR_FG_VARS[30 + idx];
  if (idx < 16) return SGR_FG_VARS[90 + (idx - 8)];
  if (idx >= 232) {
    return idx >= 244 ? "var(--ds-ansi-white)" : "var(--ds-ansi-bright-black)";
  }
  const cube = idx - 16;
  const r = Math.floor(cube / 36);
  const g = Math.floor((cube % 36) / 6);
  const b = cube % 6;
  if (r > g && r > b) return r >= 4 ? "var(--ds-ansi-bright-red)" : "var(--ds-ansi-red)";
  if (g > r && g > b) return g >= 4 ? "var(--ds-ansi-bright-green)" : "var(--ds-ansi-green)";
  if (b > r && b > g) return b >= 4 ? "var(--ds-ansi-bright-blue)" : "var(--ds-ansi-blue)";
  if (r >= 3 && g >= 3 && b <= 1) return "var(--ds-ansi-yellow)";
  if (g >= 3 && b >= 3 && r <= 1) return "var(--ds-ansi-cyan)";
  if (r >= 3 && b >= 3 && g <= 1) return "var(--ds-ansi-magenta)";
  return "var(--ds-ansi-white)";
}

function normalizeCarriageReturns(raw: string): string {
  const cleaned = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[A-LN-Z`a-ln-z]/g, "");

  return cleaned
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const parts = line.split("\r");
      let current = "";
      for (const seg of parts) {
        if (!seg) continue;
        current = seg + current.slice(seg.length);
      }
      return current || parts[parts.length - 1] || "";
    })
    .join("\n");
}

export function parseAnsiToSpans(input: string): AnsiSpan[] {
  const normalized = normalizeCarriageReturns(input);
  const spans: AnsiSpan[] = [];
  const regex = /\x1b\[([0-9;]*)m/g;

  let fgVar: string | undefined;
  let bold = false;
  let dim = false;
  let italic = false;
  let underline = false;

  let lastIdx = 0;
  let match: RegExpExecArray | null;

  const pushText = (text: string) => {
    if (!text) return;
    spans.push({ text, fgVar, bold, dim, italic, underline });
  };

  while ((match = regex.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      pushText(normalized.slice(lastIdx, match.index));
    }
    lastIdx = regex.lastIndex;

    const codes = (match[1] || "0")
      .split(";")
      .map((s) => (s === "" ? 0 : Number(s)));

    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 0) {
        fgVar = undefined;
        bold = false;
        dim = false;
        italic = false;
        underline = false;
      } else if (code === 1) {
        bold = true;
      } else if (code === 2) {
        dim = true;
      } else if (code === 3) {
        italic = true;
      } else if (code === 4) {
        underline = true;
      } else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 23) {
        italic = false;
      } else if (code === 24) {
        underline = false;
      } else if (code === 39) {
        fgVar = undefined;
      } else if (SGR_FG_VARS[code]) {
        fgVar = SGR_FG_VARS[code];
      } else if (code === 38 && codes[i + 1] === 5 && typeof codes[i + 2] === "number") {
        fgVar = map256ColorToToken(codes[i + 2]);
        i += 2;
      }
    }
  }

  if (lastIdx < normalized.length) {
    pushText(normalized.slice(lastIdx));
  }

  return spans;
}

interface TerminalEntry {
  id: number;
  stream: TerminalOutputChunk["stream"] | "command";
  spans: AnsiSpan[];
}

const MAX_TERMINAL_ENTRIES = 500;
const MAX_CMD_HISTORY = 100;
const DEFAULT_TERMINAL_ID = "term-1";

const historyByCompositeKey = new Map<string, string[]>();
const cmdDraftByCompositeKey = new Map<string, string>();
const scrollTopByCompositeKey = new Map<string, number>();

export function clearTerminalClientCache(projectKey: string, terminalId: string): void {
  const compositeKey = `${projectKey}::${terminalId}`;
  historyByCompositeKey.delete(compositeKey);
  cmdDraftByCompositeKey.delete(compositeKey);
  scrollTopByCompositeKey.delete(compositeKey);
}

interface TerminalViewProps {
  activeProject: ProjectProfile | null;
  terminalId?: string;
  isActive?: boolean;
  onCommandSubmitted?: () => void;
  onToast: (msg: string) => void;
}

export const TerminalView: React.FC<TerminalViewProps> = ({
  activeProject,
  terminalId = DEFAULT_TERMINAL_ID,
  isActive = true,
  onCommandSubmitted,
  onToast,
}) => {
  const projectKey = activeProject?.id ?? "_unbound";
  const resolvedTerminalId = terminalId || DEFAULT_TERMINAL_ID;
  const compositeKey = `${projectKey}::${resolvedTerminalId}`;

  const activeProjectKeyRef = useRef(projectKey);
  activeProjectKeyRef.current = projectKey;
  const activeTerminalIdRef = useRef(resolvedTerminalId);
  activeTerminalIdRef.current = resolvedTerminalId;
  const activeCompositeKeyRef = useRef(compositeKey);
  activeCompositeKeyRef.current = compositeKey;

  const [termState, setTermState] = useState<TerminalSessionState | null>(null);
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [cmdText, setCmdText] = useState(
    () => cmdDraftByCompositeKey.get(compositeKey) ?? ""
  );
  const [history, setHistory] = useState<string[]>(
    () => historyByCompositeKey.get(compositeKey) ?? []
  );
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const draftBeforeHistoryRef = useRef<string>("");
  const lastSeqByCompositeRef = useRef<Record<string, number>>({});

  const entrySeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cmdInputRef = useRef<HTMLInputElement | null>(null);

  const appendLiveChunk = useCallback((chunk: TerminalOutputChunk) => {
    const chunkTermId = chunk.terminalId || DEFAULT_TERMINAL_ID;
    if (
      chunk.projectId !== activeProjectKeyRef.current ||
      chunkTermId !== activeTerminalIdRef.current
    ) {
      return;
    }
    const compKey = `${chunk.projectId}::${chunkTermId}`;
    const prevSeq = lastSeqByCompositeRef.current[compKey] ?? 0;
    if (chunk.seq <= prevSeq) return;
    lastSeqByCompositeRef.current[compKey] = chunk.seq;

    if (chunk.data.includes("\x1b[2J") || chunk.data.includes("\x1bc")) {
      setEntries([]);
      return;
    }
    const spans = parseAnsiToSpans(chunk.data);
    if (spans.length === 0) return;
    const nextId = ++entrySeqRef.current;
    setEntries((prev) => {
      const next = [...prev, { id: nextId, stream: chunk.stream, spans }];
      return next.length > MAX_TERMINAL_ENTRIES
        ? next.slice(next.length - MAX_TERMINAL_ENTRIES)
        : next;
    });
  }, []);

  const hydrateBufferedOutput = useCallback(
    (targetCompositeKey: string, chunks: TerminalOutputChunk[]) => {
      let maxSeq = 0;
      const rebuilt: TerminalEntry[] = [];
      for (const ch of chunks) {
        if (ch.seq > maxSeq) maxSeq = ch.seq;
        if (ch.data.includes("\x1b[2J") || ch.data.includes("\x1bc")) {
          rebuilt.length = 0;
          continue;
        }
        const spans = parseAnsiToSpans(ch.data);
        if (spans.length === 0) continue;
        rebuilt.push({
          id: ++entrySeqRef.current,
          stream: ch.stream,
          spans,
        });
      }
      lastSeqByCompositeRef.current[targetCompositeKey] = maxSeq;
      setEntries(
        rebuilt.length > MAX_TERMINAL_ENTRIES
          ? rebuilt.slice(rebuilt.length - MAX_TERMINAL_ENTRIES)
          : rebuilt
      );
    },
    []
  );

  // Subscribe once to main-process terminal streams
  useEffect(() => {
    const unsubState = window.qaDesktop.onTerminalState((st) => {
      const stTermId = st.terminalId || DEFAULT_TERMINAL_ID;
      if (
        st.projectId === activeProjectKeyRef.current &&
        stTermId === activeTerminalIdRef.current
      ) {
        setTermState(st);
      }
    });
    const unsubOut = window.qaDesktop.onTerminalOutput((chunk) => {
      appendLiveChunk(chunk);
    });

    return () => {
      unsubState();
      unsubOut();
    };
  }, [appendLiveChunk]);

  // Switch active project/terminal view & replay main-process ring buffer losslessly
  useEffect(() => {
    let cancelled = false;
    setHistory(historyByCompositeKey.get(compositeKey) ?? []);
    setCmdText(cmdDraftByCompositeKey.get(compositeKey) ?? "");
    setHistoryCursor(-1);
    draftBeforeHistoryRef.current = "";

    void window.qaDesktop
      .terminalGetState(projectKey, resolvedTerminalId)
      .then(async (st) => {
        if (cancelled || activeCompositeKeyRef.current !== compositeKey) return;
        setTermState(st);
        hydrateBufferedOutput(compositeKey, st.bufferedOutput ?? []);
        if (!st.running) {
          const started = await window.qaDesktop.terminalStart({
            projectId: projectKey,
            terminalId: resolvedTerminalId,
            cwd: activeProject?.rootDir,
          });
          if (!cancelled && activeCompositeKeyRef.current === compositeKey) {
            setTermState(started);
            hydrateBufferedOutput(compositeKey, started.bufferedOutput ?? []);
          }
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeProject?.rootDir, compositeKey, hydrateBufferedOutput, projectKey, resolvedTerminalId]);

  useEffect(() => {
    if (!scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    scrollTopByCompositeKey.set(compositeKey, scrollRef.current.scrollTop);
  }, [compositeKey, entries]);

  useEffect(() => {
    if (!isActive) return;
    const savedScroll = scrollTopByCompositeKey.get(compositeKey);
    if (scrollRef.current && savedScroll !== undefined) {
      scrollRef.current.scrollTop = savedScroll;
    }
    if (!window.getSelection()?.toString()) {
      cmdInputRef.current?.focus({ preventScroll: true });
    }
  }, [compositeKey, isActive]);

  const promptGlyph =
    termState?.shellId === "pwsh" || termState?.shellId === "powershell"
      ? "PS>"
      : termState?.shellId === "cmd"
        ? ">"
        : "$";

  const updateDraftText = (val: string) => {
    setCmdText(val);
    cmdDraftByCompositeKey.set(compositeKey, val);
  };

  const handleRunCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = cmdText;
    const trimmed = raw.trim();

    if (trimmed === "clear" || trimmed === "cls") {
      setEntries([]);
      updateDraftText("");
      setHistoryCursor(-1);
      return;
    }

    if (trimmed) {
      setHistory((prev) => {
        const deduped = prev[prev.length - 1] === trimmed ? prev : [...prev, trimmed];
        const capped =
          deduped.length > MAX_CMD_HISTORY
            ? deduped.slice(deduped.length - MAX_CMD_HISTORY)
            : deduped;
        historyByCompositeKey.set(compositeKey, capped);
        return capped;
      });
    }
    updateDraftText("");
    setHistoryCursor(-1);
    draftBeforeHistoryRef.current = "";

    const echoPrompt = `\x1b[1m\x1b[34m${promptGlyph}\x1b[0m ${raw}\n`;
    const res = await window.qaDesktop.terminalWrite({
      projectId: projectKey,
      terminalId: resolvedTerminalId,
      data: `${raw}\n`,
      echoPrompt,
    });
    if (!res.ok && res.error) {
      onToast(res.error);
      return;
    }
    if (trimmed) {
      onCommandSubmitted?.();
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey && e.key.toLowerCase() === "c") {
      if (!cmdText) {
        e.preventDefault();
        void window.qaDesktop
          .terminalInterrupt(projectKey, resolvedTerminalId)
          .then((st) => {
            setTermState(st);
            onCommandSubmitted?.();
          });
      }
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === "l") {
      e.preventDefault();
      setEntries([]);
      return;
    }

    if (e.key === "ArrowUp") {
      if (history.length === 0) return;
      e.preventDefault();
      if (historyCursor === -1) {
        draftBeforeHistoryRef.current = cmdText;
        const idx = history.length - 1;
        setHistoryCursor(idx);
        updateDraftText(history[idx] ?? "");
      } else if (historyCursor > 0) {
        const idx = historyCursor - 1;
        setHistoryCursor(idx);
        updateDraftText(history[idx] ?? "");
      }
      return;
    }

    if (e.key === "ArrowDown") {
      if (historyCursor === -1) return;
      e.preventDefault();
      if (historyCursor < history.length - 1) {
        const idx = historyCursor + 1;
        setHistoryCursor(idx);
        updateDraftText(history[idx] ?? "");
      } else {
        setHistoryCursor(-1);
        updateDraftText(draftBeforeHistoryRef.current);
      }
    }
  };

  const handleSwitchShell = async (newShellId: string) => {
    const st = await window.qaDesktop.terminalStart({
      projectId: projectKey,
      terminalId: resolvedTerminalId,
      shellId: newShellId,
      cwd: activeProject?.rootDir || termState?.cwd,
    });
    setTermState(st);
    cmdInputRef.current?.focus();
  };

  const handleRestart = async () => {
    const st = await window.qaDesktop.terminalStart({
      projectId: projectKey,
      terminalId: resolvedTerminalId,
      shellId: termState?.shellId,
      cwd: activeProject?.rootDir || termState?.cwd,
    });
    setTermState(st);
    cmdInputRef.current?.focus();
  };

  return (
    <div
      className="terminal-root"
      hidden={!isActive}
      onClick={(e) => {
        if (window.getSelection()?.toString()) return;
        const target = e.target instanceof Element ? e.target : null;
        if (
          target?.closest(
            ".terminal-toolbar, [data-custom-select-portal], button, a, input, [role='listbox']"
          )
        ) {
          return;
        }
        cmdInputRef.current?.focus();
      }}
    >
      <div className="terminal-toolbar">
        <div className="terminal-toolbar-left">
          <ThemedSelectDropdown
            variant="pill"
            className="terminal-shell-dropdown"
            value={termState?.shellId ?? ""}
            options={(termState?.availableShells ?? []).map((sh) => ({
              value: sh.id,
              label: sh.label,
            }))}
            emptyLabel="默认 Shell"
            title="切换当前终端的命令行 Shell"
            ariaLabel="切换当前终端的命令行 Shell"
            popoverMinWidth={190}
            onChange={(nextShellId) => void handleSwitchShell(nextShellId)}
          />

          <span className="terminal-cwd-badge" title={termState?.cwd}>
            {termState?.cwd || activeProject?.rootDir || ""}
          </span>
        </div>

        <div className="terminal-toolbar-right">
          <span
            className="badge-pill"
            title="本终端按项目与标签独立隔离，仅供人工启停被测前后端服务，对测试 AI 模型物理不可见"
            style={{ fontSize: 10.5 }}
          >
            <ShieldCheck size={11} style={{ color: "var(--ds-status-pass)" }} />
            人工专属
          </span>

          <button
            type="button"
            className="browser-nav-btn"
            title="中断当前终端进程并清理整棵子进程树 (Ctrl+C)"
            onClick={() =>
              void window.qaDesktop
                .terminalInterrupt(projectKey, resolvedTerminalId)
                .then((st) => {
                  setTermState(st);
                  onCommandSubmitted?.();
                })
            }
          >
            <Square size={12.5} />
          </button>

          <button
            type="button"
            className="browser-nav-btn"
            title="清空屏幕输出 (Ctrl+L)"
            onClick={() => setEntries([])}
          >
            <Trash2 size={13} />
          </button>

          <button
            type="button"
            className="browser-nav-btn"
            title="在当前项目根目录重启此终端实例"
            onClick={() => void handleRestart()}
          >
            <RotateCw size={13} />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="terminal-output-scroll"
        data-quote-zone="terminal"
        hidden={!isActive}
        onScroll={() => {
          if (scrollRef.current) {
            scrollTopByCompositeKey.set(compositeKey, scrollRef.current.scrollTop);
          }
        }}
      >
        {entries.map((entry) => (
          <span
            key={entry.id}
            style={
              entry.stream === "stderr"
                ? { color: "var(--ds-ansi-red)" }
                : entry.stream === "system"
                  ? { color: "var(--ds-text-muted)" }
                  : undefined
            }
          >
            {entry.spans.map((sp, i) => (
              <span
                key={i}
                style={{
                  color: sp.fgVar,
                  fontWeight: sp.bold ? 700 : undefined,
                  opacity: sp.dim ? 0.68 : undefined,
                  fontStyle: sp.italic ? "italic" : undefined,
                  textDecoration: sp.underline ? "underline" : undefined,
                }}
              >
                {sp.text}
              </span>
            ))}
          </span>
        ))}
      </div>

      <form className="terminal-input-bar" onSubmit={handleRunCommand}>
        <span className="terminal-prompt-glyph">{promptGlyph}</span>
        <input
          ref={cmdInputRef}
          type="text"
          className="terminal-cmd-input"
          placeholder="输入命令回车执行（↑/↓ 历史命令，无输入按 Ctrl+C 清理子进程树）…"
          value={cmdText}
          onChange={(e) => updateDraftText(e.target.value)}
          onKeyDown={handleInputKeyDown}
        />
      </form>
    </div>
  );
};
