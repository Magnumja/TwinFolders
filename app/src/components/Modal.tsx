"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { motionTokens, springs } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { IconClose } from "./ui";

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open dialogs, the last one on top. The password dialog opens over others,
 * and a closing one is still here while its exit animation runs. */
const stack: { el: HTMLElement | null; opener: HTMLElement | null }[] = [];

/**
 * Accessible animated dialog. Render inside <AnimatePresence> at the call
 * site so the exit animation runs. Esc closes, Tab is trapped, page scroll
 * is locked, focus returns to the opener.
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { reduce } = useSafeMotion();
  // Latest onClose without re-running the effect: callers pass inline
  // lambdas and the panel re-renders every poll, which used to steal focus
  // from inputs every 3 s.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Read while rendering: by the effect, an autofocused field already has the focus.
  const opener = useRef(document.activeElement as HTMLElement | null);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    const me = { el, opener: opener.current };
    stack.push(me);
    document.body.style.overflow = "hidden";
    if (!el?.contains(document.activeElement)) (el?.querySelector<HTMLElement>("[data-autofocus]") ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== me) return;
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !ref.current) return;
      const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!ref.current.contains(document.activeElement)) {
        // the focused field left the screen (a form that closed): stay in the dialog
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const i = stack.indexOf(me);
      const above = stack[i + 1];
      stack.splice(i, 1);
      if (stack.length === 0) document.body.style.overflow = "";
      // Never take the focus from a dialog opened meanwhile; it inherits the way back.
      if (!above) me.opener?.focus();
      else if (el?.contains(above.opener)) above.opener = me.opener;
    };
  }, []);

  const panelFrom = reduce
    ? { opacity: 0 }
    : { opacity: 0, scale: motionTokens.scale.press, y: motionTokens.distance.sm };

  // In <body>: inside a screen, its entry animation (a transform) would become
  // the frame of `position: fixed` and leave the overlay off-centre.
  return createPortal(
    <motion.div
      className="overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      // A closing dialog must not swallow the next click.
      exit={{ opacity: 0, pointerEvents: "none" }}
      transition={{ duration: motionTokens.duration.fast, ease: motionTokens.easing.smooth }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={ref}
        initial={panelFrom}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={panelFrom}
        transition={reduce ? { duration: motionTokens.duration.fast } : springs.snappy}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Fechar"><IconClose /></button>
        </div>
        {children}
      </motion.div>
    </motion.div>,
    document.body,
  );
}
