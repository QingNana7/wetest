import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Quote } from "lucide-react";

interface QuotePopoverState {
  text: string;
  anchorCenterX: number;
  anchorTop: number;
  anchorBottom: number;
  left: number;
  top: number;
}

function nodeToElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function isZoneHidden(zone: Element): boolean {
  return Boolean(
    zone.closest("[hidden], .session-pane.hidden, .work-panel-dock.collapsed")
  );
}

/**
 * SelectionQuotePopover — 中栏对话正文、右栏报告/用例与激活态终端三区划词 `❝ 引用` 胶囊浮层：
 * - 严格拦截 `<pre>` 多行代码块内部/跨越选区、隐藏标签页（`[hidden]`）及可编辑输入控件；
 * - 100% 放行正文段落、列表、表格（含行内 `<code>`）以及激活终端 `.terminal-output-scroll`（`data-quote-zone="terminal"`）的报错选区；
 * - 点击后将选中文本推入输入舱引用条并清空原选区。
 */
export const SelectionQuotePopover: React.FC<{
  onQuote: (selectedText: string) => void;
}> = ({ onQuote }) => {
  const [popover, setPopover] = useState<QuotePopoverState | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const pointerDownRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const evaluateCurrentSelection = useCallback((): QuotePopoverState | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return null;
    }

    const trimmed = sel.toString().trim();
    if (!trimmed) {
      return null;
    }

    const anchorEl = nodeToElement(sel.anchorNode);
    const focusEl = nodeToElement(sel.focusNode);
    if (!anchorEl || !focusEl) {
      return null;
    }

    // Block editable controls & buttons
    const editableSelector = 'input, textarea, select, button, [contenteditable="true"]';
    if (anchorEl.closest(editableSelector) || focusEl.closest(editableSelector)) {
      return null;
    }

    // Both ends must reside within a `[data-quote-zone]` prose/report container
    const anchorZone = anchorEl.closest("[data-quote-zone]");
    const focusZone = focusEl.closest("[data-quote-zone]");
    if (!anchorZone || !focusZone || isZoneHidden(anchorZone) || isZoneHidden(focusZone)) {
      return null;
    }

    // Strictly block `<pre>` multi-line code blocks (and code block headers),
    // while explicitly allowing inline `<code>` spans inside paragraphs/lists/tables!
    if (
      anchorEl.closest("pre, .md-code-block") ||
      focusEl.closest("pre, .md-code-block")
    ) {
      return null;
    }

    const range = sel.getRangeAt(0);
    const preBlocks = document.querySelectorAll(
      "[data-quote-zone] pre, [data-quote-zone] .md-code-block"
    );
    for (const preNode of preBlocks) {
      try {
        if (range.intersectsNode(preNode)) {
          return null;
        }
      } catch {
        // Ignore detached DOM nodes
      }
    }

    let rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      const clientRects = Array.from(range.getClientRects());
      const nonEmpty = clientRects.find((r) => r.width > 0 || r.height > 0);
      if (!nonEmpty) {
        return null;
      }
      rect = nonEmpty;
    }

    if (
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth
    ) {
      return null;
    }

    const anchorCenterX = rect.left + rect.width / 2;
    const preferAbove = rect.top >= 54;
    const initialTop = preferAbove ? rect.top - 36 : rect.bottom + 8;

    return {
      text: trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}…` : trimmed,
      anchorCenterX,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
      left: Math.max(44, Math.min(anchorCenterX, window.innerWidth - 44)),
      top: Math.max(8, Math.min(initialTop, window.innerHeight - 40)),
    };
  }, []);

  const syncSelectionState = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      if (pointerDownRef.current) return;
      setPopover(evaluateCurrentSelection());
    });
  }, [evaluateCurrentSelection]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (pillRef.current?.contains(e.target as Node)) {
        return;
      }
      pointerDownRef.current = true;
      setPopover(null);
    };

    const onMouseUp = () => {
      pointerDownRef.current = false;
      syncSelectionState();
    };

    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setPopover(null);
        return;
      }
      if (!pointerDownRef.current) {
        syncSelectionState();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      syncSelectionState();
    };

    const onScrollOrResize = () => {
      setPopover(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPopover(null);
      }
    };

    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [syncSelectionState]);

  useLayoutEffect(() => {
    if (!popover || !pillRef.current) return;
    const pillRect = pillRef.current.getBoundingClientRect();
    const halfW = pillRect.width / 2;
    const margin = 10;
    const clampedLeft = Math.max(
      margin + halfW,
      Math.min(popover.anchorCenterX, window.innerWidth - margin - halfW)
    );
    let clampedTop = popover.anchorTop - pillRect.height - 8;
    if (clampedTop < 48) {
      clampedTop = Math.min(
        window.innerHeight - pillRect.height - margin,
        popover.anchorBottom + 8
      );
    }
    if (Math.abs(clampedLeft - popover.left) > 0.5 || Math.abs(clampedTop - popover.top) > 0.5) {
      setPopover((prev) => (prev ? { ...prev, left: clampedLeft, top: clampedTop } : null));
    }
  }, [popover]);

  if (!popover) return null;

  return (
    <button
      ref={pillRef}
      type="button"
      className="selection-quote-pill"
      style={{
        left: popover.left,
        top: popover.top,
      }}
      onMouseDown={(e) => {
        // Prevent browser from collapsing text selection before click completes
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const quoted = popover.text;
        setPopover(null);
        window.getSelection()?.removeAllRanges();
        onQuote(quoted);
      }}
    >
      <Quote size={12} />
      <span>引用</span>
    </button>
  );
};
