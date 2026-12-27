"use client";
import { useState } from "react";
import { invoke } from "../lib/invoke";
import { ask } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "motion/react";
import type { DeviceView, FolderConflicts, FolderView } from "../types";
import { formatBytes, relativeTime } from "../lib/format";
import { describeHealth } from "../lib/health";
import { filterFolders, folderSummary, type FolderTab } from "../lib/space";
import { motionTokens } from "../lib/motion-tokens";
import { FILE_MANAGER, hereFor } from "../lib/platform";
import { hereCell, deviceName, folderReach, peerCell, reachText, sharedWith } from "../lib/team";
import { useMedia } from "../hooks/useMedia";
import type { Actions } from "./actions";
import { useToast } from "./Toasts";
import { useRole } from "./Team";
import { useLock } from "./Lock";
import { ActionMenu, type MenuItem } from "./Menu";
import { FolderReach } from "./FolderReach";
import { Empty, IconFolder, IconPlus, IconSearch, Mark, Tabs, type MarkKind } from "./ui";

const HERE = hereFor();

export function useFolderActions(f: FolderView, actions: Actions) {
  const toast = useToast();
  const { guard } = useLock();
  const reveal = async () => {
    try {
      await invoke("reveal_folder", { folderId: f.id });
    } catch (e) {
      toast("error", String(e));
    }
  };
  const setPaused = async (paused: boolean) => {
    try {
      await invoke("set_folder_paused", { folderId: f.id, paused });
      toast("ok", paused ? `"${f.label}" pausada. Nada muda até você retomar.` : `"${f.label}" voltou a sincronizar.`);
    } catch (e) {
      toast("error", `Não foi possível ${paused ? "pausar" : "retomar"}: ${e}`);
    } finally {
      await actions.refresh();
    }
  };
  // Resuming is always free; stopping the sync is what the owner protects.
  const togglePause = () => (f.health.kind === "paused" ? setPaused(false) : guard(() => setPaused(true)));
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
  return { reveal, togglePause, remove: () => guard(remove) };
}

/** Folder actions, grouped: open/share · history/ignores · pause/stop (last, red). */
function RowMenu({ f, actions, onReach }: { f: FolderView; actions: Actions; onReach: () => void }) {
  const role = useRole();
  const act = useFolderActions(f, actions);
  const items: MenuItem[] = [{ label: `Abrir no ${FILE_MANAGER}`, onSelect: act.reveal }];
  if (f.health.kind === "error") items.push({ label: "Ver o que houve", onSelect: () => actions.problem(f) });
  if (f.peers.length > 0) items.push({ label: "Onde já chegou", onSelect: onReach });
  if (role !== "member") items.push({ label: "Compartilhar com…", onSelect: () => actions.share(f) });
  items.push(
    "separator",
    { label: "Recuperar arquivo…", onSelect: () => actions.recover(f.id) },
    { label: "Histórico de versões", onSelect: () => actions.versions(f) },
    { label: "Arquivos ignorados", onSelect: () => actions.ignores(f) },
    "separator",
    { label: f.health.kind === "paused" ? "Retomar sincronização" : "Pausar sincronização", onSelect: act.togglePause },
    { label: "Parar de sincronizar", onSelect: act.remove, danger: true },
  );
  return <ActionMenu label={`Mais ações para a pasta ${f.label}`} items={items} />;
}

/** Up to this many other computers get a column of their own; beyond it, one line sums them up. */
const MAX_COLUMNS = 4;

/** The folder on this computer. */
function HereCell({ f, onResume }: { f: FolderView; onResume: () => void }) {
  const c = hereCell(f);
  return (
    <span className={`cell-state is-${c.kind}`} title={describeHealth(f.health).label}>
      <Mark kind={c.kind} percent={c.percent} />
      <span className="grow">
        <span className="block">{c.text}</span>
        {c.kind === "paused" ? (
          <button id={`retomar-${f.id}`} className="inline-link" onClick={onResume} aria-label={`Retomar a pasta ${f.label}`}>Retomar</button>
        ) : f.needBytes > 0 ? (
          <span className="sub block">faltam {formatBytes(f.needBytes)}</span>
        ) : f.lastSync ? (
          <span className="sub block" title="Última mudança nesta pasta">{relativeTime(f.lastSync)}</span>
        ) : null}
      </span>
    </span>
  );
}

