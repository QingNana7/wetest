import type {
  AgentSession,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  cleanUserDisplayText,
  extractImagesFromContent,
  extractTextFromContent,
} from "./transcript-projector.js";

export interface UserRevisionInfo {
  activeRevision: number;
  revisionCount: number;
  siblingEntryIds: string[];
}

function buildEntryIndexes(allEntries: SessionEntry[]) {
  const byId = new Map<string, SessionEntry>();
  const childrenByParent = new Map<string, SessionEntry[]>();

  for (const entry of allEntries) {
    byId.set(entry.id, entry);
    if (entry.parentId !== null) {
      const list = childrenByParent.get(entry.parentId) ?? [];
      list.push(entry);
      childrenByParent.set(entry.parentId, list);
    }
  }
  return { byId, childrenByParent };
}

/**
 * Follow the latest child chain from `startEntryId` to find the deepest leaf
 * on that branch's most recently active path.
 */
export function findLatestLeafForEntry(
  sessionManager: SessionManager,
  startEntryId: string
): string {
  const allEntries = sessionManager.getEntries();
  const { childrenByParent } = buildEntryIndexes(allEntries);
  let curr = startEntryId;
  while (true) {
    const kids = childrenByParent.get(curr);
    if (!kids || kids.length === 0) break;
    curr = kids[kids.length - 1].id;
  }
  return curr;
}

/**
 * Compute entry IDs omitted (`replacement === null`) along the path from root to `leafId`.
 */
function collectOmittedIdsAtNode(
  leafId: string | null,
  byId: Map<string, SessionEntry>
): Set<string> {
  if (!leafId) return new Set();
  const chain: SessionEntry[] = [];
  const visited = new Set<string>();
  let currId: string | null = leafId;
  while (currId && !visited.has(currId)) {
    visited.add(currId);
    const entry = byId.get(currId);
    if (!entry) break;
    chain.push(entry);
    currId = entry.parentId;
  }
  chain.reverse();

  const omitted = new Set<string>();
  for (const e of chain) {
    if (e.type === "context_edit") {
      if (e.replacement === null) {
        omitted.add(e.targetId);
      } else {
        omitted.delete(e.targetId);
      }
    }
  }
  return omitted;
}

/**
 * Group non-deleted user message entries by their nearest visible conversation
 * ancestor so `< activeRevision / revisionCount >` branch navigation works across edits.
 */
export function computeUserRevisionMap(
  sessionManager: SessionManager
): Map<string, UserRevisionInfo> {
  const allEntries = sessionManager.getEntries();
  const { byId, childrenByParent } = buildEntryIndexes(allEntries);

  const findLeaf = (startId: string): string => {
    let curr = startId;
    while (true) {
      const kids = childrenByParent.get(curr);
      if (!kids || kids.length === 0) break;
      curr = kids[kids.length - 1].id;
    }
    return curr;
  };

  const groupsByAnchor = new Map<string, string[]>();

  for (const entry of allEntries) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const rawText = extractTextFromContent(entry.message.content);
    const hasImg = extractImagesFromContent(entry.message.content).length > 0;
    if (!rawText.trim() && !hasImg) continue;

    // Skip user entries that were deleted (`context_edit` -> null) on their branch leaf
    const branchLeafId = findLeaf(entry.id);
    const omittedOnBranch = collectOmittedIdsAtNode(branchLeafId, byId);
    if (omittedOnBranch.has(entry.id)) continue;

    const omittedBeforeEntry = collectOmittedIdsAtNode(entry.parentId, byId);
    let anchorKey = "__root__";
    let parentCursor = entry.parentId;
    const seen = new Set<string>();

    while (parentCursor && !seen.has(parentCursor)) {
      seen.add(parentCursor);
      const anc = byId.get(parentCursor);
      if (!anc) break;
      const isVisibleAnchor =
        anc.type === "compaction" ||
        anc.type === "branch_summary" ||
        (anc.type === "message" &&
          !omittedBeforeEntry.has(anc.id) &&
          (anc.message.role === "user" ||
            anc.message.role === "assistant" ||
            anc.message.role === "toolResult"));
      if (isVisibleAnchor) {
        anchorKey = anc.id;
        break;
      }
      parentCursor = anc.parentId;
    }

    const siblings = groupsByAnchor.get(anchorKey) ?? [];
    siblings.push(entry.id);
    groupsByAnchor.set(anchorKey, siblings);
  }

  const result = new Map<string, UserRevisionInfo>();
  for (const siblingEntryIds of groupsByAnchor.values()) {
    siblingEntryIds.forEach((entryId, idx) => {
      result.set(entryId, {
        activeRevision: idx + 1,
        revisionCount: siblingEntryIds.length,
        siblingEntryIds,
      });
    });
  }
  return result;
}

