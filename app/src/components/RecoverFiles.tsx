"use client";
import { useCallback, useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { invoke } from "../lib/invoke";
import type { FolderView, SavedVersion, SavedVersions } from "../types";
import { baseName } from "../lib/conflicts";
import { formatBytes } from "../lib/format";
import { FILE_MANAGER } from "../lib/platform";
import { fold } from "../lib/space";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";
import { IconSearch, Tabs } from "./ui";

/** Rows on screen at once; the search reaches the rest. */
const SHOWN = 100;

/** "12/12, 14:02", with the year when it is not this one. */
function savedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "data desconhecida";
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year, hour: "2-digit", minute: "2-digit" });
}

/** The activity record uses "\" on Windows, the history always "/". */
const key = (s: string) => fold(s.trim().replace(/\\/g, "/"));

/** "Recuperar arquivo…": what this computer keeps of files deleted or replaced by the others. */
export function RecoverFiles({ folder, initialQuery = "", onClose }: { folder: FolderView; initialQuery?: string; onClose: () => void }) {
  const [list, setList] = useState<SavedVersion[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [picked, setPicked] = useState<"deleted" | "all" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const saved = await invoke<SavedVersions>("list_versions", { folderId: folder.id });
      setList(saved.items);
      setTotal(saved.total);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [folder.id]);
  useEffect(() => {
    load();
  }, [load]);

  const q = key(query);
  const found = (list ?? []).filter((v) => !q || key(v.path).includes(q));
  const deleted = found.filter((v) => v.deleted);
  // Deleted files are what people come for; all of them when none matches.
  const tab = picked ?? (deleted.length > 0 ? "deleted" : "all");
  const rows = tab === "deleted" ? deleted : [...deleted, ...found.filter((v) => !v.deleted)];

  const restore = async (v: SavedVersion) => {
    const name = baseName(v.path);
    if (!v.deleted) {
      const ok = await ask(`Restaurar “${name}” como estava em ${savedAt(v.versionTime)}?\n\nA versão atual não se perde: ela fica guardada no histórico.`, { title: "Restaurar versão", okLabel: "Restaurar", cancelLabel: "Cancelar" });
      if (!ok) return;
    }
    setBusy(`${v.path}|${v.versionTime}`);
    try {
      await invoke("restore_version", { folderId: folder.id, path: v.path, versionTime: v.versionTime });
      toast("ok", `“${name}” voltou para a pasta “${folder.label}”. Os outros computadores recebem em seguida.`, {
        label: `Mostrar no ${FILE_MANAGER}`,
        run: () => {
          invoke("reveal_file", { folderId: folder.id, path: v.path }).catch((e) => toast("error", `Não foi possível mostrar “${name}”: ${e}`));
        },
      });
      await load();
    } catch (e) {
      toast("error", `Não foi possível restaurar “${name}”: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title={`Recuperar arquivo de “${folder.label}”`} onClose={onClose}>
      <div className="form">
        <p className="modal-intro">Quando outro computador apaga ou troca um arquivo, a versão anterior fica guardada aqui por um tempo.</p>
        {error ? (
          <p className="error" role="alert">Não foi possível ler o histórico: {error}</p>
        ) : list === null ? (
          <p className="sub">Carregando…</p>
        ) : list.length === 0 ? (
          <p>Nada guardado neste computador. Se o arquivo foi apagado aqui, a cópia está nos outros computadores.</p>
        ) : (
          <>
            <div className="table-tools">
              <Tabs
                label="Quais arquivos"
                items={[
                  { id: "deleted" as const, label: "Apagados", count: deleted.length },
                  { id: "all" as const, label: "Todos", count: found.length },
                ]}
                value={tab}
                onChange={setPicked}
                layoutId="recover-tab"
              />
              <label className="search">
                <IconSearch />
                <input data-autofocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar arquivo" aria-label="Buscar arquivo" />
              </label>
            </div>
            {rows.length === 0 ? (
              <p className="sub">
                {found.length > 0 ? "Nenhum arquivo apagado nessa busca. Veja em Todos." : `Nada guardado neste computador com “${query.trim()}”. Se o arquivo foi apagado aqui, a cópia está nos outros computadores.`}
              </p>
            ) : (
              <ul className="doc-list" aria-label="Versões guardadas">
                {rows.slice(0, SHOWN).map((v) => {
                  const id = `${v.path}|${v.versionTime}`;
                  const name = baseName(v.path);
                  const dir = v.path.slice(0, -name.length - 1);
                  return (
                    <li key={id}>
                      <span className="grow">
                        <strong className="ellipsis block" title={v.path}>{name}</strong>
                        {dir && <span className="sub small ellipsis block" title={dir}>{dir}</span>}
                        <span className="sub small block">
                          Guardado em {savedAt(v.versionTime)}, {formatBytes(v.size)}{tab === "all" && v.deleted ? ". Não está mais na pasta" : ""}
                        </span>
                      </span>
                      <button className="btn" onClick={() => restore(v)} disabled={busy !== null} aria-label={`Restaurar ${name}, guardado em ${savedAt(v.versionTime)}`}>
                        {busy === id ? "Restaurando…" : "Restaurar"}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {total > (list?.length ?? 0) && <p className="sub small">Aqui estão as {list.length.toLocaleString("pt-BR")} versões mais recentes, de {total.toLocaleString("pt-BR")}. As mais antigas continuam na pasta <code>.stversions</code>, dentro da pasta sincronizada.</p>}
            {rows.length > SHOWN && <p className="sub small">Mostrando {SHOWN} de {rows.length}. Busque pelo nome para achar os outros.</p>}
          </>
        )}
        <div className="actions">
          <button className="btn" onClick={onClose}>Fechar</button>
        </div>
      </div>
    </Modal>
  );
}
