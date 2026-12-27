"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence } from "motion/react";
import { invoke, onBlocked } from "../lib/invoke";
import type { LockView, Workspace } from "../types";
import { Modal } from "./Modal";

interface Lock {
  /** null until the backend answers; it refuses protected commands anyway. */
  view: LockView | null;
  locked: boolean;
  reload: () => Promise<void>;
  /** Runs a protected action, asking for the owner's password first when locked. */
  guard: (run: () => void) => void;
  /** Opens the password dialog; true once unlocked. */
  ask: () => Promise<boolean>;
  relock: () => Promise<void>;
}

export const LockContext = createContext<Lock>({
  view: null,
  locked: false,
  reload: async () => {},
  guard: (run) => run(),
  ask: async () => false,
  relock: async () => {},
});
export const useLock = () => useContext(LockContext);

/** The unlock ends by the clock, even if a sleeping computer missed the timer. */
const isLocked = (v: LockView | null) => !!v && (v.locked || (v.unlockedUntil !== null && v.unlockedUntil * 1000 <= Date.now()));

/** The lock's state and its password dialog, owned by the shell. */
export function useOwnerLock(ws: Workspace): { lock: Lock; dialog: ReactNode } {
  const [view, setView] = useState<LockView | null>(null);
  const [asking, setAsking] = useState<"action" | "quit" | null>(null);
  const waiting = useRef<((ok: boolean) => void)[]>([]);
  const viewRef = useRef(view);
  viewRef.current = view;

  // Only the newest answer counts: a slow read must not undo an unlock.
  const seq = useRef(0);
  const apply = useCallback((v: LockView) => {
    seq.current++;
    viewRef.current = v;
    setView(v);
  }, []);
  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const v = await invoke<LockView>("get_lock");
      if (v && id === seq.current) apply(v);
    } catch {
      // Keeps the last known state; the backend is the one that enforces it.
    }
  }, [apply]);

  // Joining, leaving or being approved changes who protects this computer.
  useEffect(() => {
    reload();
  }, [reload, ws.role, ws.hubId, ws.joining?.code]);
  // Coming back to the window: after sleep, or after the Windows prompt.
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  useEffect(() => {
    if (!view?.unlockedUntil) return;
    const t = setTimeout(reload, Math.max(1000, view.unlockedUntil * 1000 - Date.now() + 300));
    return () => clearTimeout(t);
  }, [view, reload]);

  const ask = useCallback(() => {
    setAsking((a) => a ?? "action");
    return new Promise<boolean>((done) => waiting.current.push(done));
  }, []);
  const settle = useCallback((ok: boolean) => {
    setAsking(null);
    waiting.current.splice(0).forEach((done) => done(ok));
  }, []);
  const guard = useCallback(
    (run: () => void) => {
      if (!isLocked(viewRef.current)) run();
      else ask().then((ok) => ok && run());
    },
    [ask],
  );
  const relock = useCallback(async () => apply(await invoke<LockView>("relock")), [apply]);

  useEffect(
    () =>
      onBlocked(() => {
        reload();
        return ask();
      }),
    [ask, reload],
  );
  // "Sair" in the tray of a locked computer.
  useEffect(() => {
    const un = listen("lock-needed", () => setAsking("quit")).catch(() => null);
    return () => {
      un.then((f) => f?.());
    };
  }, []);

  const locked = isLocked(view);
  const lock = useMemo(() => ({ view, locked, reload, guard, ask, relock }), [view, locked, reload, guard, ask, relock]);
  const dialog = (
    <AnimatePresence>
      {asking && (
        <UnlockDialog
          key="unlock"
          hubName={ws.hubName}
          quitting={asking === "quit"}
          onUnlocked={(v) => {
            apply(v);
            settle(true);
          }}
          onClose={() => settle(false)}
        />
      )}
    </AnimatePresence>
  );
  return { lock, dialog };
}

function UnlockDialog({ hubName, quitting, onUnlocked, onClose }: { hubName?: string; quitting: boolean; onUnlocked: (v: LockView) => void; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      onUnlocked(await invoke<LockView>("unlock", { password }));
    } catch (err) {
      setError(String(err));
      setPassword("");
      setBusy(false);
      input.current?.focus();
    }
  };
  return (
    <Modal title="Protegido pela central" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <p className="modal-intro">
          Quem cuida da central{hubName ? ` (${hubName})` : ""} tem a senha. Ela libera as mudanças neste computador por 10 minutos.
          {quitting && " Depois de desbloquear, escolha Sair do TwinFolders de novo."}
        </p>
        <label className="field">
          <span className="field-label">Senha</span>
          <input
            ref={input}
            type="password"
            autoComplete="off"
            data-autofocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? "unlock-error" : undefined}
          />
        </label>
        {error && <p id="unlock-error" className="error" role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={!password || busy}>{busy ? "Conferindo…" : "Desbloquear"}</button>
        </div>
      </form>
    </Modal>
  );
}
