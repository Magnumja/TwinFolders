"use client";
import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import type { Overview, Profile, Snapshot, View } from "../types";
import { ROLE_LABEL } from "../lib/team";
import { springs } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { linkState } from "./LinkCard";
import { Modal } from "./Modal";
import { IconFolder, IconGear, IconGrid, IconHelp, IconInbox, IconMonitor, IconPulse, IconRefresh, IconShield } from "./ui";
import type { Role } from "../types";
import { RolePicker, useRole } from "./Team";
import { useWorkspace } from "./Invite";
import { SecurityChecklist } from "./Activity";

export const VIEW_KEYS: View[] = ["overview", "folders", "computers", "activity", "pending", "help"];

export const VIEW_TITLE: Record<View, string> = {
  overview: "Visão geral",
  folders: "Pastas",
  computers: "Computadores",
  activity: "Atividade",
  pending: "Pendências",
  help: "Ajuda",
};

function NavItem({
  view,
  current,
  icon,
  count,
  alert,
  onSelect,
}: {
  view: View;
  current: View;
  icon: ReactNode;
  count?: number;
  alert?: boolean;
  onSelect: (v: View) => void;
}) {
  const active = view === current;
  return (
    <li>
      <button
        className={active ? "nav-item active" : "nav-item"}
        aria-current={active ? "page" : undefined}
        aria-keyshortcuts={String(VIEW_KEYS.indexOf(view) + 1)}
        title={`${VIEW_TITLE[view]} (${VIEW_KEYS.indexOf(view) + 1})`}
        onClick={() => onSelect(view)}
      >
        {active && <motion.span layoutId="nav-active" className="nav-active" transition={springs.snappy} />}
        <span className="nav-icon">{icon}</span>
        <span className="nav-label">{VIEW_TITLE[view]}</span>
        {count !== undefined && count > 0 && (
          <>
            {/* the item keeps its own name; the number is extra, and says if it asks for a decision */}
            <span className={alert ? "nav-count alert" : "nav-count"} aria-hidden="true">{count}</span>
            <span className="sr-only">{alert ? `, ${count} para decidir` : `, ${count}`}</span>
          </>
        )}
      </button>
    </li>
  );
}

