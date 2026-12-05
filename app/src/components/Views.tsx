"use client";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { DeviceView, FolderConflicts, FolderView, Overview, Profile, View } from "../types";
import { formatBytes, formatRate, relativeTime, shortId } from "../lib/format";
import { describeHealth } from "../lib/health";
import { totalConflicts } from "../lib/conflicts";
import {
  activeTransfer,
  beamSeconds,
  connectionKind,
  filterFolders,
  folderSummary,
  formatEta,
  hero,
  linkSummary,
  osLabel,
  totals,
  type FolderTab,
  type NextStep,
} from "../lib/space";
import { motionTokens } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { Conflicts } from "./Conflicts";
import { Pending } from "./Pending";
import { useToast } from "./Toasts";
import { ConnectGuide } from "./Guide";
import { pairingStage } from "../lib/pairing";
import { RemotePanel } from "./Remote";
import { DeviceGrid, IdChip, TeamStrip, useRole } from "./Team";
import { OfficeSecurity } from "./OfficeSecurity";
import { ActionMenu, type MenuItem } from "./Menu";
import { ConnectDialog } from "./Connect";
import { JoinInvite, JoinWaiting, OpenInvites, useWorkspace } from "./Invite";
import { folderReach, reachText, sharedWith, teamLine } from "../lib/team";
import { parseInviteTag } from "../lib/invite";
import {
  Dot,
  Empty,
  IconAlert,
  IconFolder,
  IconInbox,
  IconLaptop,
  IconLock,
  IconMonitor,
  IconPlus,
  IconSearch,
  PressButton,
  Progress,
  Tabs,
} from "./ui";

export type LinkState = "flow" | "on" | "off" | "none";

const FILE_MANAGER = typeof navigator !== "undefined" && navigator.userAgent.includes("Windows") ? "Explorer" : "Finder";
/** This computer, for evidence that only holds here. */
const HERE = typeof navigator === "undefined" ? "neste computador" : navigator.userAgent.includes("Windows") ? "neste PC" : navigator.userAgent.includes("Mac") ? "neste Mac" : "neste computador";

/**
 * After a click on a summary: wait until the target exists (screens swap with
 * an animation), then bring it into view and move focus there, so nobody has
 * to look again for what the app just pointed at.
 */
