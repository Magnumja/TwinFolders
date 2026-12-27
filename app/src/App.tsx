"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "./lib/invoke";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence } from "motion/react";
import { withPlainNames } from "./lib/space";
import type { FolderConflicts, FolderView, Profile, Role, Snapshot, View, Workspace } from "./types";
import { totalConflicts } from "./lib/conflicts";
import { AddFolder } from "./components/AddFolder";
import { arrivals, arrivalText, namesList } from "./lib/team";
import { IgnoreEditor } from "./components/IgnoreEditor";
import { FolderProblem } from "./components/FolderProblem";
import { RecoverFiles } from "./components/RecoverFiles";
import { Modal } from "./components/Modal";
import { VersioningEditor } from "./components/VersioningEditor";
import { Preferences, Sidebar, VIEW_KEYS } from "./components/Shell";
import { ComputersView, FoldersView, OverviewView, PendingView, type Actions } from "./components/Views";
import { HelpView } from "./components/Guide";
import { ActivityView } from "./components/Activity";
import { SetupView } from "./components/Setup";
import { RoleContext, ShareEditor } from "./components/Team";
import { JoinInvite, WorkspaceContext } from "./components/Invite";
import { LockContext, useOwnerLock } from "./components/Lock";
import { ToastProvider, useToast } from "./components/Toasts";

const POLL_MS = 3000;
/** Conflict scans walk the folders on disk: the backend watcher emits
 * `conflicts-changed`; this is only a slow fallback. */
const CONFLICT_POLL_MS = 120000;

function Skeleton() {
  return (
    <div className="view" aria-busy="true" aria-label="Conectando ao Syncthing local">
      <div className="sk sk-title" />
      <div className="sk sk-map" />
      <div className="panel sk-card">
        {[0, 1, 2].map((i) => <div key={i} className="sk sk-line" />)}
      </div>
    </div>
  );
}

function Stopped({ message, onRetry }: { message: string; onRetry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="view">
      <header className="hero">
        <div className="grow">
          <h1>A sincronização está parada.</h1>
          <p className="hero-sub">Seus arquivos continuam neste computador e podem ser usados. O serviço reinicia sozinho e esta tela se atualiza quando ele voltar.</p>
        </div>
        <button className="btn btn-primary" onClick={retry} disabled={busy}>{busy ? "Verificando…" : "Verificar agora"}</button>
      </header>
      <section className="panel stopped">
        <h2>O que o app recebeu ao tentar falar com o Syncthing</h2>
        <p className="muted">{message}</p>
        <p className="muted">Se continuar assim por alguns minutos, reinicie o computador.</p>
      </section>
    </div>
  );
}