export function Sidebar({
  overview,
  profile,
  view,
  conflicts,
  onSelect,
  onPreferences,
  onRefresh,
  status = "loading",
}: {
  overview: Overview | null;
  profile: Profile | null;
  view: View;
  conflicts: number;
  onSelect: (v: View) => void;
  onPreferences: () => void;
  onRefresh?: () => Promise<void>;
  /** Without an overview nothing is known about the pairing, so the brand line says why. */
  status?: "loading" | Snapshot["status"];
}) {
  const role = useRole();
  const { ws } = useWorkspace();
  const link = overview ? linkState(overview.devices) : "none";
  const linkText = overview
    ? { flow: "Trocando arquivos", on: "Conectados", off: "Sem conexão agora", none: "Ainda não pareado" }[link]
    : { loading: "Verificando", ok: "Verificando", notInstalled: "Falta preparar", notRunning: "Fora do ar" }[status];
  // The attention count holds only decisions this computer may take: a team computer cannot approve computers.
  const pending = overview ? (role === "member" ? 0 : overview.pendingDevices.length) + overview.pendingFolders.length + conflicts : 0;
  return (
    <aside className="sidebar">
      <div className="side-brand">
        <img src="/logo-mark.svg" alt="" width={36} height={24} />
        <span className="grow">
          <strong>TwinFolders</strong>
          <span className={`brand-status brand-status-${link}`}>{linkText}</span>
        </span>
        {onRefresh && <RefreshButton onRefresh={onRefresh} />}
      </div>

      <nav aria-label="Seções">
        <ul className="nav">
          <NavItem view="overview" current={view} icon={<IconGrid />} onSelect={onSelect} />
          <NavItem view="folders" current={view} icon={<IconFolder />} count={overview?.folders.length} onSelect={onSelect} />
          <NavItem view="computers" current={view} icon={<IconMonitor />} count={overview?.devices.length} onSelect={onSelect} />
          <NavItem view="activity" current={view} icon={<IconPulse />} onSelect={onSelect} />
          <NavItem view="pending" current={view} icon={<IconInbox />} count={pending} alert onSelect={onSelect} />
        </ul>
      </nav>

      <div className="side-foot">
        {role === "member" ? (
          <div className="privacy privacy-member" role="note" tabIndex={0}>
            <IconShield size={18} />
            <strong>Computador do escritório</strong>
            <span>A central{ws.hubName ? ` (${ws.hubName})` : ""} vê a atividade das pastas sincronizadas — quem muda o quê, e quando. O resto deste computador nunca é visto.</span>
          </div>
        ) : (
          <div className="privacy">
            <IconShield size={18} />
            <strong>Só entre seus computadores.</strong>
            <span>Seus arquivos viajam direto. Sem nuvem de terceiros.</span>
          </div>
        )}
        <ul className="nav">
          <NavItem view="help" current={view} icon={<IconHelp />} onSelect={onSelect} />
          <li>
            <button className="nav-item" onClick={onPreferences} title="Preferências">
              <span className="nav-icon"><IconGear /></span>
              <span className="nav-label">Preferências</span>
            </button>
          </li>
        </ul>
        <div className="me">
          <strong className="ellipsis" title={overview?.myName}>{overview?.myName || "Este computador"}</strong>
          <span>
            {ROLE_LABEL[role].title}
            {profile && <small>v{profile.version}</small>}
          </span>
        </div>
      </div>
    </aside>
  );
}

/** The panel refreshes itself; this is for whoever wants to be sure. */
function RefreshButton({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [spinning, setSpinning] = useState(false);
  const m = useSafeMotion();
  const refresh = async () => {
    setSpinning(true);
    try {
      await onRefresh();
    } finally {
      setTimeout(() => setSpinning(false), 400);
    }
  };
  return (
    <button className="icon-btn" onClick={refresh} aria-label="Verificar agora" aria-keyshortcuts="R" title="Verificar agora (R). O painel já se atualiza sozinho.">
      <motion.span
        style={{ display: "grid" }}
        animate={spinning && !m.reduce ? { rotate: 360 } : { rotate: 0 }}
        transition={spinning ? { duration: 0.6, ease: "linear" } : { duration: 0 }}
      >
        <IconRefresh size={16} />
      </motion.span>
    </button>
  );
}

export function Preferences({ role, onRole, onClose }: { role: Role; onRole: (r: Role) => void; onClose: () => void }) {
  const { ws } = useWorkspace();
  const [autostart, setAutostart] = useState<boolean | null>(null);
  useEffect(() => {
    isEnabled().then(setAutostart).catch(() => setAutostart(null));
  }, []);
  const toggle = async () => {
    try {
      if (autostart) await disable();
      else await enable();
    } catch {
      // Re-read below so the checkbox stays truthful even if the OS refused.
    }
    setAutostart(await isEnabled().catch(() => autostart));
  };
  return (
    <Modal title="Preferências" onClose={onClose}>
      <div className="form">
        <label className="pref-row">
          <span className="grow">
            <strong>Abrir ao entrar no computador</strong>
            <span className="muted small block">O ícone fica na barra de menus. A sincronização roda em segundo plano mesmo com o app fechado.</span>
          </span>
          <input type="checkbox" className="switch" checked={!!autostart} disabled={autostart === null} onChange={toggle} />
        </label>
        <RolePicker role={role} onChange={onRole} hubName={ws.hubName} />
        <SecurityChecklist />
        <div className="actions">
          <button className="btn" onClick={onClose}>Fechar</button>
        </div>
      </div>
    </Modal>
  );
}
