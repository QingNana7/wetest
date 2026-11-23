import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  Plus,
  Send,
  Square,
  X,
  Zap,
} from "lucide-react";
import type {
  ActiveSessionView,
  ComposerAttachment,
  ComposerPasteFileInput,
  ModelCatalogState,
  QaThinkingLevel,
  QueuedPromptEditDraft,
  QueuedPromptItem,
  SkillItem,
  ToastNotice,
} from "../../shared/ipc-types.js";
import { ComposerModelPicker } from "./ComposerModelPicker.js";
import { ContextUsageBadge } from "./ContextUsageBadge.js";
import { SlashMenu, type SlashCandidateItem } from "./SlashMenu.js";

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_COMPOSER_ATTACHMENTS = 10;

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readBrowserFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

interface ComposerProps {
  input: string;
  onChangeInput: (val: string) => void;
  quotedText?: string | null;
  onClearQuotedText?: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  sessionView: ActiveSessionView | null;
  catalog: ModelCatalogState | null;
  skills: SkillItem[];
  onOpenModelSettings: () => void;
  onSelectModel: (
    provider: string,
    modelId: string,
    thinkingLevel: QaThinkingLevel
  ) => Promise<void>;
  onChangeThinkingLevel: (level: QaThinkingLevel) => Promise<void>;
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
  onAbort: () => Promise<void>;
  onCompact: () => Promise<void>;
  onToast?: (message: string, level?: ToastNotice["level"]) => void;
}

