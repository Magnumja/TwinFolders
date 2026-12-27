"use client";
import type { DeviceView, FolderView } from "../types";
import { relativeTime } from "../lib/format";
import { errorLine } from "../lib/problem";
import { hereCell, peerCell, peerStatus, reachAnswer } from "../lib/team";
import { Modal } from "./Modal";
import { Mark } from "./ui";

/** This computer's side of the folder: same state as the table, plus what it means. */
function localDetail(f: FolderView): string {
  const c = hereCell(f);
  if (f.health.kind === "error") return `${errorLine(f.health)}.`;
  if (c.kind === "paused") return "Nada é enviado nem recebido até você retomar.";
  if (f.health.kind === "scanning") return "Conferindo o que mudou nesta pasta.";
  if (c.kind === "busy") return "Recebendo mudanças feitas em outro computador.";
  if (c.sending) return "Enviando as mudanças para os outros.";
  return f.lastSync ? `Última mudança ${relativeTime(f.lastSync)}.` : "Igual à versão mais recente.";
}

const TONE: Record<ReturnType<typeof hereCell>["kind"], string> = { ok: "ok", busy: "busy", paused: "muted", error: "wait" };

/**
 * "Já chegou?" for one folder: one line per computer, with the same evidence
 * as the folder row (only a connected computer at 100% is current; offline
 * and unknown are said as such), plus the answer at the top.
 */
export function FolderReach({ folder, devices, here, onClose }: { folder: FolderView; devices: DeviceView[]; here: string; onClose: () => void }) {
  const rows = folder.peers.map((p) => peerStatus(p, devices.find((d) => d.id === p.deviceId), (iso) => relativeTime(iso)));
  const local = hereCell(folder);
  const paused = folder.health.kind === "paused";
  return (
    <Modal title={`“${folder.label}” em cada computador`} onClose={onClose}>
      <div className="reach">
        {/* paused here: nothing moves, so no "pode continuar" */}
        <p className="reach-answer" role="status">{paused ? "A pasta está pausada neste computador: retome para trocar as mudanças." : reachAnswer(rows)}</p>
        <ul className="reach-list" aria-label="Situação em cada computador">
          <li className={`reach-row is-${local.kind}`}>
            <Mark kind={local.kind} percent={local.percent} />
            <span className="grow">
              <strong className="ellipsis block">Este computador <span className="sub">({here.replace(/^neste /, "")})</span></strong>
              <span className={`state-${TONE[local.kind]}`}>{local.text}</span>
              <span className="sub small block">{localDetail(folder)}</span>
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
