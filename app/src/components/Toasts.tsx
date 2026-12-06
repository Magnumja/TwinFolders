"use client";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { motionTokens, springs } from "../lib/motion-tokens";

type Kind = "ok" | "error" | "info";
/** One follow-up the toast offers, e.g. "Mostrar no Finder". */
export interface ToastAction {
  label: string;
  run: () => void;
}
interface Toast {
  id: number;
  kind: Kind;
  text: string;
  action?: ToastAction;
}

type Push = (kind: Kind, text: string, action?: ToastAction) => void;
const ToastCtx = createContext<Push>(() => {});

/** Feedback for actions (shared, removed, approved, errors). */
export function useToast() {
  return useContext(ToastCtx);
}

const ICON: Record<Kind, string> = { ok: "✓", error: "!", info: "i" };

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const reduce = useReducedMotion() ?? false;

  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);
  // A toast with a button stays longer, and never leaves while the pointer
  // or the keyboard focus is on it (hold / release below).
  const life = (t: Pick<Toast, "kind" | "action">) => (t.action ? 12000 : t.kind === "error" ? 8000 : 4000);
  const arm = useCallback(
    (t: Toast) => {
      clearTimeout(timers.current.get(t.id));
      timers.current.set(t.id, setTimeout(() => dismiss(t.id), life(t)));
    },
    [dismiss],
  );
  const hold = (id: number) => clearTimeout(timers.current.get(id));
  const push = useCallback<Push>(
    (kind, text, action) => {
      const t: Toast = { id: next.current++, kind, text, action };
      setToasts((all) => [...all.slice(-3), t]);
      arm(t);
    },
    [arm],
  );

  const x = reduce ? 0 : motionTokens.distance.xl;
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        <AnimatePresence mode="popLayout">
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              layout={!reduce}
              className={`toast toast-${t.kind}`}
              initial={{ opacity: 0, x, scale: reduce ? 1 : motionTokens.scale.subtle }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x, scale: reduce ? 1 : motionTokens.scale.subtle }}
              transition={springs.snappy}
              onPointerEnter={() => hold(t.id)}
              onPointerLeave={() => arm(t)}
              onFocus={() => hold(t.id)}
              onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && arm(t)}
            >
              <span className="toast-icon" aria-hidden="true">{ICON[t.kind]}</span>
              <span className="grow">{t.text}</span>
              {t.action && (
                <button
                  className="btn toast-action"
                  onClick={() => {
                    t.action?.run();
                    dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              )}
              <button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dispensar">✕</button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider>
  );
}