/** The folder on another computer. Opens every computer's state, with what to do about it. */
function PeerCellButton({ f, d, onReach }: { f: FolderView; d: DeviceView; onReach: () => void }) {
  const c = peerCell(f, d.id);
  const face = (
    <>
      <Mark kind={c.kind} percent={c.percent} />
      <span className="grow">{c.text}</span>
    </>
  );
  if (c.kind === "none") return <span className="cell-state is-none">{face}</span>;
  return (
    <button className={`cell-state is-${c.kind}`} onClick={onReach} aria-label={`${deviceName(d, d.id)}: ${c.text}. Ver “${f.label}” em cada computador`}>
      {face}
    </button>
  );
}

/** Too many computers, or too little room, for a column each. */
function ReachCell({ f, onReach }: { f: FolderView; onReach: () => void }) {
  const { total, behind } = folderReach(f);
  if (total === 0 || f.health.kind === "paused") return <span className="cell-state is-none"><Mark kind={total === 0 ? "none" : "paused"} /> {total === 0 ? "Só aqui" : "Pausada"}</span>;
  const all = behind.length === 0;
  const stuck = behind.some((b) => b.why === "paused" || b.why === "stalled");
  const kind: MarkKind = all ? "ok" : stuck ? "wait" : behind.some((b) => b.why === "sending") ? "busy" : "off";
  return (
    <button className={`cell-state is-${kind}`} onClick={onReach} title={reachText(behind)} aria-label={`${all ? "Em dia nos outros" : reachText(behind)}. Ver “${f.label}” em cada computador`}>
      <Mark kind={kind} percent={30} />
      <span className="grow">{all ? (total === 1 ? "Em dia" : `Em dia nos ${total}`) : `${total - behind.length} de ${total} em dia`}</span>
    </button>
  );
}

function FolderRow({ f, actions, columns, devices, conflict, onReach }: { f: FolderView; actions: Actions; columns: DeviceView[] | null; devices: DeviceView[]; conflict?: { n: number; first: string }; onReach: () => void }) {
  const h = describeHealth(f.health);
  const act = useFolderActions(f, actions);
  return (
    <motion.div className="tr" role="row" layout="position" exit={{ opacity: 0, transition: { duration: motionTokens.duration.fast } }}>
      <span role="cell" className="cell-name">
        <span className="folder-icon" aria-hidden="true"><IconFolder size={20} /></span>
        <span className="grow">
          <button id={`pasta-${f.id}`} className="name-btn ellipsis" onClick={act.reveal} aria-label={`Abrir a pasta ${f.label} no ${FILE_MANAGER}`} title={`Abrir no ${FILE_MANAGER}: ${f.path}`}>{f.label}</button>
          <span className="sub ellipsis" title={f.path}>
            {formatBytes(f.globalBytes)}
            {!columns && devices.length > 1 && <>, {sharedWith(f, devices).replace(/^./, (c) => c.toLowerCase())}</>}
          </span>
          {h.detail && (
            <span className="error small block">
              {h.detail}. <button className="inline-link" onClick={() => actions.problem(f)} aria-label={`Ver o que houve com a pasta ${f.label}`}>Ver o que houve</button>
            </span>
          )}
          {/* a folder can be synced and still hold a file with two versions */}
          {conflict && <span className="folder-conflict">Duas versões de {conflict.first}{conflict.n > 1 ? ` e mais ${conflict.n - 1}` : ""}</span>}
        </span>
      </span>
      <span role="cell"><HereCell f={f} onResume={act.togglePause} /></span>
      {columns ? columns.map((d) => <span role="cell" key={d.id}><PeerCellButton f={f} d={d} onReach={onReach} /></span>) : devices.length > 0 && <span role="cell"><ReachCell f={f} onReach={onReach} /></span>}
      <span role="cell" className="cell-menu">
        <RowMenu f={f} actions={actions} onReach={onReach} />
      </span>
    </motion.div>
  );
}

/**
 * Every folder against every computer: rows are folders, columns are
 * computers, and each cell says whether the latest version is there.
 */
