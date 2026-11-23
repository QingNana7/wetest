import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Copy,
  FolderOpen,
  Minus,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type {
  ActiveSessionView,
  ComposerAttachment,
  ModelCatalogState,
  ProjectProfile,
  QaThinkingLevel,
  QueuedPromptEditDraft,
  QueuedPromptItem,
  RightDrawerTab,
  SkillItem,
  ToastNotice,
  UiChatMessage,
  UiToolCard,
  UiWorkStep,
} from "../../shared/ipc-types.js";
import { AssistantTurn } from "./AssistantTurn.js";
import { Composer } from "./Composer.js";
import { EmptySessionHome } from "./EmptySessionHome.js";
import { WorkingIndicator } from "./TurnProcess.js";
import { UserTurnRow } from "./UserTurnRow.js";

/** Maximum number of recently visited session panes kept mounted in DOM (LRU = 5) */
const MAX_KEEPALIVE_PANES = 5;

function mergeLiveTurnProcess(
  msg: UiChatMessage,
  view: ActiveSessionView
): { workSteps: UiWorkStep[]; text: string } {
  const liveById = new Map<string, UiToolCard>(
    view.liveToolCards.map((c) => [c.toolCallId, c])
  );
  const seenToolIds = new Set<string>();
  const baseSteps: UiWorkStep[] = [];

  if (msg.workSteps && msg.workSteps.length > 0) {
    for (const step of msg.workSteps) {
      if (step.kind === "tool") {
        const updatedCard = liveById.get(step.card.toolCallId) ?? step.card;
        seenToolIds.add(updatedCard.toolCallId);
        baseSteps.push({ ...step, card: updatedCard });
      } else {
        baseSteps.push(step);
      }
    }
  } else {
    if (msg.thinkingText?.trim()) {
      baseSteps.push({
        id: `think-${msg.id}`,
        kind: "thinking",
        text: msg.thinkingText.trim(),
      });
    }
    for (const card of msg.toolCards ?? []) {
      const updatedCard = liveById.get(card.toolCallId) ?? card;
      seenToolIds.add(updatedCard.toolCallId);
      baseSteps.push({
        id: `tool-${updatedCard.toolCallId}`,
        kind: "tool",
        card: updatedCard,
      });
    }
  }

  const unseenLiveTools = view.liveToolCards.filter((c) => !seenToolIds.has(c.toolCallId));

  let lastThinkingText = "";
  let lastCommentaryText = "";
  for (let i = baseSteps.length - 1; i >= 0; i--) {
    const s = baseSteps[i];
    if (!lastThinkingText && s.kind === "thinking") lastThinkingText = s.text.trim();
    if (!lastCommentaryText && s.kind === "commentary") lastCommentaryText = s.text.trim();
    if (lastThinkingText && lastCommentaryText) break;
  }

  const liveThink = view.liveThinking.trim();
  const hasNewLiveThink = Boolean(liveThink && liveThink !== lastThinkingText);

  const liveTextRaw = view.liveText;
  const liveTextTrimmed = liveTextRaw.trim();
  const persistedTrimmed = msg.text.trim();
  const hasNewLiveText = Boolean(
    liveTextTrimmed &&
      liveTextTrimmed !== persistedTrimmed &&
      liveTextTrimmed !== lastCommentaryText
  );

  // If `msg.text` already held prose from an earlier sub-step and a new sub-step now produces
  // fresh thinking / tools / new text, demote `msg.text` into `workSteps` as `commentary`.
  const hasLiveToolPhase = view.liveToolCards.length > 0 || Boolean(view.liveHasToolCall);
  let effectivePersistedText = msg.text;
  if (
    persistedTrimmed &&
    (hasNewLiveThink ||
      unseenLiveTools.length > 0 ||
      Boolean(view.liveHasToolCall) ||
      hasNewLiveText)
  ) {
    baseSteps.push({
      id: `comm-demoted-${msg.id}`,
      kind: "commentary",
      text: persistedTrimmed,
      timestamp: msg.timestamp,
    });
    effectivePersistedText = "";
  }

  if (hasNewLiveThink) {
    baseSteps.push({
      id: "live-thinking",
      kind: "thinking",
      text: liveThink,
      isStreaming:
        view.liveThinkingStreaming !== undefined
          ? view.liveThinkingStreaming
          : !liveTextTrimmed && !hasLiveToolPhase,
    });
  }

  if (hasLiveToolPhase) {
    if (hasNewLiveText) {
      baseSteps.push({
        id: "live-commentary",
        kind: "commentary",
        text: liveTextTrimmed,
      });
    }
    for (const card of unseenLiveTools) {
      baseSteps.push({
        id: `tool-${card.toolCallId}`,
        kind: "tool",
        card,
      });
    }
    return { workSteps: baseSteps, text: "" };
  }

  return {
    workSteps: baseSteps,
    text: hasNewLiveText ? liveTextRaw : effectivePersistedText,
  };
}

