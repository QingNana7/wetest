import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  TerminalOutputChunk,
  TerminalSessionState,
  TerminalShellOption,
} from "../../shared/ipc-types.js";
import { buildTerminalSubprocessEnv } from "../subprocess-env.js";

export const MAX_TERMINAL_BUFFER_BYTES = 64 * 1024;
export const MAX_TERMINAL_BUFFER_CHUNKS = 300;

function findExecutableInPath(binName: string): string | null {
  const pathEnv = process.env.PATH ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const dirs = pathEnv.split(sep).filter(Boolean);

  const extensions =
    process.platform === "win32" && !path.extname(binName)
      ? [".exe", ".cmd", ".bat", ""]
      : [""];

  for (const dir of dirs) {
    for (const ext of extensions) {
      const full = path.join(dir, `${binName}${ext}`);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return full;
        }
      } catch {
        // Ignore unreadable PATH entries
      }
    }
  }
  return null;
}

function defaultUnixShellArgs(executablePath: string): string[] {
  const base = path.basename(executablePath).toLowerCase();
  if (base === "zsh" || base === "bash" || base === "fish") {
    return ["-l"];
  }
  return [];
}

/**
 * Cross-platform shell discovery distilled from PI-Desktop `command-shells`:
 * - Windows: probes `pwsh` (PowerShell 7), `powershell` (Windows PowerShell), `cmd`, and `git-bash`
 * - macOS / Linux: probes `$SHELL`, `zsh`, `bash`, and `sh`
 */
export function detectAvailableShells(
  platform: NodeJS.Platform = process.platform
): TerminalShellOption[] {
  const shells: TerminalShellOption[] = [];
  const seenPaths = new Set<string>();

  const pushUnique = (opt: TerminalShellOption) => {
    let key = path.resolve(opt.executable);
    try {
      key = fs.realpathSync(opt.executable);
    } catch {
      // Keep resolved path
    }
    if (platform === "win32") key = key.toLowerCase();
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    shells.push(opt);
  };

  if (platform === "win32") {
    const pwshCandidates = [
      findExecutableInPath("pwsh.exe"),
      path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "PowerShell\\7\\pwsh.exe"),
      path.join(
        process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
        "PowerShell\\7\\pwsh.exe"
      ),
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));
    if (pwshCandidates[0]) {
      pushUnique({
        id: "pwsh",
        label: "PowerShell 7 (pwsh)",
        executable: pwshCandidates[0],
        args: ["-NoLogo"],
      });
    }

    const winPsCandidates = [
      path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32\\WindowsPowerShell\\v1.0\\powershell.exe"
      ),
      findExecutableInPath("powershell.exe"),
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)));
    if (winPsCandidates[0]) {
      pushUnique({
        id: "powershell",
        label: "Windows PowerShell",
        executable: winPsCandidates[0],
        args: ["-NoLogo"],
      });
    }

    const cmdCandidate =
      (process.env.ComSpec && fs.existsSync(process.env.ComSpec) ? process.env.ComSpec : null) ??
      path.join(process.env.SystemRoot ?? "C:\\Windows", "System32\\cmd.exe");
    if (fs.existsSync(cmdCandidate)) {
      pushUnique({
        id: "cmd",
        label: "Command Prompt (cmd)",
        executable: cmdCandidate,
        args: ["/Q"],
      });
    }

    const gitBashCandidates = [
      path.join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Git\\bin\\bash.exe"),
      path.join(
        process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
        "Git\\bin\\bash.exe"
      ),
      path.join(process.env.LOCALAPPDATA ?? "", "Programs\\Git\\bin\\bash.exe"),
    ].filter((p) => Boolean(p && fs.existsSync(p)));
    if (gitBashCandidates[0]) {
      pushUnique({
        id: "git-bash",
        label: "Git Bash",
        executable: gitBashCandidates[0],
        args: [],
      });
    }

    return shells;
  }

  // macOS / Linux
  const envShell = process.env.SHELL?.trim();
  if (envShell && fs.existsSync(envShell)) {
    const base = path.basename(envShell);
    pushUnique({
      id: `env-${base}`,
      label: `${base} (默认 $SHELL)`,
      executable: envShell,
      args: defaultUnixShellArgs(envShell),
    });
  }

  const unixCandidates: Array<{ id: string; label: string; paths: Array<string | null> }> = [
    {
      id: "zsh",
      label: "zsh",
      paths: ["/bin/zsh", "/usr/bin/zsh", "/opt/homebrew/bin/zsh", findExecutableInPath("zsh")],
    },
    {
      id: "bash",
      label: "bash",
      paths: ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash", findExecutableInPath("bash")],
    },
    {
      id: "sh",
      label: "sh",
      paths: ["/bin/sh", "/usr/bin/sh"],
    },
  ];

  for (const cand of unixCandidates) {
    const found = cand.paths.find((p): p is string => Boolean(p && fs.existsSync(p)));
    if (found) {
      pushUnique({
        id: cand.id,
        label: cand.label,
        executable: found,
        args: defaultUnixShellArgs(found),
      });
    }
  }

  return shells;
}

