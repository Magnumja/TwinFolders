"use client";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "../lib/invoke";
import { listen } from "@tauri-apps/api/event";
import type { ActivityEntry, DeviceView, Overview } from "../types";
import { deviceName, foldersByDevice, stuckText } from "../lib/team";
import { verb } from "../lib/activity";
import { relativeTime } from "../lib/format";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";

import { ON_WINDOWS as onWindows } from "../lib/platform";

/**
 * One notebook, up close: the documents it shares (each openable, since the
 * files are already synced here) and what it has been doing lately. Only the
 * shared work folders — never the rest of the computer.
 */
export function ComputerDetail({
  overview,
  device,
  conn,
  canRemote,
  onClose,
}: {
  overview: Overview;
  device: DeviceView;
  conn: { tone: string; text: string };
  /** False on a team computer: it cannot reach into another computer. */
  canRemote: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  const short = device.id.slice(0, 7);
  const folders = foldersByDevice(overview).get(device.id) ?? [];

  useEffect(() => {
    const load = () => invoke<ActivityEntry[]>("get_activity", { limit: 2000 }).then(setActivity).catch(() => setActivity([]));
    load();
    const un = listen("activity-changed", load).catch(() => null);
    return () => {
      un.then((u) => u?.());
    };
  }, []);

  const recent = useMemo(() => (activity ?? []).filter((e) => e.by === short).slice(0, 12), [activity, short]);

  const call = async (cmd: string, args: Record<string, unknown>) => {
    try {
      await invoke(cmd, args);
    } catch (e) {
      toast("error", String(e));
    }
  };

  return (
    <Modal title={deviceName(device, device.id)} onClose={onClose}>
      <div className="computer-detail">
        <p className={`sub state-${conn.tone}`}>{conn.text}</p>

        <section>
          <h3 className="side-title">Documentos deste computador</h3>
          {folders.length === 0 ? (
            <p className="sub">Nenhuma pasta compartilhada com este computador ainda.</p>
          ) : (
            <ul className="doc-list">
              {folders.map((f) => {
                const p = f.peers.find((x) => x.deviceId === device.id);
                // unknown stays unknown: never "Sincronizada" or "0%"
                const stuck = p && stuckText(p);
                const text = stuck ? `${stuck.short}. ${stuck.detail}` : p && !p.accepted ? "Ainda não aceitou esta pasta" : !p || p.completion === null ? "Sem informação de recebimento" : p.completion >= 100 ? "Sincronizada" : `${Math.round(p.completion)}% sincronizada`;
                return (
                  <li key={f.id}>
                    <span className="grow">
                      <strong className="ellipsis block">{f.label}</strong>
                      <span className="sub small">
                        {text}
                        {p && !p.connected ? " · computador offline" : ""}
                      </span>
                    </span>
                    <button className="btn" onClick={() => call("reveal_folder", { folderId: f.id })}>Abrir</button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="sub small">
            "Abrir" mostra a pasta no {onWindows ? "Explorer" : "Finder"}: os arquivos já estão neste computador.
          </p>
        </section>

        <section>
          <h3 className="side-title">O que este computador andou fazendo</h3>
          {activity === null ? (
            <p className="sub">Carregando…</p>
          ) : recent.length === 0 ? (
            <p className="sub">Nenhuma mudança recente registrada por este computador.</p>
          ) : (
            <ul className="activity-list detail-activity">
              {recent.map((e, i) => (
                <li key={`${e.time}-${e.path}-${i}`}>
                  <span className="activity-time sub">{relativeTime(e.time)}</span>
                  <span className={e.action === "deleted" ? "act deleted" : "act"}>{verb(e)}</span>
                  <span className="activity-path ellipsis" title={`${e.folderLabel}/${e.path}`}>
                    <span className="sub">{e.folderLabel} / </span>
                    {e.path}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {canRemote && (
          <div className="actions">
            <button className="btn" onClick={() => call("open_screen", { deviceId: device.id })}>Ver a tela</button>
            <button className="btn" onClick={() => call("open_terminal", { deviceId: device.id })}>Abrir terminal</button>
          </div>
        )}
      </div>
    </Modal>
  );
}