export const Composer: React.FC<ComposerProps> = ({
  input,
  onChangeInput,
  quotedText = null,
  onClearQuotedText,
  textareaRef,
  sessionView,
  catalog,
  skills,
  onOpenModelSettings,
  onSelectModel,
  onChangeThinkingLevel,
  onSendPrompt,
  onReorderQueuedPrompt,
  onRemoveQueuedPrompt,
  onEditQueuedPrompt,
  onSendQueuedNow,
  onAbort,
  onCompact,
  onToast,
}) => {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const [skillPopoverOpen, setSkillPopoverOpen] = useState(false);
  const [slashDismissedForInput, setSlashDismissedForInput] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isImportingFiles, setIsImportingFiles] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{
    name: string;
    dataUrl: string;
  } | null>(null);

  const slashMenuRef = useRef<HTMLDivElement | null>(null);
  const skillsBtnRef = useRef<HTMLButtonElement | null>(null);
  const dragDepthRef = useRef(0);
  const prevProjectIdRef = useRef<string | undefined>(sessionView?.projectId);

  const isStreaming = Boolean(sessionView?.isStreaming);
  const isCompacting = Boolean(sessionView?.isCompacting);
  const queuedPrompts = sessionView?.queuedPrompts ?? [];

  // Clear staged workspace-scoped attachments & unsent quote when switching across distinct projects
  useEffect(() => {
    const nextPid = sessionView?.projectId;
    if (prevProjectIdRef.current && nextPid && prevProjectIdRef.current !== nextPid) {
      setAttachments([]);
      onClearQuotedText?.();
    }
    if (nextPid) {
      prevProjectIdRef.current = nextPid;
    }
  }, [onClearQuotedText, sessionView?.projectId]);

  const allSkillCandidates = useMemo<SlashCandidateItem[]>(
    () => [
      ...skills.map((s) => ({
        cmd: `/${s.name}`,
        desc: s.description,
        badge: s.source === "local" ? "内置 QA Skill" : s.source,
      })),
      {
        cmd: "/compact",
        desc: "压缩当前会话历史与网页快照，释放上下文窗口",
        badge: "系统命令",
      },
    ],
    [skills]
  );

  const trimmedStart = input.trimStart();
  const hasLeadingSlashToken =
    trimmedStart.startsWith("/") &&
    !trimmedStart.includes(" ") &&
    !trimmedStart.includes("\n");

  useEffect(() => {
    if (!hasLeadingSlashToken && slashDismissedForInput !== null) {
      setSlashDismissedForInput(null);
    }
  }, [hasLeadingSlashToken, slashDismissedForInput]);

  const typedSlashCandidates = useMemo<SlashCandidateItem[]>(() => {
    if (!hasLeadingSlashToken || slashDismissedForInput === input) {
      return [];
    }
    const query = trimmedStart.slice(1).toLowerCase();
    return allSkillCandidates.filter((item) =>
      item.cmd.slice(1).toLowerCase().includes(query)
    );
  }, [
    allSkillCandidates,
    hasLeadingSlashToken,
    input,
    slashDismissedForInput,
    trimmedStart,
  ]);

  const isSlashAutocompleteVisible = !skillPopoverOpen && typedSlashCandidates.length > 0;
  const visibleMenuCandidates = skillPopoverOpen
    ? allSkillCandidates
    : isSlashAutocompleteVisible
      ? typedSlashCandidates
      : [];
  const menuMode: "button" | "slash" = skillPopoverOpen ? "button" : "slash";
  const isMenuVisible = visibleMenuCandidates.length > 0;

  useEffect(() => {
    setSlashIndex(0);
  }, [skillPopoverOpen, visibleMenuCandidates.length]);

  const applyCandidate = useCallback(
    (cmd: string) => {
      const triggeredFromSlashInput = !skillPopoverOpen && hasLeadingSlashToken;
      setSkillPopoverOpen(false);
      setSlashDismissedForInput(null);

      if (cmd === "/compact") {
        if (triggeredFromSlashInput) {
          onChangeInput("");
        }
        void onCompact();
        return;
      }

      const skillName = cmd.startsWith("/") ? cmd.slice(1) : cmd;
      setSelectedSkill(skillName);
      if (triggeredFromSlashInput) {
        onChangeInput("");
      }
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    },
    [hasLeadingSlashToken, onChangeInput, onCompact, skillPopoverOpen, textareaRef]
  );

  // Close `skillPopoverOpen` or typed `/` autocomplete on outside mousedown or `Escape`
  useEffect(() => {
    if (!isMenuVisible) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (slashMenuRef.current?.contains(target) || skillsBtnRef.current?.contains(target)) {
        return;
      }
      if (skillPopoverOpen) {
        setSkillPopoverOpen(false);
      } else if (isSlashAutocompleteVisible) {
        setSlashDismissedForInput(input);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (skillPopoverOpen) {
          setSkillPopoverOpen(false);
          textareaRef.current?.focus();
        } else if (isSlashAutocompleteVisible) {
          setSlashDismissedForInput(input);
        }
        return;
      }

      if (skillPopoverOpen && document.activeElement !== textareaRef.current) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setSlashIndex((i) => (i + 1) % visibleMenuCandidates.length);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setSlashIndex(
            (i) => (i - 1 + visibleMenuCandidates.length) % visibleMenuCandidates.length
          );
        } else if ((e.key === "Enter" && !e.altKey) || e.key === "Tab") {
          e.preventDefault();
          const chosen = visibleMenuCandidates[slashIndex] ?? visibleMenuCandidates[0];
          if (chosen) {
            applyCandidate(chosen.cmd);
          }
        }
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    applyCandidate,
    input,
    isMenuVisible,
    isSlashAutocompleteVisible,
    skillPopoverOpen,
    slashIndex,
    textareaRef,
    visibleMenuCandidates,
  ]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setLightboxImage(null);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightboxImage]);

  const mergeAttachments = useCallback(
    (incoming: ComposerAttachment[]) => {
      if (incoming.length === 0) return;
      setAttachments((prev) => {
        const next = [...prev, ...incoming];
        if (next.length > MAX_COMPOSER_ATTACHMENTS) {
          onToast?.(
            `单条消息最多附加 ${MAX_COMPOSER_ATTACHMENTS} 个文件，超出部分已忽略`,
            "warning"
          );
          return next.slice(0, MAX_COMPOSER_ATTACHMENTS);
        }
        return next;
      });
    },
    [onToast]
  );

  const handlePickFiles = async () => {
    if (attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      onToast?.(`单次最多添加 ${MAX_COMPOSER_ATTACHMENTS} 个附件`, "warning");
      return;
    }
    setIsImportingFiles(true);
    try {
      const picked = await window.qaDesktop.pickComposerFiles();
      mergeAttachments(picked);
      textareaRef.current?.focus();
    } catch (err) {
      onToast?.(
        `导入附件失败：${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    } finally {
      setIsImportingFiles(false);
    }
  };

  const importBrowserFiles = useCallback(
    async (rawFiles: File[]) => {
      if (rawFiles.length === 0) return;
      const remainingSlots = MAX_COMPOSER_ATTACHMENTS - attachments.length;
      if (remainingSlots <= 0) {
        onToast?.(`单次最多添加 ${MAX_COMPOSER_ATTACHMENTS} 个附件`, "warning");
        return;
      }

      const candidates = rawFiles.slice(0, remainingSlots);
      if (rawFiles.length > remainingSlots) {
        onToast?.(
          `单次最多添加 ${MAX_COMPOSER_ATTACHMENTS} 个附件，多余文件已忽略`,
          "warning"
        );
      }

      const validFiles: File[] = [];
      for (const file of candidates) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          onToast?.(
            `文件 "${file.name || "未命名文件"}" 超过 20MB 上限，已跳过`,
            "warning"
          );
          continue;
        }
        validFiles.push(file);
      }

      if (validFiles.length === 0) return;

      setIsImportingFiles(true);
      try {
        const payloads: ComposerPasteFileInput[] = await Promise.all(
          validFiles.map(async (f) => ({
            name: f.name || undefined,
            mimeType: f.type || undefined,
            dataBase64: await readBrowserFileAsBase64(f),
          }))
        );
        const imported = await window.qaDesktop.pasteComposerFiles(payloads);
        mergeAttachments(imported);
        textareaRef.current?.focus();
      } catch (err) {
        onToast?.(
          `粘贴或拖入文件失败：${err instanceof Error ? err.message : String(err)}`,
          "error"
        );
      } finally {
        setIsImportingFiles(false);
      }
    },
    [attachments.length, mergeAttachments, onToast, textareaRef]
  );

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;

    const extractedFiles: File[] = [];
    if (dt.files && dt.files.length > 0) {
      extractedFiles.push(...Array.from(dt.files));
    } else if (dt.items && dt.items.length > 0) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) extractedFiles.push(f);
        }
      }
    }

    if (extractedFiles.length === 0) {
      return;
    }

    const plainText = dt.getData("text/plain");
    const hasHtml = Array.from(dt.types).includes("text/html");
    const looksLikeRichTextWithFallbackBitmap =
      plainText.trim().length > 0 &&
      hasHtml &&
      extractedFiles.every(
        (f) => f.type.startsWith("image/") && (!f.name || /^image\.[a-z]+$/i.test(f.name))
      );

    if (looksLikeRichTextWithFallbackBitmap) {
      return;
    }

    e.preventDefault();
    void importBrowserFiles(extractedFiles);
  };

  const hasQuotedText = Boolean(quotedText && quotedText.trim().length > 0);
  const canSubmit =
    input.trim().length > 0 ||
    attachments.length > 0 ||
    selectedSkill !== null ||
    hasQuotedText;

  const triggerSubmit = async (behavior?: "steer" | "followUp") => {
    if (!canSubmit || isImportingFiles) return;
    const trimmed = input.trim();
    const savedQuote = quotedText?.trim() ?? "";
    let effectiveSkill = selectedSkill;
    let bodyInput = trimmed;

    if (!effectiveSkill && trimmed.startsWith("/")) {
      const leadSkillMatch = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/);
      if (leadSkillMatch && skills.some((s) => s.name === leadSkillMatch[1])) {
        effectiveSkill = leadSkillMatch[1];
        bodyInput = (leadSkillMatch[2] ?? "").trim();
      }
    }

    const quoteBlock = savedQuote
      ? `${savedQuote
          .split(/\r?\n/)
          .map((line) => (line.trim().length > 0 ? `> ${line}` : ">"))
          .join("\n")}\n\n`
      : "";
    const combinedBody = quoteBlock
      ? bodyInput
        ? `${quoteBlock}${bodyInput}`
        : quoteBlock.trimEnd()
      : bodyInput;

    const outboundText = effectiveSkill
      ? combinedBody
        ? quoteBlock
          ? `/${effectiveSkill}\n\n${combinedBody}`
          : `/${effectiveSkill} ${combinedBody}`
        : `/${effectiveSkill}`
      : combinedBody;
    const outboundAttachments = attachments.length > 0 ? [...attachments] : undefined;

    onChangeInput("");
    onClearQuotedText?.();
    setSelectedSkill(null);
    setAttachments([]);
    setSkillPopoverOpen(false);
    setSlashDismissedForInput(null);

    await onSendPrompt(outboundText, behavior, outboundAttachments, {
      rawInputText: combinedBody,
      selectedSkill: effectiveSkill,
    });
  };

  const handleEditQueuedRow = async (item: QueuedPromptItem) => {
    if (canSubmit) {
      onToast?.(
        "输入舱已有未发送草稿，请先发送或清空当前草稿后再回填编辑排队消息",
        "warning"
      );
      textareaRef.current?.focus();
      return;
    }
    const draft = await onEditQueuedPrompt(item.id);
    if (!draft) return;
    onChangeInput(draft.rawInputText ?? "");
    setSelectedSkill(draft.selectedSkill ?? null);
    setAttachments(draft.attachments ?? []);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  };

  const firstNormalQueueIdx = queuedPrompts.findIndex((q) => !q.promoted);
  let lastNormalQueueIdx = -1;
  for (let i = queuedPrompts.length - 1; i >= 0; i--) {
    if (!queuedPrompts[i].promoted) {
      lastNormalQueueIdx = i;
      break;
    }
  }

  const hasTopTray = selectedSkill !== null || attachments.length > 0;

  return (
    <div className="composer-dock-wrap">
      <div
        className={`composer-capsule ${isDragOver ? "drag-over" : ""}`}
        onDragEnter={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          dragDepthRef.current += 1;
          setIsDragOver(true);
        }}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!isDragOver) setIsDragOver(true);
        }}
        onDragLeave={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setIsDragOver(false);
          }
        }}
        onDrop={(e) => {
          dragDepthRef.current = 0;
          setIsDragOver(false);
          if (!e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
          e.preventDefault();
          void importBrowserFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <SlashMenu
          menuRef={slashMenuRef}
          mode={menuMode}
          candidates={visibleMenuCandidates}
          selectedIndex={slashIndex}
          onSelect={applyCandidate}
          onHoverIndex={setSlashIndex}
        />

        {queuedPrompts.length > 0 && (
          <div className="composer-queue-panel">
            <div className="composer-queue-header">
              <span className="composer-queue-title">
                待发送消息 ({queuedPrompts.length})
              </span>
              <span className="composer-queue-hint">
                Option/Alt+Enter 立即插话发送
              </span>
            </div>
            <div className="composer-queue-list">
              {queuedPrompts.map((item, idx) => {
                const canMoveUp =
                  !item.promoted &&
                  firstNormalQueueIdx >= 0 &&
                  idx > firstNormalQueueIdx;
                const canMoveDown =
                  !item.promoted &&
                  lastNormalQueueIdx >= 0 &&
                  idx < lastNormalQueueIdx;
                const summaryBody =
                  item.rawInputText.trim() ||
                  (item.selectedSkill ? "" : item.text) ||
                  (item.attachments?.length ? "请结合所附文件/截图进行分析与测试" : "");

                return (
                  <div key={item.id} className="composer-queue-row">
                    <div className="composer-queue-summary">
                      <span className="composer-queue-index">{idx + 1}</span>
                      {item.selectedSkill && (
                        <code className="composer-queue-skill-tag">
                          /{item.selectedSkill}
                        </code>
                      )}
                      {summaryBody && (
                        <span className="composer-queue-text" title={summaryBody}>
                          {summaryBody}
                        </span>
                      )}
                      {item.attachments && item.attachments.length > 0 && (
                        <span
                          className="composer-queue-attach-badge"
                          title={item.attachments.map((a) => a.name).join(", ")}
                        >
                          <Paperclip size={11} />
                          <span>{item.attachments.length}</span>
                        </span>
                      )}
                    </div>

                    <div className="composer-queue-actions">
                      <button
                        type="button"
                        className="composer-queue-icon-btn"
                        title="上移顺序"
                        aria-label="上移顺序"
                        disabled={!canMoveUp}
                        onClick={() => void onReorderQueuedPrompt(item.id, "up")}
                      >
                        <ArrowUp size={12.5} />
                      </button>
                      <button
                        type="button"
                        className="composer-queue-icon-btn"
                        title="下移顺序"
                        aria-label="下移顺序"
                        disabled={!canMoveDown}
                        onClick={() => void onReorderQueuedPrompt(item.id, "down")}
                      >
                        <ArrowDown size={12.5} />
                      </button>
                      <button
                        type="button"
                        className="composer-queue-send-now-btn"
                        title="立即转向插话至当前运行回合 (Steer)"
                        onClick={() => void onSendQueuedNow(item)}
                      >
                        <Zap size={11} />
                        <span>立即发送</span>
                      </button>
                      <button
                        type="button"
                        className="composer-queue-icon-btn"
                        title="撤回至输入框重新编辑"
                        aria-label="编辑待发送消息"
                        onClick={() => void handleEditQueuedRow(item)}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="composer-queue-icon-btn danger"
                        title="从待发送队列移除"
                        aria-label="移除待发送消息"
                        onClick={() => void onRemoveQueuedPrompt(item.id)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {hasQuotedText && (
          <div className="composer-quote-banner">
            <div className="composer-quote-bar" aria-hidden="true" />
            <div className="composer-quote-content" title={quotedText!.trim()}>
              {quotedText!.trim()}
            </div>
            <button
              type="button"
              className="composer-quote-remove-btn"
              title="移除引用内容"
              aria-label="移除引用内容"
              onClick={() => {
                onClearQuotedText?.();
                textareaRef.current?.focus();
              }}
            >
              <X size={12.5} />
            </button>
          </div>
        )}

        {hasTopTray && (
          <div className="composer-attachments-bar">
            {selectedSkill && (
              <span className="composer-skill-chip" title={`已挂载技能 /${selectedSkill}`}>
                <span className="composer-skill-chip-label">/{selectedSkill}</span>
                <button
                  type="button"
                  className="composer-chip-remove-btn"
                  aria-label={`移除技能 /${selectedSkill}`}
                  title="移除技能胶囊"
                  onClick={() => {
                    setSelectedSkill(null);
                    textareaRef.current?.focus();
                  }}
                >
                  <X size={12} />
                </button>
              </span>
            )}

            {attachments.map((att) =>
              att.kind === "image" ? (
                <div
                  key={att.id}
                  className="composer-image-thumb-item"
                  title={`${att.name} (${formatAttachmentSize(att.sizeBytes)})`}
                >
                  {att.previewDataUrl ? (
                    <button
                      type="button"
                      className="composer-image-thumb-preview-btn"
                      onClick={() =>
                        setLightboxImage({
                          name: att.name,
                          dataUrl: att.previewDataUrl!,
                        })
                      }
                    >
                      <img
                        src={att.previewDataUrl}
                        alt={att.name}
                        className="composer-image-thumb-img"
                      />
                    </button>
                  ) : (
                    <div className="composer-image-thumb-fallback">
                      <ImageIcon size={16} />
                    </div>
                  )}
                  <button
                    type="button"
                    className="composer-thumb-remove-btn"
                    aria-label={`移除图片 ${att.name}`}
                    title="移除图片"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                    }
                  >
                    <X size={10} />
                  </button>
                </div>
              ) : (
                <div
                  key={att.id}
                  className="composer-file-chip-item"
                  title={`${att.name} (${formatAttachmentSize(att.sizeBytes)})`}
                >
                  <FileText size={13.5} className="composer-file-chip-icon" />
                  <span className="composer-file-chip-name">{att.name}</span>
                  <span className="composer-file-chip-size">
                    {formatAttachmentSize(att.sizeBytes)}
                  </span>
                  <button
                    type="button"
                    className="composer-chip-remove-btn"
                    aria-label={`移除文件 ${att.name}`}
                    title="移除附件"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-textarea"
          placeholder={
            isStreaming
              ? "运行中：Enter 加入待发送队列，Option/Alt+Enter 立即插话转向…"
              : selectedSkill
                ? `已挂载 /${selectedSkill}：输入补充测试说明，或直接按 Enter 执行…`
                : "自由对话驱动测试，支持直接粘贴截图 / 拖入参考文件，或输入 / 唤醒 QA Skill…"
          }
          value={input}
          onChange={(e) => onChangeInput(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;

            // Alt/Option + Enter: immediate `steer` when composer has content,
            // or promote & steer the first waiting item when composer is empty!
            if (e.key === "Enter" && e.altKey && !e.shiftKey) {
              e.preventDefault();
              if (canSubmit) {
                void triggerSubmit(isStreaming ? "steer" : undefined);
              } else if (isStreaming && queuedPrompts.length > 0) {
                const firstWaiting =
                  queuedPrompts.find((q) => !q.promoted) ?? queuedPrompts[0];
                if (firstWaiting) {
                  void onSendQueuedNow(firstWaiting);
                }
              }
              return;
            }

            if (isMenuVisible) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSlashIndex((i) => (i + 1) % visibleMenuCandidates.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex(
                  (i) =>
                    (i - 1 + visibleMenuCandidates.length) % visibleMenuCandidates.length
                );
                return;
              }
              if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                e.preventDefault();
                const chosen =
                  visibleMenuCandidates[slashIndex] ?? visibleMenuCandidates[0];
                if (chosen) {
                  applyCandidate(chosen.cmd);
                }
                return;
              }
            }

            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void triggerSubmit(isStreaming ? "followUp" : undefined);
            }
          }}
        />

        <div className="composer-bottom-bar">
          <div className="composer-left-controls">
            <button
              type="button"
              className="composer-add-btn"
              title="添加图片或测试参考文件（支持直接粘贴截图或拖拽文件）"
              aria-label="添加图片或测试参考文件"
              disabled={isImportingFiles}
              onClick={() => void handlePickFiles()}
            >
              <Plus size={15} />
            </button>

            <button
              ref={skillsBtnRef}
              type="button"
              className={`composer-pill-btn composer-skills-trigger ${
                skillPopoverOpen || selectedSkill ? "active" : ""
              }`}
              title="展开 / 收起 QA Skills 菜单"
              aria-expanded={skillPopoverOpen}
              onClick={() => setSkillPopoverOpen((v) => !v)}
            >
              <span className="composer-skills-slash">/</span>
              <span>Skills ({skills.length})</span>
              <ChevronDown
                size={11}
                style={{
                  opacity: 0.72,
                  transform: skillPopoverOpen ? "rotate(180deg)" : "none",
                  transition: "transform var(--motion-duration-fast) ease",
                }}
              />
            </button>
          </div>

          <div className="composer-right-controls">
            <ContextUsageBadge
              usage={sessionView?.contextUsage}
              stats={sessionView?.sessionStats}
              isCompacting={isCompacting}
              isStreaming={isStreaming}
              onCompact={onCompact}
            />

            <ComposerModelPicker
              catalog={catalog}
              activeModelLabel={sessionView?.activeModelLabel ?? "配置模型"}
              thinkingLevel={sessionView?.thinkingLevel ?? catalog?.thinkingLevel ?? "medium"}
              onSelectModel={onSelectModel}
              onChangeThinkingLevel={onChangeThinkingLevel}
              onOpenModelSettings={onOpenModelSettings}
              onAfterSelectFocus={() => textareaRef.current?.focus()}
            />

            {isStreaming && !canSubmit ? (
              <button
                type="button"
                className="stop-run-btn"
                title="立即中止当前运行 (abort)"
                onClick={() => void onAbort()}
              >
                <Square size={11} fill="currentColor" /> 停止
              </button>
            ) : (
              <button
                type="button"
                className="send-round-btn"
                disabled={!canSubmit || isImportingFiles}
                title={
                  isStreaming
                    ? "发送待执行消息 (Enter) · Option/Alt+Enter 立即插话"
                    : "发送消息 (Enter)"
                }
                onClick={() => void triggerSubmit(isStreaming ? "followUp" : undefined)}
              >
                <Send size={12} /> 发送
              </button>
            )}
          </div>
        </div>
      </div>

      {lightboxImage && (
        <div
          className="attachment-lightbox-backdrop"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="attachment-lightbox-panel"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="attachment-lightbox-close"
              aria-label="关闭原图预览"
              onClick={() => setLightboxImage(null)}
            >
              <X size={16} />
            </button>
            <img
              src={lightboxImage.dataUrl}
              alt={lightboxImage.name}
              className="attachment-lightbox-img"
            />
            <div className="attachment-lightbox-caption">{lightboxImage.name}</div>
          </div>
        </div>
      )}
    </div>
  );
};