/**
 * Cleanly terminates an entire process tree so dev servers spawned inside the
 * non-PTY shell never leave orphaned child processes holding ports open.
 * - Windows: `taskkill /PID <pid> /T /F`
 * - Unix: negative-PID process group kill (`-pid`)
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      try {
        process.kill(pid);
      } catch {
        // Already exited
      }
    }
    return;
  }

  // Unix process group termination (`detached: true` makes `pid` the pgid leader)
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }
  }

  await new Promise((r) => setTimeout(r, 180));

  try {
    // Signal 0 checks liveness; escalate to SIGKILL if any group member survived
    process.kill(-pid, 0);
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch {
      // Cleanly exited
    }
  }
}

function isIgnoredPosixShellHelper(baseName: string): boolean {
  const lower = baseName.toLowerCase();
  return lower.startsWith("gitstatusd") || lower === "path_helper";
}

function isIgnoredWin32ConsoleHelper(name: string): boolean {
  const lower = path.win32.basename(name.trim()).toLowerCase();
  return (
    lower === "conhost.exe" ||
    lower === "conhost" ||
    lower === "openconsole.exe" ||
    lower === "openconsole" ||
    lower === "chcp.com" ||
    lower === "chcp.exe" ||
    lower === "chcp"
  );
}

/**
 * Counts real active child subprocesses spawned beneath alive interactive shell PIDs.
 * - Never counts an idle shell itself (`inst.proc.pid`).
 * - POSIX: inspects child tree via `ps` (with `pgrep -P` fallback), ignoring zombies,
 *   `gitstatusd*` prompt daemons (including p10k wrapper subshells), and `path_helper`.
 * - Windows: queries `Win32_Process` filtering out `conhost.exe` / `OpenConsole.exe` / `chcp`.
 */