export function FoldersTable({ folders, actions, limit, title = "Suas pastas", devices = [], bare, conflicts, here = HERE }: { folders: FolderView[]; actions: Actions; limit?: number; title?: string; devices?: DeviceView[]; bare?: boolean; conflicts?: FolderConflicts[]; here?: string }) {
  // No other computer yet: adding a folder would have nowhere to go.
  const noPeer = devices.length === 0;
  // The central is the exception: it prepares folders before the first invite.
  const canAdd = useRole() === "hub" || !noPeer;
  const byFolder = new Map((conflicts ?? []).filter((c) => c.conflicts.length > 0).map((c) => [c.folderId, { n: c.conflicts.length, first: c.conflicts[0].originalPath.split("/").pop() ?? c.conflicts[0].originalPath }]));
  const [tab, setTab] = useState<FolderTab>("all");
  const [query, setQuery] = useState("");
  // by id, so the open panel follows the folder's live state on every refresh
  const [reachId, setReachId] = useState<string | null>(null);
  const reachFolder = reachId ? folders.find((f) => f.id === reachId) : undefined;
  const tight = useMedia("(max-width: 900px)");
  const columns = !noPeer && devices.length <= (tight ? 1 : MAX_COLUMNS) ? devices : null;
  const others = columns ? columns.length : noPeer ? 0 : 1;
  const syncing = folders.filter((f) => f.health.kind === "syncing" || f.health.kind === "scanning").length;
  const shown = filterFolders(folders, tab, query);
  const visible = limit ? shown.slice(0, limit) : shown;
  const bytes = formatBytes(folders.reduce((n, f) => n + f.globalBytes, 0));
  // Search and filters earn their place only once the list is long.
  const tools = !limit && folders.length > 5;
  const tabs: { id: FolderTab; label: string; count?: number }[] = [
    { id: "all", label: "Todas" },
    { id: "syncing", label: "Sincronizando", count: syncing },
    { id: "upToDate", label: "Em dia" },
  ];
  return (
    <section className="folders" aria-label={title}>
      {!bare && <div className="section-head">
        <h2>{title}</h2>
        <p className="sub">{folderSummary(folders.length, bytes)}</p>
        {limit && folders.length > limit && (
          <button className="link-btn" onClick={() => actions.go("folders")}>Ver todas as {folders.length}</button>
        )}
      </div>}
      {folders.length === 0 ? (
        <Empty
          icon={<IconFolder size={28} />}
          title="Nenhuma pasta ainda"
          text={!canAdd ? "Primeiro conecte outro computador. Depois, escolha a pasta que vai ficar igual nos dois." : noPeer ? "Escolha as pastas do escritório. Você decide quem recebe cada uma ao gerar o convite." : "Escolha uma pasta para manter igual entre os seus computadores."}
          action={!canAdd ? <button className="btn" onClick={() => actions.go("computers")}>Ir para Computadores</button> : <button className="btn btn-primary" onClick={actions.add}><IconPlus /> Adicionar pasta</button>}
        />
      ) : (
        <>
          {tools && <div className="table-tools">
            <Tabs label="Filtrar pastas" items={tabs} value={tab} onChange={setTab} layoutId={`tab-${title}`} />
            <label className="search">
              <IconSearch />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar pasta" aria-label="Buscar pasta" />
            </label>
          </div>}
          <div className="panel table" role="table" aria-label={title} style={{ ["--others" as string]: others }}>
            <div className="tr th" role="row">
              <span role="columnheader">Pasta</span>
              <span role="columnheader" className="th-here">{here.replace(/^neste /, "Neste ")}</span>
              {columns
                ? columns.map((d) => (
                    <span role="columnheader" key={d.id} className="ellipsis" title={deviceName(d, d.id)}>{deviceName(d, d.id)}</span>
                  ))
                : !noPeer && <span role="columnheader">Nos outros</span>}
              <span role="columnheader" aria-label="Ações" />
            </div>
            <AnimatePresence mode="popLayout" initial={false}>
              {visible.map((f) => (
                <FolderRow key={f.id} f={f} actions={actions} columns={columns} devices={devices} conflict={byFolder.get(f.id)} onReach={() => setReachId(f.id)} />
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
      <AnimatePresence>
        {reachFolder && <FolderReach key="reach" folder={reachFolder} devices={devices} here={here} onClose={() => setReachId(null)} />}
      </AnimatePresence>
    </section>
  );
}