function AppShell() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [view, setView] = useState<View>("overview");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<FolderView | null>(null);
  const [versioning, setVersioning] = useState<FolderView | null>(null);
  // by id, so the open dialog follows the folder live and can say "resolvido"
  const [problemId, setProblemId] = useState<string | null>(null);
  const [recovering, setRecovering] = useState<{ folderId: string; query?: string } | null>(null);
  const [prefs, setPrefs] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [sharing, setSharing] = useState<FolderView | null>(null);
  const [ws, setWs] = useState<Workspace>({ role: "personal" });
  const role = ws.role;
  const { lock, dialog: unlockDialog } = useOwnerLock(ws);
  const { guard } = lock;
  const [conflicts, setConflicts] = useState<FolderConflicts[]>([]);
  const toast = useToast();

  // Polls, events and post-action refreshes overlap; only the newest
  // request may update state (an older, slower one must not undo it).
  const snapSeq = useRef(0);
  const conflictSeq = useRef(0);

  // A slow answer must not pile up polls behind it: one runs, one waits.
  const polling = useRef(false);
  const pollAgain = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  const refresh = useCallback(async () => {
    if (polling.current) {
      pollAgain.current = true;
      return;
    }
    polling.current = true;
    const id = ++snapSeq.current;
    let next: Snapshot;
    try {
      next = await invoke<Snapshot>("get_overview");
      if (next.status === "ok") next = { status: "ok", overview: withPlainNames(next.overview) };
    } catch (e) {
      next = { status: "notRunning", message: String(e) };
    }
    if (id === snapSeq.current) setSnap(next);
    polling.current = false;
    if (pollAgain.current) {
      pollAgain.current = false;
      await refreshRef.current();
    }
  }, []);
  refreshRef.current = refresh;

  const refreshConflicts = useCallback(async () => {
    const id = ++conflictSeq.current;
    try {
      const next = await invoke<FolderConflicts[]>("list_conflicts");
      if (id === conflictSeq.current) setConflicts(next);
    } catch {
      // Not connected yet; the overview already explains why.
    }
  }, []);

  useEffect(() => {
    invoke<Profile>("get_profile").then(setProfile).catch(() => setProfile(null));
  }, []);

  const reloadWs = useCallback(() => {
    invoke<Workspace>("get_workspace").then(setWs).catch(() => undefined);
  }, []);
  useEffect(() => {
    reloadWs();
  }, [reloadWs]);
  // A team computer's join state changes when the central approves it.
  useEffect(() => {
    if (ws.joining) reloadWs();
  }, [snap, ws.joining, reloadWs]);

  const changeRole = useCallback(
    async (r: Role) => {
      try {
        await invoke("set_role", { role: r });
        reloadWs();
      } catch (e) {
        toast("error", `Não foi possível salvar: ${e}`);
      }
    },
    [toast, reloadWs],
  );

  useEffect(() => {
    refreshConflicts();
    const id = setInterval(refreshConflicts, CONFLICT_POLL_MS);
    const unlisten = listen("conflicts-changed", refreshConflicts).catch(() => null);
    return () => {
      clearInterval(id);
      unlisten.then((f) => f?.());
    };
  }, [refreshConflicts]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    // If the event bridge is unavailable, polling alone keeps the panel fresh.
    const unlisten = listen("sync-changed", refresh).catch(() => null);
    return () => {
      clearInterval(id);
      unlisten.then((f) => f?.());
    };
  }, [refresh]);

  const overview = snap?.status === "ok" ? snap.overview : null;

  // "Já chegou?" answered without asking: when a computer finishes
  // receiving a folder, say so once.
  const lastFolders = useRef<FolderView[] | null>(null);
  useEffect(() => {
    if (!overview) return;
    const prev = lastFolders.current;
    lastFolders.current = overview.folders;
    if (prev) for (const a of arrivals(prev, overview.folders)) toast("ok", arrivalText(a));
  }, [overview, toast]);
  const problemFolder = problemId ? overview?.folders.find((f) => f.id === problemId) : undefined;
  const recoverFolder = recovering ? overview?.folders.find((f) => f.id === recovering.folderId) : undefined;
  const state = snap ? snap.status : "loading";
  const nConflicts = totalConflicts(conflicts);

  const actions: Actions = useMemo(
    () => ({
      refresh,
      refreshConflicts,
      // Protected ones ask for the password before the form opens, not at the end.
      add: () => guard(() => setAdding(true)),
      ignores: (f) => guard(() => setEditing(f)),
      recover: (folderId, query) => setRecovering({ folderId, query }),
      problem: (f) => setProblemId(f.id),
      share: (f) => guard(() => setSharing(f)),
      versions: (f) => guard(() => setVersioning(f)),
      go: setView,
    }),
    [refresh, refreshConflicts, guard],
  );

  const refreshAll = useCallback(async () => {
    await Promise.all([refresh(), refreshConflicts()]);
  }, [refresh, refreshConflicts]);

  // Keyboard: 1–6 switch screens, N adds a folder, R refreshes. Ignored
  // while typing or when a dialog is open.
  const modalOpen = adding || !!editing || !!versioning || prefs || !!sharing || !!problemFolder || !!recoverFolder || pasting;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modalOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      // Dialogs owned by a screen (connect, computer detail) block shortcuts too.
      if (document.querySelector('[aria-modal="true"]')) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      const i = Number(e.key) - 1;
      if (i >= 0 && i < VIEW_KEYS.length) setView(VIEW_KEYS[i]);
      else if (e.key.toLowerCase() === "n" && overview && (overview.devices.length > 0 || role === "hub")) actions.add();
      else if (e.key.toLowerCase() === "r") refreshAll();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen, overview, refreshAll, actions, role]);

  // One key per screen: switching views moves the content in, data updates don't.
  const screen = overview || view === "help" ? view : state;

  return (
    <WorkspaceContext.Provider value={{ ws, reload: reloadWs }}>
    <RoleContext.Provider value={role}>
    <LockContext.Provider value={lock}>
    <div className="shell">
      <Sidebar overview={overview} profile={profile} view={view} conflicts={nConflicts} onSelect={setView} onPreferences={() => setPrefs(true)} onRefresh={refreshAll} status={state} />
      <div className="main-col">
        <main>
          {/* CSS, and never from opacity 0: the screen must be readable even if
              the animation is late (slow PC, window opened in background). */}
          <div key={screen} className="screen">
            {state === "loading" && view !== "help" && <Skeleton />}
            {snap?.status === "notInstalled" && view !== "help" && <SetupView onReady={refreshAll} />}
            {snap?.status === "notRunning" && view !== "help" && <Stopped message={snap.message} onRetry={refreshAll} />}
            {overview && view === "overview" && <OverviewView overview={overview} profile={profile} conflicts={conflicts} actions={actions} />}
            {overview && view === "folders" && <FoldersView overview={overview} conflicts={conflicts} actions={actions} />}
            {overview && view === "computers" && <ComputersView overview={overview} profile={profile} actions={actions} />}
            {overview && view === "activity" && <ActivityView overview={overview} onRecover={actions.recover} />}
            {overview && view === "pending" && <PendingView overview={overview} conflicts={conflicts} actions={actions} />}
            {view === "help" && <HelpView go={setView} />}
          </div>
        </main>
      </div>
      <AnimatePresence>
        {adding && overview && (
          <AddFolder
            key="add"
            devices={overview.devices}
            onClose={() => setAdding(false)}
            onDone={(label, to) => {
              setAdding(false);
              if (to.length === 0) toast("ok", `Pasta “${label}” adicionada. Escolha quem recebe ao gerar o convite.`);
              else toast("ok", `Pasta “${label}” oferecida a ${namesList(to)}. Abra Pendências ${to.length === 1 ? "lá" : "em cada um"} para aceitá-la.`);
              refresh();
            }}
          />
        )}
        {editing && <IgnoreEditor key="ign" folder={editing} onClose={() => setEditing(null)} />}
        {versioning && <VersioningEditor key="ver" folder={versioning} onClose={() => setVersioning(null)} />}
        {recovering && recoverFolder && <RecoverFiles key="recover" folder={recoverFolder} initialQuery={recovering.query} onClose={() => setRecovering(null)} />}
        {problemFolder && (
          <FolderProblem
            key="problem"
            folder={problemFolder}
            onReveal={() => invoke("reveal_folder", { folderId: problemFolder.id }).catch((e) => toast("error", String(e)))}
            onChanged={refresh}
            onClose={() => setProblemId(null)}
          />
        )}
        {sharing && overview && <ShareEditor key="share" folder={sharing} devices={overview.devices} onClose={() => setSharing(null)} onSaved={refresh} />}
        {prefs && <Preferences key="prefs" role={role} onRole={changeRole} onPasteInvite={() => { setPrefs(false); setPasting(true); }} onClose={() => setPrefs(false)} />}
        {pasting && (
          <Modal key="paste" title="Colar convite novo" onClose={() => setPasting(false)}>
            <JoinInvite onJoined={() => { setPasting(false); refresh(); }} />
          </Modal>
        )}
      </AnimatePresence>
      {unlockDialog}
    </div>
    </LockContext.Provider>
    </RoleContext.Provider>
    </WorkspaceContext.Provider>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppShell />
    </ToastProvider>
  );
}