function countActiveSubprocessesForShellPids(
  shellPids: number[],
  platform: NodeJS.Platform = process.platform
): number {
  const validShellPids = shellPids.filter((pid) => Number.isInteger(pid) && pid > 0);
  if (validShellPids.length === 0) return 0;

  if (platform === "win32") {
    const shellPidSet = new Set(validShellPids);
    const parentOrClause = validShellPids.map((pid) => `ParentProcessId = ${pid}`).join(" OR ");
    const cimFilter = `(${parentOrClause}) AND Name <> 'conhost.exe' AND Name <> 'OpenConsole.exe'`;
    const psExeCandidates = [
      path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32\\WindowsPowerShell\\v1.0\\powershell.exe"
      ),
      "powershell.exe",
    ];
    const psExe =
      psExeCandidates.find((p) => p === "powershell.exe" || fs.existsSync(p)) ??
      "powershell.exe";
    try {
      const psRes = spawnSync(
        psExe,
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          `Get-CimInstance Win32_Process -Filter "${cimFilter}" | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }`,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 2000 }
      );
      if (!psRes.error && psRes.status === 0) {
        let count = 0;
        for (const rawLine of (psRes.stdout ?? "").split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const [pidStr, ppidStr, procName = ""] = line.split("|");
          const childPid = Number(pidStr);
          const parentPid = Number(ppidStr);
          if (
            Number.isInteger(childPid) &&
            childPid > 0 &&
            shellPidSet.has(parentPid) &&
            !isIgnoredWin32ConsoleHelper(procName)
          ) {
            count += 1;
          }
        }
        return count;
      }
    } catch {
      // Fall through to wmic fallback
    }

    try {
      const wmicWhere = `(${validShellPids
        .map((pid) => `ParentProcessId=${pid}`)
        .join(" or ")}) and Name!='conhost.exe' and Name!='OpenConsole.exe'`;
      const wmicRes = spawnSync(
        "wmic",
        ["process", "where", wmicWhere, "get", "Name,ParentProcessId,ProcessId", "/format:csv"],
        { encoding: "utf8", windowsHide: true, timeout: 1500 }
      );
      if (!wmicRes.error && wmicRes.status === 0) {
        let count = 0;
        for (const rawLine of (wmicRes.stdout ?? "").split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.toLowerCase().startsWith("node,")) continue;
          const parts = line.split(",");
          if (parts.length < 4) continue;
          const procName = parts[1] ?? "";
          const parentPid = Number(parts[2]);
          const childPid = Number(parts[3]);
          if (
            Number.isInteger(childPid) &&
            childPid > 0 &&
            shellPidSet.has(parentPid) &&
            !isIgnoredWin32ConsoleHelper(procName)
          ) {
            count += 1;
          }
        }
        return count;
      }
    } catch {
      // Ignore fallback errors
    }
    return 0;
  }

  // POSIX (macOS / Linux)
  try {
    const psRes = spawnSync("ps", ["-ax", "-o", "pid=,ppid=,state=,comm="], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 1500,
    });
    if (!psRes.error && psRes.status === 0) {
      interface PosixProcEntry {
        pid: number;
        ppid: number;
        state: string;
        baseName: string;
      }
      const byParent = new Map<number, PosixProcEntry[]>();
      for (const rawLine of (psRes.stdout ?? "").split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(rawLine);
        if (!m) continue;
        const pid = Number(m[1]);
        const ppid = Number(m[2]);
        const state = m[3];
        const rawComm = m[4].trim();
        if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
        if (state.toUpperCase().startsWith("Z")) continue;
        const firstToken = rawComm.split(/\s+/)[0] ?? rawComm;
        const baseName = path.posix.basename(firstToken.replace(/^[-]+/, ""));
        const list = byParent.get(ppid) ?? [];
        list.push({ pid, ppid, state, baseName });
        byParent.set(ppid, list);
      }

      const hasRealWorkInSubtree = (entry: PosixProcEntry, visited: Set<number>): boolean => {
        if (visited.has(entry.pid)) return false;
        visited.add(entry.pid);
        if (isIgnoredPosixShellHelper(entry.baseName)) {
          return false;
        }
        const grandChildren = byParent.get(entry.pid) ?? [];
        const lowerBase = entry.baseName.toLowerCase();
        const isSubshell =
          lowerBase === "zsh" ||
          lowerBase === "bash" ||
          lowerBase === "sh" ||
          lowerBase === "fish";
        if (isSubshell && grandChildren.length > 0) {
          return grandChildren.some((gc) => hasRealWorkInSubtree(gc, visited));
        }
        return true;
      };

      let count = 0;
      for (const shellPid of validShellPids) {
        const directChildren = byParent.get(shellPid) ?? [];
        for (const child of directChildren) {
          if (hasRealWorkInSubtree(child, new Set([shellPid]))) {
            count += 1;
          }
        }
      }
      return count;
    }
  } catch {
    // Fall through to pgrep fallback
  }

  let fallbackCount = 0;
  for (const shellPid of validShellPids) {
    try {
      const pgRes = spawnSync("pgrep", ["-P", String(shellPid)], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 1000,
      });
      if (!pgRes.error && pgRes.status === 0) {
        const childPids = (pgRes.stdout ?? "")
          .split(/\r?\n/)
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        fallbackCount += childPids.length;
      }
    } catch {
      // Ignore
    }
  }
  return fallbackCount;
}

