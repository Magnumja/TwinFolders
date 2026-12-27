"use client";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { motionTokens, springs } from "../lib/motion-tokens";
import { IconMore } from "./ui";

export type MenuItem = { label: string; onSelect: () => void; danger?: boolean } | "separator";

/**
 * The "⋯" actions menu used by folder rows and computer cards: one trigger,
 * items grouped by topic with separators, destructive ones last and red.
 * Opens from the trigger's corner with a quick spring; Esc or a click
 * outside closes it.
 */
export function ActionMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items_ = () => Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  // Opening moves focus into the menu; Escape gives it back to the row's trigger.
  useEffect(() => {
    if (!open) return;
    // Cancelled if something is picked first: it must not take the focus from the dialog that opened.
    const id = requestAnimationFrame(() => items_()[0]?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);
  const onMenuKey = (e: React.KeyboardEvent) => {
    const list = items_();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const j = e.key === "ArrowDown" ? (i + 1) % list.length : e.key === "ArrowUp" ? (i - 1 + list.length) % list.length : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : -1;
    if (j >= 0) {
      e.preventDefault();
      list[j]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        setOpen(false);
        trigger.current?.focus();
      } else if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="row-menu" ref={ref}>
      <button ref={trigger} className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <IconMore />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className="menu"
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKey}
            initial={{ opacity: 0, scale: motionTokens.scale.subtle, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: motionTokens.scale.subtle, y: -4 }}
            transition={springs.instant}
          >
            {items.map((it, i) =>
              it === "separator" ? (
                <hr key={`sep-${i}`} />
              ) : (
                <button
                  key={it.label}
                  role="menuitem"
                  className={it.danger ? "danger" : undefined}
                  onClick={() => {
                    setOpen(false);
                    it.onSelect();
                  }}
                >
                  {it.label}
                </button>
              ),
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
