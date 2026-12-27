"use client";
import { useId, useState } from "react";
import { invoke } from "../lib/invoke";
import { AnimatePresence, motion } from "motion/react";
import type { ConflictEntry, FolderConflicts, Overview, Resolution, ResolveOutcome } from "../types";
import { authorOf, baseName, totalConflicts, versionTag } from "../lib/conflicts";
import { formatBytes } from "../lib/format";
import { FILE_MANAGER } from "../lib/platform";

/** "1 de dezembro, 01:10"; the raw value only if the date cannot be read. */
function when(at: string | number): string {
  const d = new Date(typeof at === "number" ? at * 1000 : at.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? String(at) : d.toLocaleString("pt-BR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}
import { motionTokens, springs } from "../lib/motion-tokens";
import { staggerContainer, useSafeMotion } from "../hooks/useSafeMotion";
import { useToast } from "./Toasts";
import { IconAlert } from "./ui";

const LABEL: Record<Resolution, string> = { keepMine: "Manter a atual", keepOther: "Usar a outra", keepBoth: "Manter as duas" };

function ConflictCard({
  folder,
  c,
  overview,
  onResolved,
}: {
  folder: FolderConflicts;
  c: ConflictEntry;
  overview: Overview;
  onResolved: () => Promise<void> | void;
}) {
  const m = useSafeMotion(motionTokens.distance.md);
  const toast = useToast();
  const [busy, setBusy] = useState<Resolution | null>(null);
  const author = authorOf(c.deviceShortId, overview.myId, overview.devices);
  const idBase = useId();
  // What each choice does, from resolve.rs, said before the click with the metadata we have.
  const name = baseName(c.originalPath);
  const cur = c.originalSize === null ? "" : ` (${formatBytes(c.originalSize)})`;
  const copy = formatBytes(c.conflictSize);
  const effect = (r: Resolution) =>
    r === "keepMine"
      ? c.originalSize === null
        ? `O arquivo continua apagado. A outra versão (${copy}) vai para o histórico de versões da pasta.`
        : `Fica a versão atual${cur}. A outra versão (${copy}) vai para o histórico de versões da pasta.`
      : r === "keepOther"
        ? `A outra versão (${copy}) passa a ser “${name}”. A versão atual${cur} vai para o histórico de versões da pasta.`
        : `As duas ficam na pasta: a outra fica ao lado de “${name}”, com “(outra versão …)” no nome. Nada vai para o histórico.`;

  const resolve = async (r: Resolution) => {
    setBusy(r);
    try {
      const out = await invoke<ResolveOutcome>("resolve_conflict", {
        folderId: folder.folderId,
        conflictPath: c.conflictPath,
        resolution: r,
        tag: versionTag(),
      });
      const name = baseName(c.originalPath);
      // The file to point at: the renamed copy (next to the original) after
      // "Manter as duas", else the one that stayed. None if it stays deleted.
      const shown = r === "keepBoth" ? (out.renamedTo[0] ?? c.originalPath) : r === "keepMine" && c.originalSize === null ? null : c.originalPath;
      const reveal = shown && {
        label: `Mostrar no ${FILE_MANAGER}`,
        run: () => {
          invoke("reveal_file", { folderId: folder.folderId, path: shown }).catch((e) => toast("error", `Não foi possível mostrar "${baseName(shown)}": ${e}`));
        },
      };
      if (r === "keepBoth") toast("ok", `Mantidas as duas: "${baseName(out.renamedTo[0] ?? name)}" está ao lado de "${name}".`, reveal || undefined);
      else toast("ok", `"${name}" resolvido. A outra versão está guardada no histórico (.stversions).`, reveal || undefined);
      await onResolved();
    } catch (e) {
      toast("error", `Não foi possível resolver "${baseName(c.originalPath)}": ${e}`);
    } finally {
      // If the card is still listed (refresh failed), it must stay usable.
      setBusy(null);
    }
  };

  const choice = (r: Resolution) => (
    <div className="version-choice">
      <motion.button
        className={r === "keepBoth" ? "btn btn-primary" : "btn"}
        aria-describedby={`${idBase}-${r}`}
        disabled={busy !== null || (r === "keepOther" && c.originalSize === null)}
        whileTap={m.press}
        transition={springs.snappy}
        onClick={() => resolve(r)}
      >
        {busy === r ? "Resolvendo…" : LABEL[r]}
      </motion.button>
      <span id={`${idBase}-${r}`} className="sub">{effect(r)}</span>
    </div>
  );

  return (
    <motion.article
      className="card conflict"
      variants={{ hidden: m.initial, visible: { ...m.animate, transition: m.reduce ? m.fade : springs.snappy } }}
      exit={{ opacity: 0, x: m.reduce ? 0 : motionTokens.distance.lg, transition: { duration: motionTokens.duration.fast } }}
    >
      <div className="row">
        <span className="conflict-icon"><IconAlert /></span>
        <div className="grow">
          <strong className="ellipsis" title={c.originalPath}>{baseName(c.originalPath)}</strong>
          <p className="sub path" title={`${folder.label}/${c.originalPath}`}>{folder.label} / {c.originalPath}</p>
          <p className="sub small">Conflito encontrado em {when(c.when)}.</p>
        </div>
      </div>
      <div className="versions" role="group" aria-label={`Resolver ${name}`}>
        <div className="version">
          <strong>Versão atual, de {author}</strong>
          <span className="version-size">{c.originalSize === null ? "Apagada" : formatBytes(c.originalSize)}</span>
          <span className="sub">{c.originalSize === null ? "Não está mais na pasta." : c.originalModified === null ? "A que está na pasta agora." : `Alterada em ${when(c.originalModified)}.`}</span>
          {choice("keepMine")}
        </div>
        <div className="version">
          <strong>A outra versão</strong>
          <span className="version-size">{formatBytes(c.conflictSize)}</span>
          <span className="sub">{c.conflictModified === null ? "A que não ficou no lugar do arquivo." : `Alterada em ${when(c.conflictModified)}.`}</span>
          {choice("keepOther")}
        </div>
      </div>
      <div className="version-both">
        <p className="sub">Na dúvida, guarde as duas e compare com calma.</p>
        {choice("keepBoth")}
      </div>
    </motion.article>
  );
}

/** Pending conflict copies, shown above the folders when there are any. */
export function Conflicts({ all, overview, onChange }: { all: FolderConflicts[]; overview: Overview; onChange: () => Promise<void> | void }) {
  const total = totalConflicts(all);
  const truncated = all.filter((f) => f.truncated).map((f) => f.label);
  return (
    <>
      {/* landing point for "Revisar conflito" on the overview */}
      {total > 0 && (
        <h2 id="conflitos" tabIndex={-1} className="sr-only">
          Conflitos para resolver
        </h2>
      )}
      {truncated.length > 0 && (
        <p className="notice notice-wait small">
          Pastas grandes demais para procurar conflitos por inteiro: {truncated.join(", ")}. Conflitos nelas podem não aparecer aqui.
        </p>
      )}
      {/* No initial={false} here: it would propagate to the staggered list
          below and leave the cards stuck in their "hidden" variant. */}
      <AnimatePresence>
        {total > 0 && (
          <motion.section
            key="conflicts"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.duration.fast }}
            aria-live="polite"
          >
            <h2>
              Conflitos <span className="count count-wait">{total}</span>
            </h2>
            <p className="muted small intro">
              O mesmo arquivo mudou em dois computadores antes de sincronizar. As duas versões foram guardadas: escolha o que fazer com cada uma.
              A versão descartada fica no histórico de versões da pasta.
            </p>
            <motion.div className="list" variants={staggerContainer} initial="hidden" animate="visible">
              <AnimatePresence mode="popLayout">
                {all.flatMap((f) =>
                  f.conflicts.map((c) => (
                    <ConflictCard key={`${f.folderId}/${c.conflictPath}`} folder={f} c={c} overview={overview} onResolved={onChange} />
                  )),
                )}
              </AnimatePresence>
            </motion.div>
          </motion.section>
        )}
      </AnimatePresence>
    </>
  );
}
