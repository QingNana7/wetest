import React, { useMemo, useRef, useState } from "react";
import type { Components } from "react-markdown";
import { Check, Copy } from "lucide-react";

function extractPlainText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join("");
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return "";
}

function detectCodeLanguage(children: React.ReactNode): string {
  const childArray = React.Children.toArray(children);
  for (const child of childArray) {
    if (React.isValidElement<{ className?: string }>(child)) {
      const cls = child.props.className ?? "";
      const match = /language-([a-zA-Z0-9_+-]+)/.exec(cls);
      if (match?.[1]) {
        return match[1].toLowerCase();
      }
    }
  }
  return "";
}

/**
 * Shared fenced `<pre>` renderer for GFM Markdown across center chat & right report preview.
 * Keeps an inner `<pre>` element so code-block selection guards (`closest("pre")`) work natively.
 */
export const MarkdownCodeBlock: React.FC<
  React.ComponentPropsWithoutRef<"pre"> & { node?: unknown }
> = ({ children }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  const { language, cleanCode } = useMemo(() => {
    const lang = detectCodeLanguage(children);
    const raw = extractPlainText(children).replace(/\n$/, "");
    return { language: lang, cleanCode: raw };
  }, [children]);

  const handleCopy = async () => {
    if (!cleanCode) return;
    try {
      await navigator.clipboard.writeText(cleanCode);
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-block-header">
        <span className="md-code-block-lang">{language || "code"}</span>
        <button
          type="button"
          className={`md-code-copy-btn ${copied ? "copied" : ""}`}
          title={copied ? "已复制代码" : "复制代码"}
          aria-label={copied ? "已复制代码" : "复制代码"}
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <>
              <Check size={12} />
              <span>已复制</span>
            </>
          ) : (
            <Copy size={12.5} />
          )}
        </button>
      </div>
      <pre className="md-code-block-pre">{children}</pre>
    </div>
  );
};

export const MARKDOWN_PROSE_COMPONENTS: Components = {
  pre: MarkdownCodeBlock,
};
