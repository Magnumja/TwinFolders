"use client";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { AnimatePresence, motion } from "motion/react";
import type { DeviceView, FolderConflicts, FolderView } from "../types";
import { formatBytes, relativeTime } from "../lib/format";
import { describeHealth } from "../lib/health";
import { filterFolders, folderSummary, type FolderTab } from "../lib/space";
import { motionTokens } from "../lib/motion-tokens";
import { FILE_MANAGER, hereFor } from "../lib/platform";
import { folderReach, reachText, sharedWith } from "../lib/team";
import type { Actions } from "./actions";
import { useToast } from "./Toasts";
import { useRole } from "./Team";
import { ActionMenu, type MenuItem } from "./Menu";
import { FolderReach } from "./FolderReach";
import { Dot, Empty, IconFolder, IconPlus, IconSearch, Progress, Tabs } from "./ui";

const HERE = hereFor();

export function useFolderActions(f: FolderView, actions: Actions) {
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
function RowMenu({ f, actions, onReach }: { f: FolderView; actions: Actions; onReach: () => void }) {
  const role = useRole();
  const act = useFolderActions(f, actions);
  const items: MenuItem[] = [{ label: `Abrir no ${FILE_MANAGER}`, onSelect: act.reveal }];
  if (f.peers.length > 0) items.push({ label: "Onde já chegou", onSelect: onReach });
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

function StatusCell({ f, onResume, onReach, here = HERE }: { f: FolderView; onResume: () => void; onReach: () => void; here?: string }) {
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
          {/* the short reason; the button opens every computer's state */}
          <button className="status-reach inline-link" onClick={onReach} aria-label={`${reachText(behind)}. Ver “${f.label}” em cada computador`}>{reachText(behind)}</button>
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

function FolderRow({ f, actions, compact, devices, here, conflict, onReach }: { f: FolderView; actions: Actions; compact?: boolean; devices?: DeviceView[]; here?: string; conflict?: { n: number; first: string }; onReach: () => void }) {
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
      <span role="cell"><StatusCell f={f} onResume={act.togglePause} onReach={onReach} here={here} /></span>
      <span role="cell" className="col-size">
        {formatBytes(f.globalBytes)}
        {f.needBytes > 0 && <span className="sub block">faltam {formatBytes(f.needBytes)}</span>}
      </span>
      {!compact && <span role="cell" className="col-when sub">{relativeTime(f.lastSync)}</span>}
      <span role="cell" className="cell-menu">
        <RowMenu f={f} actions={actions} onReach={onReach} />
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
  // by id, so the open panel follows the folder's live state on every refresh
  const [reachId, setReachId] = useState<string | null>(null);
  const reachFolder = reachId ? folders.find((f) => f.id === reachId) : undefined;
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
                <FolderRow key={f.id} f={f} actions={actions} compact={compact} devices={devices} here={here} conflict={byFolder.get(f.id)} onReach={() => setReachId(f.id)} />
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
        {reachFolder && <FolderReach key="reach" folder={reachFolder} devices={devices ?? []} here={here ?? HERE} onClose={() => setReachId(null)} />}
      </AnimatePresence>
    </section>
  );
}