function buildUncommittedLiveSteps(view: ActiveSessionView): {
  workSteps: UiWorkStep[];
  text: string;
} {
  const steps: UiWorkStep[] = [];
  const liveThink = view.liveThinking.trim();
  const liveTxtTrimmed = view.liveText.trim();
  const hasLiveToolPhase = view.liveToolCards.length > 0 || Boolean(view.liveHasToolCall);

  if (liveThink) {
    steps.push({
      id: "live-thinking",
      kind: "thinking",
      text: liveThink,
      isStreaming:
        view.liveThinkingStreaming !== undefined
          ? view.liveThinkingStreaming
          : !liveTxtTrimmed && !hasLiveToolPhase,
    });
  }

  if (hasLiveToolPhase) {
    if (liveTxtTrimmed) {
      steps.push({
        id: "live-commentary",
        kind: "commentary",
        text: liveTxtTrimmed,
      });
    }
    for (const card of view.liveToolCards) {
      steps.push({
        id: `tool-${card.toolCallId}`,
        kind: "tool",
        card,
      });
    }
    return { workSteps: steps, text: "" };
  }

  return { workSteps: steps, text: view.liveText };
}

interface ChatSurfaceProps {
  isMac: boolean;
  isWindowMaximized: boolean;
  sidebarCollapsed: boolean;
  drawerOpen: boolean;
  sessionView: ActiveSessionView | null;
  catalog: ModelCatalogState | null;
  existingSessionFiles: Set<string>;
  projects: ProjectProfile[];
  activeProject: ProjectProfile | null;
  skills: SkillItem[];
  quotedText: string | null;
  focusComposerSignal: number;
  onClearQuotedText: () => void;
  onExpandSidebar: () => void;
  onToggleDrawer: (tab?: RightDrawerTab) => void;
  onOpenReportInDrawer: (reportPath: string) => void;
  onSelectProject: (projectId: string) => void;
  onOpenBindModal: (editProject?: ProjectProfile) => void;
  onOpenModelSettings: () => void;
  onRenameSession: (projectId: string, sessionFile: string, title: string) => Promise<void>;
  onForkTurn: (sourceSessionFile: string, leafEntryId: string) => Promise<void>;
  onSelectModel: (
    provider: string,
    modelId: string,
    thinkingLevel: QaThinkingLevel
  ) => Promise<void>;
  onSendPrompt: (
    text: string,
    streamingBehavior?: "steer" | "followUp",
    attachments?: ComposerAttachment[],
    draftMeta?: { rawInputText: string; selectedSkill: string | null }
  ) => Promise<void>;
  onReorderQueuedPrompt: (id: string, direction: "up" | "down") => Promise<void>;
  onRemoveQueuedPrompt: (id: string) => Promise<void>;
  onEditQueuedPrompt: (id: string) => Promise<QueuedPromptEditDraft | undefined>;
  onSendQueuedNow: (item: QueuedPromptItem) => Promise<void>;
  onEditUserMessage: (entryId: string, text: string) => Promise<boolean>;
  onSwitchRevision: (targetEntryId: string) => Promise<void>;
  onDeleteUserTurn: (entryId: string) => Promise<string | undefined>;
  onAbort: () => Promise<void>;
  onCompact: () => Promise<void>;
  onChangeThinkingLevel: (level: QaThinkingLevel) => Promise<void>;
  onToast?: (message: string, level?: ToastNotice["level"]) => void;
}