interface ProjectTerminalInstance {
  projectId: string;
  proc: ChildProcessWithoutNullStreams | null;
  selectedShell: TerminalShellOption;
  cwd: string;
  lastExitCode: number | null | undefined;
  intentionalStop: boolean;
  bufferedChunks: TerminalOutputChunk[];
  bufferedBytes: number;
  nextSeq: number;
}

export interface TerminalShellHubCallbacks {
  onStateChanged: (state: TerminalSessionState) => void;
  onOutput: (chunk: TerminalOutputChunk) => void;
}

export class TerminalShellHub {
  private readonly instances = new Map<string, ProjectTerminalInstance>();
  private readonly projectDefaultCwds = new Map<string, string>();
  private availableShells: TerminalShellOption[];
  private fallbackCwd: string;

  constructor(
    initialCwd: string,
    private readonly callbacks: TerminalShellHubCallbacks
  ) {
    this.availableShells = detectAvailableShells();
    this.fallbackCwd = fs.existsSync(initialCwd) ? path.resolve(initialCwd) : process.cwd();
  }

  private pickDefaultShell(): TerminalShellOption {
    return (
      this.availableShells[0] ?? {
        id: "fallback",
        label: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
        executable: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
        args: [],
      }
    );
  }

  private getOrCreateInstance(projectId = "_unbound"): ProjectTerminalInstance {
    const key = projectId || "_unbound";
    let inst = this.instances.get(key);
    if (!inst) {
      const defaultCwd = this.projectDefaultCwds.get(key) ?? this.fallbackCwd;
      inst = {
        projectId: key,
        proc: null,
        selectedShell: this.pickDefaultShell(),
        cwd: defaultCwd,
        lastExitCode: undefined,
        intentionalStop: false,
        bufferedChunks: [],
        bufferedBytes: 0,
        nextSeq: 0,
      };
      this.instances.set(key, inst);
    }
    return inst;
  }

  private serializeState(inst: ProjectTerminalInstance): TerminalSessionState {
    return {
      projectId: inst.projectId,
      running: Boolean(inst.proc && inst.proc.pid),
      pid: inst.proc?.pid,
      cwd: inst.cwd,
      shellId: inst.selectedShell.id,
      shellLabel: inst.selectedShell.label,
      availableShells: [...this.availableShells],
      exitCode: inst.lastExitCode,
      bufferedOutput: [...inst.bufferedChunks],
    };
  }

  getState(projectId = "_unbound"): TerminalSessionState {
    const inst = this.getOrCreateInstance(projectId);
    return this.serializeState(inst);
  }

  getActiveSubprocessCount(): number {
    const aliveShellPids: number[] = [];
    for (const inst of this.instances.values()) {
      if (inst.proc?.pid && inst.proc.exitCode === null && !inst.proc.killed) {
        aliveShellPids.push(inst.proc.pid);
      }
    }
    return countActiveSubprocessesForShellPids(aliveShellPids);
  }

  hasActiveSubprocess(): boolean {
    return this.getActiveSubprocessCount() > 0;
  }

  configureProjectCwd(projectId: string, nextCwd: string): void {
    if (!nextCwd || !fs.existsSync(nextCwd)) return;
    const key = projectId || "_unbound";
    const resolved = path.resolve(nextCwd);
    this.projectDefaultCwds.set(key, resolved);

    const existing = this.instances.get(key);
    if (existing && !existing.proc && existing.cwd !== resolved) {
      existing.cwd = resolved;
      this.emitState(existing);
    }
  }

