"use client";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { DeviceView } from "../types";
import { remoteSteps, type RemoteCheck } from "../lib/remote";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";
import { Dot } from "./ui";

/**
 * "Acessar" one computer from wherever this one is: a real check first
 * (private network, the other one on, its screen access answering, the
 * viewer app here), then the screen or the terminal.
 */
export function RemoteAccess({ device, onClose }: { device: DeviceView; onClose: () => void }) {
  const toast = useToast();
  const [check, setCheck] = useState<RemoteCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = device.name || device.id.slice(0, 7);

  const run = useCallback(async () => {
    setBusy(true);
    try {
      setCheck(await invoke<RemoteCheck>("check_remote", { deviceId: device.id }));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [device.id]);
  useEffect(() => {
    run();
  }, [run]);

  const open = async (cmd: "open_screen" | "open_terminal") => {
    try {
      await invoke(cmd, { deviceId: device.id });
      toast("ok", cmd === "open_screen" ? `Abrindo a tela de ${name}. Entre com a conta e a senha dele.` : `Abrindo o terminal em ${name}.`);
      onClose();
    } catch (e) {
      toast("error", String(e));
    }
  };

  const r = check ? remoteSteps(check) : null;
  return (
    <Modal title={`Acessar ${name}`} onClose={onClose}>
      <div className="reach remote-access">
        <p className="reach-answer" role="status" aria-live="polite">
          {error ? `Não foi possível verificar: ${error}` : r ? r.answer : "Verificando se dá para acessar agora…"}
        </p>
        {r && (
          <ol className="reach-list" aria-label="O que foi verificado">
            {r.steps.map((s) => (
              <li key={s.title} className="reach-row">
                <Dot tone={s.tone} />
                <span className="grow">
                  <strong className="block">{s.title}</strong>
                  <span className="sub small block">{s.detail}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="actions">
          <button className="link-btn" onClick={run} disabled={busy}>
            {busy ? "Verificando…" : "Verificar de novo"}
          </button>
          {r?.canTerminal && (
            <button className="btn" onClick={() => open("open_terminal")}>
              Abrir terminal
            </button>
          )}
          <button className="btn btn-primary" onClick={() => open("open_screen")} disabled={!r?.canScreen}>
            Ver e usar a tela
          </button>
        </div>
        <p className="sub small">
          Funciona de qualquer lugar, desde que os dois computadores estejam ligados e com internet. Quem estiver usando {name} percebe o acesso, e abrir a tela fica no registro de ações deste computador.
        </p>
      </div>
    </Modal>
  );
}
