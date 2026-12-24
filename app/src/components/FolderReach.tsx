"use client";
import type { DeviceView, FolderView } from "../types";
import { relativeTime } from "../lib/format";
import { peerCell, peerStatus, reachAnswer } from "../lib/team";
import { Modal } from "./Modal";
import { Mark, type MarkKind } from "./ui";

const TONE_MARK: Record<"ok" | "busy" | "wait" | "muted", MarkKind> = { ok: "ok", busy: "busy", wait: "wait", muted: "paused" };

/** This computer's side of the folder, in the same words as the rows below. */
function localLine(f: FolderView): { tone: "ok" | "busy" | "wait" | "muted"; title: string; detail: string } {
  switch (f.health.kind) {
    case "syncing":
      return { tone: "busy", title: `Atualizando: ${Math.floor(f.health.percent)}%`, detail: "Recebendo mudanças feitas em outro computador." };
    case "scanning":
      return { tone: "busy", title: "Verificando arquivos", detail: "Conferindo o que mudou nesta pasta." };
    case "paused":
      return { tone: "muted", title: "Pausada", detail: "Nada é enviado nem recebido até você retomar." };
    case "error":
      return { tone: "wait", title: "Parou com erro", detail: f.health.message };
    default:
      return { tone: "ok", title: "Em dia", detail: f.lastSync ? `Última mudança ${relativeTime(f.lastSync)}.` : "Igual à versão mais recente." };
  }
}

/**
 * "Já chegou?" for one folder: one line per computer, with the same evidence
 * as the folder row (only a connected computer at 100% is current; offline
 * and unknown are said as such), plus the answer at the top.
 */
export function FolderReach({ folder, devices, here, onClose }: { folder: FolderView; devices: DeviceView[]; here: string; onClose: () => void }) {
  const rows = folder.peers.map((p) => peerStatus(p, devices.find((d) => d.id === p.deviceId), (iso) => relativeTime(iso)));
  const local = localLine(folder);
  const paused = folder.health.kind === "paused";
  return (
    <Modal title={`“${folder.label}” em cada computador`} onClose={onClose}>
      <div className="reach">
        {/* paused here: nothing moves, so no "pode continuar" */}
        <p className="reach-answer" role="status">{paused ? "A pasta está pausada neste computador: retome para trocar as mudanças." : reachAnswer(rows)}</p>
        <ul className="reach-list" aria-label="Situação em cada computador">
          <li className={`reach-row is-${TONE_MARK[local.tone]}`}>
            <Mark kind={TONE_MARK[local.tone]} />
            <span className="grow">
              <strong className="ellipsis block">Este computador <span className="sub">({here.replace(/^neste /, "")})</span></strong>
              <span className={`state-${local.tone}`}>{local.title}</span>
              <span className="sub small block">{local.detail}</span>
            </span>
          </li>
          {rows.map((r, i) => (
            <li key={folder.peers[i].deviceId} className={`reach-row is-${peerCell(folder, folder.peers[i].deviceId).kind}`}>
              <Mark {...peerCell(folder, folder.peers[i].deviceId)} />
              <span className="grow">
                <strong className="ellipsis block" title={r.name}>{r.name}</strong>
                <span className={`state-${r.tone}`}>{r.title}</span>
                <span className="sub small block">{r.detail}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="sub small">Vale para a pasta inteira. Um arquivo aberto em dois computadores ao mesmo tempo pode virar duas versões.</p>
      </div>
    </Modal>
  );
}