function landOn(id: string, avoid: Element | null = null) {
  const t0 = performance.now();
  const step = () => {
    // During the animated swap the leaving screen may still hold the same id: skip it.
    const el = Array.from(document.querySelectorAll<HTMLElement>(`[id="${id.replace(/"/g, '\\"')}"]`)).find((e) => e !== avoid);
    if (el) {
      el.scrollIntoView?.({ block: "center" });
      el.focus({ preventScroll: true });
    } else if (performance.now() - t0 < 2000) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** A team computer's way in: the central's invite, pasted here. */
function JoinPanel({ onJoined }: { onJoined: () => void }) {
  return (
    <section className="panel" aria-labelledby="join-title">
      <div className="panel-head">
        <div>
          <h2 id="join-title">Cole o convite da central</h2>
          <p className="sub">É o texto que começa com twinfolders-convite:, enviado por quem cuida da central. Este computador entra no time e só se conecta a ela.</p>
        </div>
      </div>
      <div className="invite-body">
        <JoinInvite onJoined={onJoined} />
      </div>
    </section>
  );
}

/** Aggregate state of the connection between this computer and its peers. */
export function linkState(devices: DeviceView[]): LinkState {
  if (devices.length === 0) return "none";
  const live = devices.filter((d) => d.connected && !d.paused);
  if (live.length === 0) return "off";
  return live.some((d) => d.inRate >= 1 || d.outRate >= 1) ? "flow" : "on";
}

export interface Actions {
  refresh: () => Promise<void>;
  refreshConflicts: () => Promise<void>;
  add: () => void;
  ignores: (f: FolderView) => void;
  versions: (f: FolderView) => void;
  share: (f: FolderView) => void;
  go: (v: View) => void;
}

/* ---------- shared pieces ---------- */

function Hero({ title, sub, action }: { title: string; sub: string; action?: ReactNode }) {
  const m = useSafeMotion(motionTokens.distance.xs);
  return (
    <header className="hero">
      <div className="grow">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1 key={title} initial={m.initial} animate={m.animate} exit={m.exit} transition={{ duration: motionTokens.duration.fast }}>
            {title}
          </motion.h1>
        </AnimatePresence>
        <p className="hero-sub">{sub}</p>
      </div>
      {action}
    </header>
  );
}

function AddButton({ onClick }: { onClick: () => void }) {
  return (
    <PressButton className="btn btn-primary" onClick={onClick} title="Adicionar pasta (N)">
      <IconPlus /> Adicionar pasta
    </PressButton>
  );
}

/* ---------- the connection beam (signature element) ---------- */

/** One direction of the link. Packets travel at a speed tied to the real rate. */
function Lane({ dir, rate, live, label }: { dir: "up" | "down"; rate: number; live: boolean; label: string }) {
  const track = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [len, setLen] = useState(0);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLen(el.clientWidth));
    ro.observe(el);
    setLen(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const moving = live && rate >= 1 && !reduce && len > 0;
  const secs = beamSeconds(rate);
  return (
    <div className={`lane lane-${dir}${live ? "" : " lane-idle"}`}>
      <span className="lane-label">{label}</span>
      <div className="track" ref={track} style={{ ["--len" as string]: `${len}px`, ["--dur" as string]: `${secs}s` }}>
        {moving &&
          [0, 1, 2].map((i) => <span key={i} className="packet" style={{ animationDelay: `${(-secs * i) / 3}s` }} />)}
      </div>
    </div>
  );
}

function Beam({ overview }: { overview: Overview }) {
  const t = totals(overview);
  const state = linkState(overview.devices);
  const live = state === "flow" || state === "on";
  return (
    <div className={`beam beam-${state}`} role="group" aria-label="Tráfego entre os computadores">
      <Lane dir="up" rate={t.up} live={live} label={t.up >= 1 ? `Enviando ${formatRate(t.up)}` : live ? "Nada saindo" : ""} />
      <Lane dir="down" rate={t.down} live={live} label={t.down >= 1 ? `Recebendo ${formatRate(t.down)}` : live ? "Nada chegando" : ""} />
    </div>
  );
}

function Machine({ name, lines, online, kind, side }: { name: string; lines: string[]; online: { tone: "ok" | "wait" | "muted"; text: string }; kind: "laptop" | "monitor"; side: "here" | "there" | "ghost" }) {
  return (
    <div className={`machine machine-${side}`}>
      <span className="machine-icon">{kind === "laptop" ? <IconLaptop size={24} /> : <IconMonitor size={24} />}</span>
      <span className="machine-text">
        <strong className="ellipsis">{name}</strong>
        {lines.map((l) => (
          <span key={l} className="ellipsis">{l}</span>
        ))}
        <span className={`machine-state state-${online.tone}`}>
          <Dot tone={online.tone} /> {online.text}
        </span>
      </span>
    </div>
  );
}

function peerOnline(d: DeviceView): { tone: "ok" | "wait" | "muted"; text: string } {
  if (d.paused) return { tone: "muted", text: "Pausado" };
  if (d.connected) return { tone: "ok", text: `Online por ${connectionKind(d.address) || "conexão direta"}` };
  if (!d.lastSeen) return { tone: "muted", text: "Aguardando aprovação" };
  return { tone: "wait", text: `Visto ${relativeTime(d.lastSeen)}` };
}

export function LinkCard({ overview, profile, conflicts = 0 }: { overview: Overview; profile: Profile | null; conflicts?: number }) {
  const role = useRole();
  const state = linkState(overview.devices);
  // Connection and folder state, told apart: "connected" never implies "up to date".
  const summary = linkSummary(overview, role, conflicts);
  const os = osLabel(profile?.os ?? "");
  return (
    <section className={`panel link-card link-${state}`}>
      <div className="link-grid">
        <Machine
          name={overview.myName || "Este computador"}
          lines={[os ? `Este computador, ${os}` : "Este computador"]}
          online={{ tone: "ok", text: "Online" }}
          kind={profile?.os === "macos" ? "laptop" : "monitor"}
          side="here"
        />
        <Beam overview={overview} />
        {overview.devices.length === 0 ? (
          <Machine name="Outro computador" lines={["Adicione este lá com o seu ID"]} online={{ tone: "muted", text: "Aguardando" }} kind="monitor" side="ghost" />
        ) : (
          <div className="machines">
            {overview.devices.map((d) => (
              <Machine key={d.id} name={d.name || shortId(d.id)} lines={[]} online={peerOnline(d)} kind="monitor" side="there" />
            ))}
          </div>
        )}
      </div>
      <div className="panel-foot">
        <span className="foot-note">
          <IconLock /> {summary} A conexão é criptografada e não passa por nenhuma nuvem.
        </span>
      </div>
    </section>
  );
}

/* ---------- folders ---------- */

function useFolderActions(f: FolderView, actions: Actions) {
  const toast = useToast();
  const reveal = async () => {
    try {
      await invoke("reveal_folder", { folderId: f.id });
    } catch (e) {
      toast("error", String(e));
    }
  };
  const togglePause = async () => {
    const paused = f.health.kind !== "paused";
    try {
      await invoke("set_folder_paused", { folderId: f.id, paused });
      toast("ok", paused ? `"${f.label}" pausada. Nada muda até você retomar.` : `"${f.label}" voltou a sincronizar.`);
    } catch (e) {
      toast("error", `Não foi possível ${paused ? "pausar" : "retomar"}: ${e}`);
    } finally {
      await actions.refresh();
    }
  };
  const remove = async () => {
    const ok = await ask(
      `Parar de sincronizar "${f.label}"?\n\nOs arquivos continuam neste computador e nos outros; só a sincronização é desligada.`,
      { title: "Parar de sincronizar", kind: "warning", okLabel: "Parar de sincronizar", cancelLabel: "Cancelar" },
    );
    if (!ok) return;
    try {
      await invoke("remove_folder", { folderId: f.id });
      toast("ok", `"${f.label}" não é mais sincronizada. Os arquivos foram mantidos.`);
    } catch (e) {
      toast("error", `Não foi possível parar: ${e}`);
    } finally {
      await actions.refresh();
    }
  };
  return { reveal, togglePause, remove };
}

/** Folder actions, grouped: open/share · history/ignores · pause/stop (last, red). */
function RowMenu({ f, actions }: { f: FolderView; actions: Actions }) {
  const role = useRole();
  const act = useFolderActions(f, actions);
  const items: MenuItem[] = [{ label: `Abrir no ${navigator.userAgent.includes("Windows") ? "Explorer" : "Finder"}`, onSelect: act.reveal }];
  if (role !== "member") items.push({ label: "Compartilhar com…", onSelect: () => actions.share(f) });
  items.push(
    "separator",
    { label: "Histórico de versões", onSelect: () => actions.versions(f) },
    { label: "Arquivos ignorados", onSelect: () => actions.ignores(f) },
    "separator",
    { label: f.health.kind === "paused" ? "Retomar sincronização" : "Pausar sincronização", onSelect: act.togglePause },
    { label: "Parar de sincronizar", onSelect: act.remove, danger: true },
  );
  return <ActionMenu label={`Mais ações para a pasta ${f.label}`} items={items} />;
}

function StatusCell({ f, onResume, here = HERE }: { f: FolderView; onResume: () => void; here?: string }) {
  const h = describeHealth(f.health);
  if (f.health.kind === "syncing") {
    return (
      <span className="status status-busy" title={h.label}>
        <span className="status-line">{Math.round(f.health.percent)}% sincronizado</span>
        <Progress percent={f.health.percent} tone="busy" thin />
      </span>
    );
  }
  if (f.health.kind === "paused") {
    return (
      <span className="status status-muted">
        <span className="status-line">Pausada</span>
        <button id={`retomar-${f.id}`} className="inline-link" onClick={onResume} aria-label={`Retomar a pasta ${f.label}`}>Retomar</button>
      </span>
    );
  }
  // Up to date *here*; say who has not confirmed it yet instead of a flat "Em dia".
  if (f.health.kind === "upToDate") {
    const { behind } = folderReach(f);
    if (behind.length > 0) {
      return (
        <span className="status status-ok">
          <span className="status-line">
            <Dot tone="ok" /> Em dia {here}
          </span>
          <span className="status-reach">{reachText(behind)}</span>
        </span>
      );
    }
  }
  const offline = f.peers.filter((p) => !p.connected);
  const waiting = f.peers.length > 1 && offline.length > 0 ? `Esperando ${offline.length === 1 ? offline[0].name || "um computador" : `${offline.length} computadores`}` : `Esperando ${f.peers[0]?.name || "o outro computador"}`;
  const text = f.health.kind === "upToDate" ? "Em dia" : f.health.kind === "waitingForPeer" ? waiting : h.label;
  return (
    <span className={`status status-${h.tone}`}>
      <span className="status-line">
        <Dot tone={h.tone} /> {text}
      </span>
    </span>
  );
}

function FolderRow({ f, actions, compact, devices, here, conflict }: { f: FolderView; actions: Actions; compact?: boolean; devices?: DeviceView[]; here?: string; conflict?: { n: number; first: string } }) {
  const h = describeHealth(f.health);
  const act = useFolderActions(f, actions);
  return (
    <motion.div className="tr" role="row" layout="position" exit={{ opacity: 0, transition: { duration: motionTokens.duration.fast } }}>
      <span role="cell" className="cell-name">
        <span className={`folder-icon tone-${h.tone}`} aria-hidden="true">
          <IconFolder />
        </span>
        <span className="grow">
          <button id={`pasta-${f.id}`} className="name-btn ellipsis" onClick={act.reveal} aria-label={`Abrir a pasta ${f.label} no ${FILE_MANAGER}`} title={`Abrir no ${FILE_MANAGER}: ${f.path}`}>{f.label}</button>
          <span className="sub ellipsis" title={f.path}>{devices && devices.length > 1 ? sharedWith(f, devices) : f.path}</span>
          {h.detail && <span className="error small block">{h.detail}</span>}
          {/* a folder can be synced and still hold a file with two versions */}
          {conflict && <span className="folder-conflict">Duas versões de {conflict.first}{conflict.n > 1 ? ` e mais ${conflict.n - 1}` : ""}</span>}
        </span>
      </span>
      <span role="cell"><StatusCell f={f} onResume={act.togglePause} here={here} /></span>
      <span role="cell" className="col-size">
        {formatBytes(f.globalBytes)}
        {f.needBytes > 0 && <span className="sub block">faltam {formatBytes(f.needBytes)}</span>}
      </span>
      {!compact && <span role="cell" className="col-when sub">{relativeTime(f.lastSync)}</span>}
      <span role="cell" className="cell-menu">
        <RowMenu f={f} actions={actions} />
      </span>
    </motion.div>
  );
}

export function FoldersTable({ folders, actions, limit, compact, title = "Suas pastas", devices, bare, conflicts, here }: { folders: FolderView[]; actions: Actions; limit?: number; compact?: boolean; title?: string; devices?: DeviceView[]; bare?: boolean; conflicts?: FolderConflicts[]; here?: string }) {
  // No other computer yet: adding a folder would have nowhere to go.
  const noPeer = devices !== undefined && devices.length === 0;
  const byFolder = new Map((conflicts ?? []).filter((c) => c.conflicts.length > 0).map((c) => [c.folderId, { n: c.conflicts.length, first: c.conflicts[0].originalPath.split("/").pop() ?? c.conflicts[0].originalPath }]));
  const [tab, setTab] = useState<FolderTab>("all");
  const [query, setQuery] = useState("");
  const syncing = folders.filter((f) => f.health.kind === "syncing" || f.health.kind === "scanning").length;
  const shown = filterFolders(folders, tab, query);
  const visible = limit ? shown.slice(0, limit) : shown;
  const bytes = formatBytes(folders.reduce((n, f) => n + f.globalBytes, 0));
  const tabs: { id: FolderTab; label: string; count?: number }[] = [
    { id: "all", label: "Todas" },
    { id: "syncing", label: "Sincronizando", count: syncing },
    { id: "upToDate", label: "Em dia" },
  ];
  return (
    <section className="panel folders" aria-label={title}>
      {!bare && <div className="panel-head">
        <div>
          <h2>{title}</h2>
          <p className="sub">{folderSummary(folders.length, bytes)}</p>
        </div>
        {limit && folders.length > limit && (
          <button className="link-btn" onClick={() => actions.go("folders")}>Ver todas as {folders.length}</button>
        )}
      </div>}
      {folders.length === 0 ? (
        <Empty
          icon={<IconFolder size={28} />}
          title="Nenhuma pasta ainda"
          text={noPeer ? "Primeiro conecte outro computador. Depois, escolha a pasta que vai ficar igual nos dois." : "Escolha uma pasta para manter igual entre os seus computadores."}
          action={noPeer ? <button className="btn" onClick={() => actions.go("computers")}>Ir para Computadores</button> : <button className="btn btn-primary" onClick={actions.add}><IconPlus /> Adicionar pasta</button>}
        />
      ) : (
        <>
          <div className="table-tools">
            <Tabs label="Filtrar pastas" items={tabs} value={tab} onChange={setTab} layoutId={`tab-${title}`} />
            <label className="search">
              <IconSearch />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar pasta" aria-label="Buscar pasta" />
            </label>
          </div>
          <div className={compact ? "table compact" : "table"} role="table" aria-label={title}>
            <div className="tr th" role="row">
              <span role="columnheader">Pasta</span>
              <span role="columnheader">Situação</span>
              <span role="columnheader" className="col-size">Tamanho</span>
              {!compact && <span role="columnheader" className="col-when">Última mudança</span>}
              <span role="columnheader" aria-label="Ações" />
            </div>
            <AnimatePresence mode="popLayout" initial={false}>
              {visible.map((f) => (
                <FolderRow key={f.id} f={f} actions={actions} compact={compact} devices={devices} here={here} conflict={byFolder.get(f.id)} />
              ))}
            </AnimatePresence>
            {visible.length === 0 && (
              <p className="table-empty sub">
                Nenhuma pasta {query ? `com “${query}”` : "nesse filtro"}.{" "}
                <button className="inline-link" onClick={() => { setQuery(""); setTab("all"); }}>Mostrar todas</button>
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/* ---------- side column ---------- */

function TransferCard({ overview }: { overview: Overview }) {
  const t = activeTransfer(overview);
  const from = overview.devices.find((d) => d.connected && d.inRate >= 1);
  const newest = overview.folders.map((f) => f.lastSync).filter(Boolean).sort().pop() ?? null;
  return (
    <section className="panel transfer">
      {t ? (
        <div className="transfer-body">
          <p className="side-title">Chegando agora</p>
          <strong className="ellipsis">{t.folder.label}</strong>
          <div className="transfer-numbers">
            <span className="big">{Math.round(t.percent)}<small>%</small></span>
            <span className="sub">faltam {formatBytes(t.folder.needBytes)}</span>
          </div>
          <Progress percent={t.percent} tone="busy" />
          <p className="sub">
            {t.rate >= 1 ? `${formatRate(t.rate)} vindo de ${from?.name || "outro computador"}` : "Esperando dados de outro computador"}
            {t.etaSeconds !== null && <>, {formatEta(t.etaSeconds).replace("~", "cerca de ").replace(" restantes", "")}</>}
          </p>
        </div>
      ) : (
        <div className="transfer-idle">
          <p className="side-title">Nada chegando agora</p>
          <p className="sub">{newest ? `A última mudança chegou ${relativeTime(newest)}.` : "Quando um arquivo mudar em outro computador, você vê o progresso aqui."}</p>
        </div>
      )}
    </section>
  );
}

function Callout({ tone, icon, title, text, onClick }: { tone: "wait" | "busy"; icon: ReactNode; title: string; text: string; onClick: () => void }) {
  return (
    <motion.button
      className={`callout callout-${tone}`}
      onClick={onClick}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: motionTokens.duration.fast }}
      layout="position"
    >
      <span className="callout-icon">{icon}</span>
      <span className="grow">
        <strong>{title}</strong>
        <span className="sub block">{text}</span>
      </span>
    </motion.button>
  );
}

function SideCallouts({ overview, go }: { overview: Overview; go: (v: View) => void }) {
  const name = (id: string) => overview.devices.find((d) => d.id === id)?.name || shortId(id);
  const role = useRole();
  const pf = overview.pendingFolders;
  const pd = role === "member" ? [] : overview.pendingDevices; // only the central approves computers
  // Same words and destination as the overview's main action: the click lands on the item.
  const open = (id: string) => {
    go("pending");
    landOn(id);
  };
  return (
    <AnimatePresence initial={false}>
      {pd.length > 0 && (
        <Callout key="d" tone="busy" icon={<IconMonitor />} title={`${parseInviteTag(pd[0].name).name || shortId(pd[0].deviceId)} quer se conectar`} text={role === "hub" ? "Confira a identidade antes de aprovar." : "Aprove só se for um computador seu."} onClick={() => open("pedidos")} />
      )}
      {pf.length > 0 && (
        <Callout key="f" tone="busy" icon={<IconInbox />} title={`“${pf[0].label || pf[0].folderId}” espera por você`} text={`${name(pf[0].offeredBy)} quer compartilhar esta pasta.${pf.length > 1 ? ` E mais ${pf.length - 1}.` : ""}`} onClick={() => open("pedidos")} />
      )}
    </AnimatePresence>
  );
}

/* ---------- views ---------- */

export function OverviewView({ overview, profile, conflicts, actions }: { overview: Overview; profile: Profile | null; conflicts: FolderConflicts[]; actions: Actions }) {
  const role = useRole();
  const n = totalConflicts(conflicts);
  // One rule decides the headline AND the step; below only turns the step into a button.
  const here = profile?.os === "windows" ? "neste PC" : profile?.os === "macos" ? "neste Mac" : HERE;
  const h = hero(overview, n, role, here);
  const team = role === "hub" || overview.devices.length > 1;
  const { ws } = useWorkspace();
  const [inviting, setInviting] = useState(false);
  const errors = overview.folders.filter((f) => f.health.kind === "error").length;
  const firstError = overview.folders.find((f) => f.health.kind === "error");
  const firstPaused = overview.folders.find((f) => f.health.kind === "paused");
  const requests = role === "member" ? 0 : overview.pendingDevices.length;
  const offers = overview.pendingFolders.length;
  const to = (v: View, id: string) => {
    const stale = document.getElementById(id); // the copy on this (leaving) screen, if any
    actions.go(v);
    landOn(id, stale);
  };
  const primary = (label: ReactNode, onClick: () => void) => (
    <PressButton className="btn btn-primary" onClick={onClick}>
      {label}
    </PressButton>
  );
  const STEP: Record<NextStep, () => ReactNode> = {
    "paste-invite": () => primary("Colar convite", () => landOn("convite")),
    invite: () => primary(<><IconPlus /> Convidar computador</>, () => setInviting(true)),
    // One faulty folder: land on its row, where the message says what to fix.
    error: () => primary(<><IconAlert /> Ver {errors === 1 ? "pasta com erro" : "pastas com erro"}</>, () => (errors === 1 ? to("folders", `pasta-${firstError?.id}`) : actions.go("folders"))),
    // Paused: take the person to the folders, on the first one's "Retomar".
    paused: () => primary("Escolher qual retomar", () => to("folders", `retomar-${firstPaused?.id}`)),
    conflict: () => primary(<><IconAlert /> Comparar versões</>, () => to("pending", "conflitos")),
    conflicts: () => primary(<><IconAlert /> Revisar conflitos</>, () => to("pending", "conflitos")),
    request: () => primary(<><IconInbox /> Revisar {requests + offers === 1 ? "pedido" : "pedidos"}</>, () => to("pending", "pedidos")),
    "folder-offer": () => primary(<><IconInbox /> Ver {offers === 1 ? "pasta oferecida" : "pastas oferecidas"}</>, () => to("pending", "pedidos")),
    add: () => <AddButton onClick={actions.add} />,
  };
  const firstJoin = role === "member" && overview.devices.length === 0 && !ws.joining;
  return (
    <div className="view">
      <Hero title={h.title} sub={h.sub} action={h.next ? STEP[h.next]() : undefined} />
      {/* announced only when the situation changes, not on every poll */}
      <p className="sr-only" role="status">{h.title}</p>
      {/* An invited computer joins through the central; the central starts with an invite. */}
      {role === "member" ? (
        firstJoin ? <JoinPanel onJoined={actions.refresh} /> : <JoinWaiting ws={ws} />
      ) : role === "hub" && overview.devices.length === 0 ? null : (
        <ConnectGuide overview={overview} onChanged={actions.refresh} onAddFolder={actions.add} go={actions.go} />
      )}
      {overview.devices.length > 0 && (team ? <TeamStrip devices={overview.devices} onManage={() => actions.go("computers")} /> : <LinkCard overview={overview} profile={profile} conflicts={n} />)}
      {overview.folders.length > 0 && <div className="split">
        <FoldersTable folders={overview.folders} actions={actions} limit={6} compact devices={overview.devices} conflicts={conflicts} here={here} />
        <div className="side">
          <TransferCard overview={overview} />
          <SideCallouts overview={overview} go={actions.go} />
        </div>
      </div>}
      <AnimatePresence>
        {inviting && <ConnectDialog key="connect" overview={overview} onClose={() => setInviting(false)} onChanged={actions.refresh} />}
      </AnimatePresence>
    </div>
  );
}

export function FoldersView({ overview, actions }: { overview: Overview; actions: Actions }) {
  const role = useRole();
  const summary = folderSummary(overview.folders.length, formatBytes(overview.folders.reduce((n, f) => n + f.globalBytes, 0)));
  // Only point at "Compartilhar com…" where the role can actually share.
  const sub =
    role === "member"
      ? `${summary}. Cada uma fica igual nos computadores que a compartilham com você.`
      : overview.devices.length > 1 || role === "hub"
        ? `${summary}. Cada uma fica igual nos computadores com quem é compartilhada (⋯ → Compartilhar com…).`
        : `${summary}. Tudo aqui fica igual nos dois computadores.`;
  return (
    <div className="view">
      <Hero title="Suas pastas" sub={sub} action={overview.devices.length > 0 ? <AddButton onClick={actions.add} /> : undefined} />
      <FoldersTable folders={overview.folders} actions={actions} title="Todas as pastas" devices={overview.devices} bare />
    </div>
  );
}

export function ComputersView({ overview, actions }: { overview: Overview; profile?: Profile | null; actions: Actions }) {
  const role = useRole();
  const { ws } = useWorkspace();
  const [connecting, setConnecting] = useState(false);
  const [invitesKey, setInvitesKey] = useState(0);
  const stage = pairingStage(overview);
  const guided = stage !== "done" && stage !== "offline";
  const line = overview.devices.length > 0 ? ` ${teamLine(overview.devices)}` : "";
  const sub =
    role === "hub"
      ? `Os computadores do time ligados a esta central.${line}`
      : role === "member"
        ? `Este computador fala só com a central do escritório.${line}`
        : `Os aparelhos que fazem parte do seu espaço.${line}`;
  // One place for this computer's ID and one way in (the dialog). Team
  // members don't bring in computers; first-time pairing keeps its guide.
  const headerActions = (
    <div className="hero-actions">
      <IdChip id={overview.myId} />
      {(role === "hub" || (role !== "member" && !guided)) && (
        <PressButton className="btn btn-primary" onClick={() => setConnecting(true)}>
          <IconPlus /> {role === "hub" ? "Convidar computador" : "Conectar computador"}
        </PressButton>
      )}
    </div>
  );
  const changed = () => {
    setInvitesKey((k) => k + 1);
    actions.refresh();
  };
  return (
    <div className="view">
      <Hero title={role === "hub" ? "Computadores do time" : "Seus computadores"} sub={sub} action={headerActions} />
      <JoinWaiting ws={ws} />
      {overview.devices.length > 0 && <DeviceGrid overview={overview} onChanged={actions.refresh} />}
      {role !== "member" && (overview.devices.length > 0 || role === "hub") && <OfficeSecurity overview={overview} role={role === "hub" ? "hub" : "personal"} />}
      {guided && role === "personal" && <ConnectGuide overview={overview} onChanged={actions.refresh} onAddFolder={actions.add} go={actions.go} />}
      {role !== "hub" && overview.devices.length === 0 && (role === "member" || !guided) && !ws.joining && <JoinPanel onJoined={actions.refresh} />}
      {role === "member" && overview.devices.length > 0 && !ws.joining && (
        <p className="sub view-note">Novos computadores são incluídos pela central. Para trocar de central, mude o papel deste computador em Preferências.</p>
      )}
      {role === "hub" && <OpenInvites overview={overview} refreshKey={invitesKey} />}
      {overview.devices.length > 0 && <RemotePanel />}
      <AnimatePresence>
        {connecting && <ConnectDialog key="connect" overview={overview} onClose={() => setConnecting(false)} onChanged={changed} />}
      </AnimatePresence>
    </div>
  );
}

export function PendingView({ overview, conflicts, actions }: { overview: Overview; conflicts: FolderConflicts[]; actions: Actions }) {
  const n = totalConflicts(conflicts);
  const nothing = n === 0 && overview.pendingDevices.length === 0 && overview.pendingFolders.length === 0;
  return (
    <div className="view">
      <Hero
        title={nothing ? "Nada esperando por você." : "O que precisa de você"}
        sub={nothing ? "Quando um computador pedir para entrar, uma pasta for oferecida ou um arquivo tiver duas versões, aparece aqui e numa notificação." : "Pedidos de computadores, pastas oferecidas e arquivos com duas versões. Nada é aceito sem a sua escolha."}
      />
      <Pending overview={overview} onChange={actions.refresh} />
      <Conflicts all={conflicts} overview={overview} onChange={actions.refreshConflicts} />
    </div>
  );
}