/**
 * Move the session leaf right before `entryId` so the next prompt creates a sibling branch.
 */
export function branchBeforeUserEntry(session: AgentSession, entryId: string): void {
  if (session.isStreaming || session.isCompacting) {
    throw new Error("请等待当前生成或压缩完成后再编辑消息");
  }
  const target = session.sessionManager.getEntry(entryId);
  if (!target || target.type !== "message" || target.message.role !== "user") {
    throw new Error("未找到对应的用户消息节点");
  }

  if (target.parentId === null) {
    session.sessionManager.resetLeaf();
  } else {
    session.sessionManager.branch(target.parentId);
  }
  session.refreshContext();
  (session.state as { errorMessage?: string }).errorMessage = undefined;
}

/**
 * Switch the active leaf to the latest leaf of a sibling user message branch (`< 1 / 2 >`).
 */
export function activateUserSiblingBranch(
  session: AgentSession,
  targetEntryId: string
): void {
  if (session.isStreaming || session.isCompacting) {
    throw new Error("请等待当前生成或压缩完成后再切换分支");
  }
  const target = session.sessionManager.getEntry(targetEntryId);
  if (!target) {
    throw new Error("目标分支节点不存在");
  }
  const leafId = findLatestLeafForEntry(session.sessionManager, targetEntryId);
  session.sessionManager.branch(leafId);
  session.refreshContext();
  (session.state as { errorMessage?: string }).errorMessage = undefined;
}

/**
 * Omit a user message and its entire turn (all assistant/toolResult entries until
 * the next visible user message) from the active branch via `appendContextEdit(..., null)`.
 */
export function deleteUserTurnEntries(
  session: AgentSession,
  entryId: string
): { deletedCount: number; retractedText: string } {
  if (session.isStreaming || session.isCompacting) {
    throw new Error("请等待当前回复停止后再删除或撤回");
  }
  const projection = session.sessionManager.buildSessionProjection();
  const startIdx = projection.entries.findIndex(
    (pe) => pe.sourceEntry.id === entryId && pe.messages.length > 0
  );
  if (startIdx < 0) {
    throw new Error("未在当前会话分支中找到该条消息");
  }

  const firstUserMsg = projection.entries[startIdx].messages.find((m) => m.role === "user");
  const retractedText = firstUserMsg
    ? cleanUserDisplayText(extractTextFromContent((firstUserMsg as { content: unknown }).content))
    : "";

  const targetIds: string[] = [];
  for (let i = startIdx; i < projection.entries.length; i++) {
    const pe = projection.entries[i];
    if (i > startIdx && pe.messages.some((m) => m.role === "user")) {
      break;
    }
    if (pe.messages.length === 0) continue;
    const se = pe.sourceEntry;
    const editable =
      se.type === "custom_message" ||
      (se.type === "message" &&
        (se.message.role === "user" ||
          se.message.role === "assistant" ||
          se.message.role === "toolResult"));
    if (editable) {
      targetIds.push(se.id);
    }
  }

  for (const id of targetIds) {
    session.sessionManager.appendContextEdit(id, null);
  }
  session.refreshContext();
  (session.state as { errorMessage?: string }).errorMessage = undefined;

  return { deletedCount: targetIds.length, retractedText };
}
