"use client";
import { useEffect, useState } from "react";
import { invoke } from "../lib/invoke";
import type { FileError, FolderView } from "../types";
import { fileProblem, folderProblem } from "../lib/problem";
import { FILE_MANAGER } from "../lib/platform";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";
import { Mark } from "./ui";

const SHOWN = 100;

function FileRow({ e }: { e: FileError }) {
  const p = fileProblem(e.error);
  return (
    <li className="reach-row is-error">
      <Mark kind="error" />
      <span className="grow">
        <strong className="problem-path block">{e.path}</strong>
        {p ? (
          <>
            <span className="block">{p.title}</span>
            <span className="sub block">{p.fix}</span>
          </>
        ) : (
          <span className="sub block problem-path">{e.error}</span>
        )}
      </span>
    </li>
  );
}

/**
 * What stopped a folder and what to do. Follows the live folder: once the
 * error is gone it says so instead of closing under the person's hands.
 */
export function FolderProblem({ folder, onReveal, onChanged, onClose }: { folder: FolderView; onReveal: () => void; onChanged: () => Promise<void>; onClose: () => void }) {
  const toast = useToast();
  const h = folder.health;
  const failing = h.kind === "error" ? h.files : 0;
  const [files, setFiles] = useState<FileError[] | null>(null);
  const [listError, setListError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (failing === 0) return;
    let live = true;
    invoke<FileError[]>("get_folder_errors", { folderId: folder.id })
      .then((f) => {
        if (!live) return;
        setFiles(f);
        setListError("");
      })
      .catch((e) => live && setListError(String(e)));
    return () => {
      live = false;
    };
  }, [folder.id, failing]);

  const retry = async () => {
    setBusy(true);
    try {
      await invoke("retry_folder", { folderId: folder.id });
      await onChanged();
    } catch (e) {
      toast("error", `Não foi possível tentar de novo: ${e}`);
    } finally {
      setBusy(false);
    }
  };

  const whole = h.kind === "error" && failing === 0 ? folderProblem(h.message) : null;
  return (
    <Modal title={`O que houve com “${folder.label}”`} onClose={onClose}>
      <div className="reach">
        {h.kind !== "error" ? (
          <p className="reach-answer" role="status">
            {h.kind === "upToDate" || h.kind === "waitingForPeer" ? "Sem erros agora: a pasta voltou a sincronizar." : h.kind === "paused" && !busy ? "A pasta está pausada." : "Tentando de novo…"}
          </p>
        ) : whole ? (
          <>
            <p className="reach-answer" role="status">{whole.title}</p>
            <p>{whole.fix}</p>
            <p className="sub">Enquanto isso, nada é enviado nem recebido nesta pasta.</p>
            <p className="sub problem-path">Local: {folder.path}</p>
            {h.message && <p className="sub problem-path">Mensagem do Syncthing: {h.message}</p>}
          </>
        ) : (
          <>
            <p className="reach-answer" role="status">{failing === 1 ? "1 arquivo não pôde ser atualizado aqui." : `${failing} arquivos não puderam ser atualizados aqui.`}</p>
            <p className="sub">O resto da pasta continua sincronizando.</p>
            {listError ? (
              <p className="error">Não foi possível listar os arquivos: {listError}</p>
            ) : files === null ? (
              <p className="sub">Buscando os arquivos…</p>
            ) : files.length === 0 ? (
              <p className="sub">O Syncthing ainda não disse quais são. Tente de novo em instantes.</p>
            ) : (
              <ul className="problem-list" aria-label="Arquivos com erro">
                {files.map((e) => <FileRow key={e.path} e={e} />)}
              </ul>
            )}
            {files && files.length >= SHOWN && failing > files.length && <p className="sub">Mostrando os primeiros {files.length}.</p>}
          </>
        )}
        <div className="actions">
          <button className="btn" onClick={onReveal}>Abrir no {FILE_MANAGER}</button>
          {h.kind === "error" ? (
            <button className="btn btn-primary" onClick={retry} disabled={busy}>{busy ? "Tentando…" : "Tentar de novo"}</button>
          ) : (
            <button className="btn btn-primary" onClick={onClose}>Fechar</button>
          )}
        </div>
      </div>
    </Modal>
  );
}
