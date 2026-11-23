import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export interface ThemedSelectOption {
  value: string;
  label: string;
}

export interface ThemedSelectDropdownProps {
  value: string;
  options: ThemedSelectOption[];
  placeholder?: string;
  emptyLabel?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  variant?: "pill" | "field";
  className?: string;
  popoverMinWidth?: number;
  onChange: (nextValue: string) => void;
}

interface PopoverPosition {
  left: number;
  top: number;
  minWidth: number;
}

export const ThemedSelectDropdown: React.FC<ThemedSelectDropdownProps> = ({
  value,
  options,
  placeholder = "请选择…",
  emptyLabel = "暂无可选项",
  disabled = false,
  title,
  ariaLabel,
  variant = "field",
  className = "",
  popoverMinWidth = 168,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPosition>({
    left: 0,
    top: 0,
    minWidth: popoverMinWidth,
  });

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const isDisabled = disabled || options.length === 0;
  const selectedOption = options.find((opt) => opt.value === value) ?? null;
  const displayLabel =
    options.length === 0
      ? emptyLabel
      : (selectedOption?.label ?? placeholder);

  useEffect(() => {
    if (isDisabled && open) {
      setOpen(false);
    }
  }, [isDisabled, open]);

  const computePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const anchor = triggerEl.getBoundingClientRect();
    const margin = 8;
    const minWidth = Math.min(
      window.innerWidth - margin * 2,
      Math.max(popoverMinWidth, Math.round(anchor.width))
    );

    const popEl = popoverRef.current;
    const popWidth = popEl ? popEl.offsetWidth : minWidth;
    const popHeight = popEl ? popEl.offsetHeight : 0;

    const left = Math.max(
      margin,
      Math.min(anchor.left, window.innerWidth - popWidth - margin)
    );

    let top = anchor.bottom + 5;
    if (
      popHeight > 0 &&
      top + popHeight > window.innerHeight - margin &&
      anchor.top - popHeight - 5 >= margin
    ) {
      top = anchor.top - popHeight - 5;
    }

    setPos((prev) =>
      prev.left === left && prev.top === top && prev.minWidth === minWidth
        ? prev
        : { left, top, minWidth }
    );
  }, [popoverMinWidth]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [computePosition, open, options.length]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const onResize = () => {
      setOpen(false);
    };

    const onScroll = (e: Event) => {
      if (e.target && popoverRef.current?.contains(e.target as Node)) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);

    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const handleToggle = () => {
    if (isDisabled) return;
    if (!open && triggerRef.current) {
      const anchor = triggerRef.current.getBoundingClientRect();
      const margin = 8;
      const minWidth = Math.min(
        window.innerWidth - margin * 2,
        Math.max(popoverMinWidth, Math.round(anchor.width))
      );
      setPos({
        left: Math.max(margin, anchor.left),
        top: anchor.bottom + 5,
        minWidth,
      });
    }
    setOpen((prev) => !prev);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={isDisabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel || title}
        title={title || displayLabel}
        className={`themed-select-trigger variant-${variant} ${
          open ? "open" : ""
        } ${className}`.trim()}
        onClick={handleToggle}
      >
        <span className="themed-select-trigger-label">{displayLabel}</span>
        <ChevronDown
          size={12}
          className={`themed-select-chevron ${open ? "rotated" : ""}`}
        />
      </button>

      {open &&
        !isDisabled &&
        createPortal(
          <div
            ref={popoverRef}
            role="listbox"
            data-custom-select-portal="true"
            className="themed-select-popover"
            style={{
              left: pos.left,
              top: pos.top,
              minWidth: pos.minWidth,
            }}
          >
            {options.map((opt) => {
              const isSelected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  title={opt.label}
                  className={`themed-select-option ${isSelected ? "selected" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    if (opt.value !== value) {
                      onChange(opt.value);
                    }
                  }}
                >
                  <span className="themed-select-option-label">{opt.label}</span>
                  {isSelected && (
                    <Check size={13} className="themed-select-check" />
                  )}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};