const SingleSessionPane: React.FC<{
  view: ActiveSessionView;
  isActive: boolean;
  forceScrollSignal: number;
  projects: ProjectProfile[];
  activeProject: ProjectProfile | null;
  skills: SkillItem[];
  onSelectProject: (projectId: string) => void;
  onOpenBindModal: (editProject?: ProjectProfile) => void;
  onQuickFillInput: (promptText: string) => void;
  onOpenReportInDrawer: (reportPath: string) => void;
  onForkTurn: (sourceSessionFile: string, leafEntryId: string) => Promise<void>;
  onEditUserMessage: (entryId: string, text: string) => Promise<boolean>;
  onSwitchRevision: (targetEntryId: string) => Promise<void>;
  onDeleteUserTurn: (entryId: string) => Promise<string | undefined>;
  onScrollStateChange: (showScrollBtn: boolean, scrollToEnd: () => void) => void;
}> = ({
  view,
  isActive,
  forceScrollSignal,
  projects,
  activeProject,
  skills,
  onSelectProject,
  onOpenBindModal,
  onQuickFillInput,
  onOpenReportInDrawer,
  onForkTurn,
  onEditUserMessage,
  onSwitchRevision,
  onDeleteUserTurn,
  onScrollStateChange,
}) => {
  const paneRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const tailMsg = view.messages[view.messages.length - 1];

  const scrollToEnd = () => {
    const el = paneRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      stickToBottomRef.current = true;
      if (isActive) onScrollStateChange(false, scrollToEnd);
    }
  };

  // Unconditionally reset stick-to-bottom and jump to bottom when user sends or edits a message
  useEffect(() => {
    if (!isActive || forceScrollSignal === 0) return;
    stickToBottomRef.current = true;
    const el = paneRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      onScrollStateChange(false, scrollToEnd);
    }
  }, [forceScrollSignal, isActive]);

  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [
    view.isStreaming,
    view.messages.length,
    tailMsg?.id,
    tailMsg?.text,
    tailMsg?.thinkingText,
    tailMsg?.toolCards?.length,
    tailMsg?.workSteps?.length,
    view.liveText,
    view.liveThinking,
    view.liveThinkingStreaming,
    view.liveHasToolCall,
    view.liveToolCards.length,
  ]);

  useEffect(() => {
    if (!isActive) return;
    const el = paneRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    onScrollStateChange(dist > 140, scrollToEnd);
  }, [isActive]);

  // Identify if the very last turn was interrupted or errored so its owning user row keeps actions visible
  const lastUserMsg = [...view.messages]
    .reverse()
    .find((m) => m.role === "user" && Boolean(m.entryId));

  const interruptedOwnerEntryId =
    tailMsg && (tailMsg.isAborted || tailMsg.isError)
      ? tailMsg.ownerUserEntryId
      : view.lastError && !view.isStreaming
        ? lastUserMsg?.entryId
        : undefined;

  // Whole-turn live tail-merging: absorb live deltas into the single AssistantTurn of the turn
  const tailAbsorbsLive = Boolean(
    view.isStreaming &&
      tailMsg &&
      tailMsg.role === "assistant" &&
      !tailMsg.isAborted &&
      !tailMsg.isError
  );

  const liveStandalone =
    view.isStreaming && !tailAbsorbsLive ? buildUncommittedLiveSteps(view) : null;

  const seenAssistantKeys = new Set<string>();
  const renderedTurnNodes: React.ReactNode[] = view.messages.map((msg, idx) => {
    if (msg.role === "user") {
      return (
        <UserTurnRow
          key={msg.id}
          message={msg}
          skills={skills}
          isStreaming={view.isStreaming}
          keepFooterVisible={
            Boolean(msg.entryId) && msg.entryId === interruptedOwnerEntryId
          }
          onEditMessage={onEditUserMessage}
          onSwitchRevision={onSwitchRevision}
          onDeleteTurn={async (entryId) => {
            await onDeleteUserTurn(entryId);
          }}
        />
      );
    }

    const isAbsorbingTail = tailAbsorbsLive && idx === view.messages.length - 1;
    const merged = isAbsorbingTail
      ? mergeLiveTurnProcess(msg, view)
      : { workSteps: msg.workSteps, text: msg.text };

    const baseKey = msg.ownerUserEntryId
      ? `turn-assistant-${msg.ownerUserEntryId}`
      : msg.id;
    const stableAssistantKey = seenAssistantKeys.has(baseKey)
      ? `${baseKey}-${idx}`
      : baseKey;
    seenAssistantKeys.add(stableAssistantKey);

    return (
      <AssistantTurn
        key={stableAssistantKey}
        entryId={msg.entryId}
        workSteps={merged.workSteps}
        workStartedAt={msg.workStartedAt}
        workDurationMs={msg.workDurationMs}
        thinkingText={msg.thinkingText}
        toolCards={msg.toolCards}
        text={merged.text}
        isStreaming={isAbsorbingTail}
        sessionStreaming={view.isStreaming}
        isAborted={msg.isAborted}
        isError={msg.isError}
        errorMessage={msg.errorMessage}
        ownerUserEntryId={msg.ownerUserEntryId}
        ownerUserText={msg.ownerUserText}
        onOpenReport={onOpenReportInDrawer}
        onForkTurn={async (leafEntryId) => {
          await onForkTurn(view.sessionFile, leafEntryId);
        }}
        onRetryTurn={async (ownerId, ownerText) => {
          await onEditUserMessage(ownerId, ownerText);
        }}
        onRetractToComposer={async (ownerId) => {
          const retracted = await onDeleteUserTurn(ownerId);
          if (retracted) {
            onQuickFillInput(retracted);
          }
        }}
        onDeleteTurn={async (ownerId) => {
          await onDeleteUserTurn(ownerId);
        }}
      />
    );
  });

  if (liveStandalone) {
    const liveTurnKey =
      tailMsg?.role === "user" && tailMsg.entryId
        ? `turn-assistant-${tailMsg.entryId}`
        : "turn-assistant-live";
    renderedTurnNodes.push(
      <AssistantTurn
        key={liveTurnKey}
        workSteps={liveStandalone.workSteps}
        text={liveStandalone.text}
        isStreaming
        sessionStreaming
        onOpenReport={onOpenReportInDrawer}
      />
    );
  }

  const isEmptySession = view.messages.length === 0 && !view.isStreaming;

  return (
    <div
      ref={paneRef}
      className={`session-pane ${isActive ? "" : "hidden"}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        stickToBottomRef.current = dist < 80;
        if (isActive) {
          onScrollStateChange(dist > 140, scrollToEnd);
        }
      }}
    >
      <div className={`chat-content-container ${isEmptySession ? "is-empty-home" : ""}`}>
        {isEmptySession && (
          <EmptySessionHome
            projects={projects}
            activeProject={activeProject}
            onSelectProject={onSelectProject}
            onOpenBindModal={onOpenBindModal}
          />
        )}

        {renderedTurnNodes}

        {view.isStreaming && (
          <div className="transcript-runtime-status">
            <WorkingIndicator />
          </div>
        )}

        {view.lastError && !view.isStreaming && (
          <div className="turn-error-banner">
            <span>⚠️ 运行提示：{view.lastError}</span>
            {lastUserMsg?.entryId && (
              <div className="turn-interrupted-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  title="删除最后一条提问并放回输入框重新编辑"
                  onClick={async () => {
                    const retracted = await onDeleteUserTurn(lastUserMsg.entryId!);
                    if (retracted) {
                      onQuickFillInput(retracted);
                    }
                  }}
                >
                  <Undo2 size={12.5} /> 撤回至输入框
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  title="基于最后一条提问重新发送"
                  onClick={() => void onEditUserMessage(lastUserMsg.entryId!, lastUserMsg.text)}
                >
                  <RotateCcw size={12.5} /> 重新生成
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  title="删除最后一条提问记录"
                  onClick={() => void onDeleteUserTurn(lastUserMsg.entryId!)}
                >
                  <Trash2 size={12.5} /> 删除本轮
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const ChatSurface: React.FC<ChatSurfaceProps> = ({
  isMac,
  isWindowMaximized,
  sidebarCollapsed,
  drawerOpen,
  sessionView,
  catalog,
  existingSessionFiles,
  projects,
  activeProject,
  skills,
  quotedText,
  focusComposerSignal,
  onClearQuotedText,
  onExpandSidebar,
  onToggleDrawer,
  onOpenReportInDrawer,
  onSelectProject,
  onOpenBindModal,
  onOpenModelSettings,
  onRenameSession,
  onForkTurn,
  onSelectModel,
  onSendPrompt,
  onReorderQueuedPrompt,
  onRemoveQueuedPrompt,
  onEditQueuedPrompt,
  onSendQueuedNow,
  onEditUserMessage,
  onSwitchRevision,
  onDeleteUserTurn,
  onAbort,
  onCompact,
  onChangeThinkingLevel,
  onToast,
}) => {
  const [input, setInput] = useState("");
  const [forceScrollSignal, setForceScrollSignal] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Topbar inline borderless session title editing state (`PI-Desktop` §2.2)
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleCommitLockRef = useRef(false);

  // LRU cache of up to 5 recent ActiveSessionViews for scroll-position keepalive
  const [lruViews, setLruViews] = useState<ActiveSessionView[]>([]);
  const [showScrollFab, setShowScrollFab] = useState(false);
  const scrollActiveFnRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (focusComposerSignal > 0) {
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [focusComposerSignal]);

  useEffect(() => {
    setIsEditingTitle(false);
    setTitleDraft("");
    titleCommitLockRef.current = false;
  }, [sessionView?.sessionFile]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const currentSessionTitle = sessionView?.title ?? "新建测试会话";
  const canRenameSession = Boolean(sessionView?.sessionFile);

  const beginTitleRename = () => {
    if (!sessionView?.sessionFile) return;
    titleCommitLockRef.current = false;
    setTitleDraft(currentSessionTitle);
    setIsEditingTitle(true);
  };

  const cancelTitleRename = () => {
    titleCommitLockRef.current = true;
    setIsEditingTitle(false);
    setTitleDraft(currentSessionTitle);
  };

  const commitTitleRename = async () => {
    if (titleCommitLockRef.current) return;
    titleCommitLockRef.current = true;
    const targetView = sessionView;
    const nextTitle = titleDraft.trim();
    setIsEditingTitle(false);
    if (!targetView?.sessionFile || !nextTitle || nextTitle === targetView.title) {
      return;
    }
    const targetProjectId = targetView.projectId || activeProject?.id || "_unbound";
    await onRenameSession(targetProjectId, targetView.sessionFile, nextTitle);
  };

  const handleSendPromptWithScroll = async (
    text: string,
    streamingBehavior?: "steer" | "followUp",
    attachments?: ComposerAttachment[],
    draftMeta?: { rawInputText: string; selectedSkill: string | null }
  ) => {
    if (streamingBehavior !== "followUp") {
      setForceScrollSignal((n) => n + 1);
    }
    await onSendPrompt(text, streamingBehavior, attachments, draftMeta);
  };

  const handleSendQueuedNowWithScroll = async (item: QueuedPromptItem) => {
    setForceScrollSignal((n) => n + 1);
    await onSendQueuedNow(item);
  };

  const handleEditUserMessageWithScroll = async (
    entryId: string,
    text: string
  ): Promise<boolean> => {
    setForceScrollSignal((n) => n + 1);
    return onEditUserMessage(entryId, text);
  };

  useEffect(() => {
    if (!sessionView) return;
    setLruViews((prev) => {
      const withoutCurrent = prev.filter((v) => v.sessionFile !== sessionView.sessionFile);
      const next = [sessionView, ...withoutCurrent];
      return next.slice(0, MAX_KEEPALIVE_PANES);
    });
  }, [sessionView]);

  // Immediately evict deleted background sessions from the 5-slot LRU DOM cache
  useEffect(() => {
    if (existingSessionFiles.size === 0) return;
    setLruViews((prev) => {
      const filtered = prev.filter(
        (v) =>
          v.sessionFile === sessionView?.sessionFile ||
          existingSessionFiles.has(v.sessionFile)
      );
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [existingSessionFiles, sessionView?.sessionFile]);

  const statusEntries = sessionView ? Object.entries(sessionView.extensionStatuses) : [];
  const showWinControlsHere = !isMac && !drawerOpen;

  return (
    <main className="main-chat-column">
      {/* 顶部会话标题栏 */}
      <header
        className={`conversation-topbar drag ${
          isMac && sidebarCollapsed ? "mac-collapsed-inset" : ""
        }`}
      >
        <div className="topbar-left no-drag">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开左侧栏 (Cmd/Ctrl+B)"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={15} />
            </button>
          )}
          {activeProject && (
            <>
              <span className="topbar-breadcrumb-project" title={activeProject.rootDir}>
                <FolderOpen size={13.5} className="topbar-breadcrumb-icon" />
                <span className="topbar-breadcrumb-name">{activeProject.name}</span>
              </span>
              <span className="topbar-breadcrumb-sep" aria-hidden="true">
                /
              </span>
            </>
          )}
          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              type="text"
              className="topbar-title-input"
              value={titleDraft}
              aria-label="重命名当前会话"
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void commitTitleRename()}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitTitleRename();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelTitleRename();
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="topbar-title-btn"
              title={canRenameSession ? "点击重命名当前会话" : undefined}
              disabled={!canRenameSession}
              onClick={beginTitleRename}
            >
              <span className="topbar-title">{currentSessionTitle}</span>
            </button>
          )}
          {sessionView?.isStreaming && (
            <span className="pulse-dot" title="测试会话正在运行中" />
          )}
        </div>

        <div className="topbar-right no-drag">
          <button
            type="button"
            className={`icon-btn ${drawerOpen ? "active" : ""}`}
            title={
              drawerOpen
                ? "收起工作台面板 (Cmd/Ctrl+J)"
                : "展开工作台面板 (Cmd/Ctrl+J)"
            }
            aria-pressed={drawerOpen}
            onClick={() => onToggleDrawer()}
          >
            {drawerOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
          </button>

          {showWinControlsHere && (
            <div className="window-controls-bar">
              <button
                type="button"
                className="win-ctrl-btn"
                title="最小化"
                onClick={() => void window.qaDesktop.minimizeWindow()}
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                className="win-ctrl-btn"
                title={isWindowMaximized ? "还原窗口" : "最大化"}
                onClick={() => void window.qaDesktop.toggleMaximizeWindow()}
              >
                {isWindowMaximized ? <Copy size={12} /> : <Square size={12} />}
              </button>
              <button
                type="button"
                className="win-ctrl-btn close"
                title="关闭窗口"
                onClick={() => void window.qaDesktop.closeWindow()}
              >
                <X size={15} />
              </button>
            </div>
          )}
        </div>
      </header>

      {/* .session-panes 叠放滚动条位置保活 (LRU 上限 5 个 DOM，删除会话自动回收) */}
      <div className="session-panes">
        {lruViews.map((v) => (
          <SingleSessionPane
            key={v.sessionFile}
            view={v}
            isActive={v.sessionFile === sessionView?.sessionFile}
            forceScrollSignal={forceScrollSignal}
            projects={projects}
            activeProject={activeProject}
            skills={skills}
            onSelectProject={onSelectProject}
            onOpenBindModal={onOpenBindModal}
            onQuickFillInput={(txt) => {
              setInput(txt);
              textareaRef.current?.focus();
            }}
            onOpenReportInDrawer={onOpenReportInDrawer}
            onForkTurn={onForkTurn}
            onEditUserMessage={handleEditUserMessageWithScroll}
            onSwitchRevision={onSwitchRevision}
            onDeleteUserTurn={onDeleteUserTurn}
            onScrollStateChange={(visible, fn) => {
              setShowScrollFab(visible);
              scrollActiveFnRef.current = fn;
            }}
          />
        ))}

        {showScrollFab && (
          <button
            type="button"
            className="scroll-to-bottom-fab"
            onClick={() => scrollActiveFnRef.current()}
          >
            <ArrowDown size={13} /> 回到底部
          </button>
        )}
      </div>

      {/* ExtensionUIContext.setStatus 底部状态条 */}
      {statusEntries.length > 0 && (
        <div className="extension-status-strip">
          {statusEntries.map(([k, val]) => (
            <span key={k}>
              <strong>{k}:</strong> {val}
            </span>
          ))}
        </div>
      )}

      {/* 底部悬浮输入舱 */}
      <Composer
        input={input}
        onChangeInput={setInput}
        quotedText={quotedText}
        onClearQuotedText={onClearQuotedText}
        textareaRef={textareaRef}
        sessionView={sessionView}
        catalog={catalog}
        skills={skills}
        onOpenModelSettings={onOpenModelSettings}
        onSelectModel={onSelectModel}
        onChangeThinkingLevel={onChangeThinkingLevel}
        onSendPrompt={handleSendPromptWithScroll}
        onReorderQueuedPrompt={onReorderQueuedPrompt}
        onRemoveQueuedPrompt={onRemoveQueuedPrompt}
        onEditQueuedPrompt={onEditQueuedPrompt}
        onSendQueuedNow={handleSendQueuedNowWithScroll}
        onAbort={onAbort}
        onCompact={onCompact}
        onToast={onToast}
      />
    </main>
  );
};