  setDefaultCwd(nextCwd: string, projectId = "_unbound"): void {
    if (!nextCwd || !fs.existsSync(nextCwd)) return;
    const resolved = path.resolve(nextCwd);
    this.fallbackCwd = resolved;
    this.configureProjectCwd(projectId, resolved);
  }

  async start(input?: {
    projectId?: string;
    shellId?: string;
    cwd?: string;
  }): Promise<TerminalSessionState> {
    this.availableShells = detectAvailableShells();
    const inst = this.getOrCreateInstance(input?.projectId ?? "_unbound");

    if (input?.shellId) {
      const found = this.availableShells.find((s) => s.id === input.shellId);
      if (found) inst.selectedShell = found;
    } else if (
      !this.availableShells.some((s) => s.id === inst.selectedShell.id) &&
      this.availableShells[0]
    ) {
      inst.selectedShell = this.availableShells[0];
    }

    if (input?.cwd && fs.existsSync(input.cwd)) {
      inst.cwd = path.resolve(input.cwd);
      this.projectDefaultCwds.set(inst.projectId, inst.cwd);
    } else if (this.projectDefaultCwds.has(inst.projectId)) {
      inst.cwd = this.projectDefaultCwds.get(inst.projectId)!;
    }

    if (inst.proc) {
      await this.stopInstanceInternal(inst, false);
    }

    inst.intentionalStop = false;
    inst.lastExitCode = undefined;

    const env = buildTerminalSubprocessEnv({
      TERM: "xterm-256color",
      CLICOLOR: "1",
      CLICOLOR_FORCE: "1",
    });

    const child = spawn(inst.selectedShell.executable, inst.selectedShell.args, {
      cwd: inst.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    inst.proc = child;

    // Ensure UTF-8 console output on Windows PowerShell / cmd
    if (process.platform === "win32") {
      try {
        if (inst.selectedShell.id === "cmd") {
          child.stdin.write("chcp 65001 >nul\r\n");
        } else if (inst.selectedShell.id === "pwsh" || inst.selectedShell.id === "powershell") {
          child.stdin.write("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\r\n");
        }
      } catch {
        // Ignore stdin race
      }
    }

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");

    child.stdout.on("data", (data: string) => {
      this.emitChunk(inst, "stdout", data);
    });

    child.stderr.on("data", (data: string) => {
      this.emitChunk(inst, "stderr", data);
    });

    child.on("error", (err) => {
      this.emitChunk(inst, "system", `[终端启动异常] ${err.message}\n`);
    });

    child.on("close", (code) => {
      if (inst.proc === child) {
        inst.proc = null;
        inst.lastExitCode = code;
        if (!inst.intentionalStop) {
          this.emitChunk(
            inst,
            "system",
            `\n[终端会话已退出，退出码: ${code ?? 0}]\n`
          );
        }
        this.emitState(inst);
      }
    });

    this.emitChunk(
      inst,
      "system",
      `\x1b[36m● 已启动 ${inst.selectedShell.label}\x1b[0m · \x1b[2m${inst.cwd}\x1b[0m\n`
    );
    this.emitState(inst);
    return this.serializeState(inst);
  }

  async write(
    input:
      | string
      | {
          projectId?: string;
          data: string;
          echoPrompt?: string;
        }
  ): Promise<{ ok: boolean; error?: string }> {
    const projectId = typeof input === "string" ? "_unbound" : input.projectId ?? "_unbound";
    const rawData = typeof input === "string" ? input : input.data;
    const echoPrompt = typeof input === "string" ? undefined : input.echoPrompt;

    const inst = this.getOrCreateInstance(projectId);
    if (!inst.proc || !inst.proc.stdin.writable) {
      await this.start({ projectId });
    }
    if (!inst.proc || !inst.proc.stdin.writable) {
      return { ok: false, error: "终端进程未就绪" };
    }

    if (echoPrompt) {
      this.emitChunk(inst, "system", echoPrompt);
    }

    try {
      const normalized =
        process.platform === "win32" ? rawData.replace(/\r?\n/g, "\r\n") : rawData;
      inst.proc.stdin.write(normalized, "utf-8");
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async interrupt(projectId = "_unbound"): Promise<TerminalSessionState> {
    const inst = this.getOrCreateInstance(projectId);
    if (!inst.proc?.pid) {
      return this.start({ projectId: inst.projectId, cwd: inst.cwd });
    }
    await this.stopInstanceInternal(inst, false);
    this.emitChunk(
      inst,
      "system",
      "\x1b[33m^C 已中断当前进程树并清理后台子进程\x1b[0m\n"
    );
    return this.start({
      projectId: inst.projectId,
      shellId: inst.selectedShell.id,
      cwd: inst.cwd,
    });
  }

  async stop(projectId = "_unbound"): Promise<TerminalSessionState> {
    const inst = this.getOrCreateInstance(projectId);
    await this.stopInstanceInternal(inst, true);
    return this.serializeState(inst);
  }

  async disposeProject(projectId: string): Promise<void> {
    const key = projectId || "_unbound";
    const existing = this.instances.get(key);
    this.projectDefaultCwds.delete(key);
    if (!existing) return;
    await this.stopInstanceInternal(existing, false);
    this.instances.delete(key);
  }

  private async stopInstanceInternal(
    inst: ProjectTerminalInstance,
    announceStop: boolean
  ): Promise<void> {
    const child = inst.proc;
    inst.proc = null;
    inst.intentionalStop = true;
    if (child?.pid) {
      try {
        child.stdin.end();
      } catch {
        // Ignore broken pipe
      }
      await killProcessTree(child.pid);
    }
    if (announceStop) {
      this.emitChunk(inst, "system", "\x1b[2m[终端已关闭]\x1b[0m\n");
    }
    this.emitState(inst);
  }

  private appendRingBufferChunk(inst: ProjectTerminalInstance, chunk: TerminalOutputChunk): void {
    // Handle full terminal reset sequences so the replay buffer stays clean
    if (chunk.data.includes("\x1b[2J") || chunk.data.includes("\x1bc")) {
      inst.bufferedChunks = [];
      inst.bufferedBytes = 0;
      return;
    }

    const byteLen = Buffer.byteLength(chunk.data, "utf-8");
    inst.bufferedChunks.push(chunk);
    inst.bufferedBytes += byteLen;

    while (
      inst.bufferedChunks.length > MAX_TERMINAL_BUFFER_CHUNKS ||
      (inst.bufferedBytes > MAX_TERMINAL_BUFFER_BYTES && inst.bufferedChunks.length > 1)
    ) {
      const evicted = inst.bufferedChunks.shift();
      if (evicted) {
        inst.bufferedBytes = Math.max(
          0,
          inst.bufferedBytes - Buffer.byteLength(evicted.data, "utf-8")
        );
      }
    }
  }

  private emitChunk(
    inst: ProjectTerminalInstance,
    stream: TerminalOutputChunk["stream"],
    data: string
  ): void {
    const chunk: TerminalOutputChunk = {
      projectId: inst.projectId,
      seq: ++inst.nextSeq,
      stream,
      data,
      timestamp: new Date().toISOString(),
    };
    this.appendRingBufferChunk(inst, chunk);
    this.callbacks.onOutput(chunk);
  }

  private emitState(inst: ProjectTerminalInstance): void {
    this.callbacks.onStateChanged(this.serializeState(inst));
  }

  async dispose(): Promise<void> {
    const all = [...this.instances.values()];
    this.instances.clear();
    await Promise.all(all.map((inst) => this.stopInstanceInternal(inst, false)));
  }
}
