"use client";
import { useState } from "react";
import { invoke } from "../lib/invoke";
import { ask, open } from "@tauri-apps/plugin-dialog";
import type { Overview, PendingFolder } from "../types";
import { shortId } from "../lib/format";
import { AnimatePresence, motion } from "motion/react";
import { motionTokens, springs } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { useToast } from "./Toasts";
import { IdBlocks } from "./Guide";
import { connectionKind } from "../lib/space";
import { parseInviteTag } from "../lib/invite";
import { useInvites } from "./Invite";
import { useRole } from "./Team";
import { useLock } from "./Lock";

/** How the backend says the folder already exists there, with files. */
const EXISTS = /^\[existe\]\s*/;

/** Pairing requests and folder offers: nothing is accepted automatically. */
export function Pending({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The chosen place already has that folder, with files: only used if the person insists.
  const [taken, setTaken] = useState<{ key: string; path: string; text: string } | null>(null);
  const { guard } = useLock();
  const toast = useToast();
  const m = useSafeMotion(motionTokens.distance.sm);
  const { pendingDevices, pendingFolders } = overview;
  const empty = pendingDevices.length === 0 && pendingFolders.length === 0;
  const item = {
    initial: m.initial,
    animate: m.animate,
    exit: { opacity: 0, x: m.reduce ? 0 : motionTokens.distance.lg },
    transition: m.reduce ? m.fade : springs.snappy,
  };

  const name = (id: string) => overview.devices.find((d) => d.id === id)?.name || shortId(id);
  const role = useRole();
  const invites = useInvites(overview, pendingDevices.length > 0);

  const approve = async (deviceId: string, devName: string) => {
    setBusy(deviceId);
    setError(null);
    try {
      await invoke("approve_device", { deviceId, name: devName || shortId(deviceId) });
      const clean = parseInviteTag(devName).name;
      toast("ok", `${clean || shortId(deviceId)} aprovado.${invites.matches[deviceId] ? " As pastas do convite foram oferecidas a ele." : " Agora vocês podem compartilhar pastas."}`);
      onChange();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };

  const refuse = async (deviceId: string, devName: string) => {
    const clean = parseInviteTag(devName).name || shortId(deviceId);
    const ok = await ask(`Recusar ${clean}? Ele não aparece mais aqui. Para deixá-lo entrar depois, gere um convite novo.`, { title: "Recusar pedido", kind: "warning", okLabel: "Recusar", cancelLabel: "Cancelar" });
    if (!ok) return;
    setBusy(deviceId);
    setError(null);
    try {
      await invoke("refuse_device", { deviceId, name: devName });
      toast("ok", `Pedido de ${clean} recusado.`);
      onChange();
    } catch (e) {
      setError(`Não foi possível recusar: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const keyOf = (f: PendingFolder) => `${f.folderId}-${f.offeredBy}`;
  const store = async (f: PendingFolder, path: string, useExisting: boolean) => {
    setBusy(f.folderId);
    setError(null);
    setTaken(null);
    try {
      const at = await invoke<string>("accept_folder", { folderId: f.folderId, offeredBy: f.offeredBy, label: f.label, path, useExisting });
      toast("ok", `“${f.label || f.folderId}” aceita e guardada em ${at}. A sincronização começou.`);
      onChange();
    } catch (e) {
      const text = String(e);
      if (EXISTS.test(text)) setTaken({ key: keyOf(f), path, text: text.replace(EXISTS, "") });
      else setError(text);
    } finally {
      setBusy(null);
    }
  };
  const accept = async (f: PendingFolder) => {
    const path = await open({ directory: true, multiple: false, title: `Onde guardar "${f.label || f.folderId}" neste computador?` });
    if (typeof path === "string") await store(f, path, false);
  };

  return (
    <>
    <AnimatePresence initial={false}>
      {!empty && (
    <motion.section key="pending" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={m.fade}>
      <h2 id="pedidos" tabIndex={-1}>Pedidos <span className="count count-wait">{(role === "member" ? 0 : pendingDevices.length) + pendingFolders.length}</span></h2>
      <div className="list">
        <AnimatePresence mode="popLayout" initial={false}>
        {pendingDevices.map((d) => {
          const tag = parseInviteTag(d.name);
          const invited = !!invites.matches[d.deviceId];
          // What approving hands over: the folders chosen when the invite was made.
          const inv = invites.open.find((o) => o.code === invites.matches[d.deviceId]);
          const gets = inv?.folders.map((id) => overview.folders.find((f) => f.id === id)?.label ?? id) ?? [];
          return (
          <motion.article key={d.deviceId} className="card row pending" {...item}>
            <div className="grow">
              <strong>{tag.name || "Um computador sem nome"}</strong> quer se conectar
              {invited && <span className="badge badge-ok">Convidado, {invites.matches[d.deviceId]}</span>}
              {!invited && tag.code && <span className="badge badge-warn">Convite vencido ou já usado</span>}
              {!invited && !tag.code && role === "hub" && <span className="badge badge-warn">Sem convite</span>}
              {d.address && <span className="sub"> {({ Tailscale: "pelo Tailscale", "Rede local": "pela rede local", Internet: "pela internet" } as Record<string, string>)[connectionKind(d.address)] ?? ""}</span>}
              {role !== "member" && <IdBlocks id={d.deviceId} />}
              {role !== "member" && <p className="sub">
                {invited ? "Veio com um convite que você gerou. " : role === "hub" ? "Não veio de um convite: aprove só se você reconhece este computador. " : "Aprove só se for o seu outro computador. "}Para conferir, abra o TwinFolders nele, vá em Computadores e veja se o ID começa com{" "}
                <b>{d.deviceId.split("-")[0]}</b>.
              </p>}
              {gets.length > 0 && <p className="sub">Ao aprovar, ele recebe: {gets.join(", ")}.</p>}
              {role === "member" && <p className="sub">Num escritório, só a central aprova computadores. Nada para você fazer aqui.</p>}
            </div>
            {role !== "member" && (
              <div className="actions">
                <motion.button className="btn" disabled={busy === d.deviceId} onClick={() => refuse(d.deviceId, d.name)} aria-label={`Recusar ${tag.name || "computador sem nome"}`} whileTap={m.press}>Recusar</motion.button>
                <motion.button className="btn btn-primary" disabled={busy === d.deviceId} onClick={() => approve(d.deviceId, d.name)} whileTap={m.press}>Aprovar</motion.button>
              </div>
            )}
          </motion.article>
          );
        })}
        {pendingFolders.map((f) => (
          <motion.article key={`${f.folderId}-${f.offeredBy}`} className="card row pending" {...item}>
            <div className="grow">
              <strong>{name(f.offeredBy)}</strong> quer compartilhar a pasta <strong>{f.label || f.folderId}</strong>
              <p className="sub">Vamos criar a pasta “{f.label || f.folderId}” dentro do local que você escolher. Seus outros arquivos não entram. Depois disso, alterações e exclusões feitas em um computador também acontecem nos outros que a compartilham.</p>
              {taken?.key === keyOf(f) && (
                <div className="notice notice-wait taken" role="alert">
                  <strong>{taken.text}</strong>
                  <p>Só use essa pasta se este computador substitui outro e os arquivos dela são os mesmos: tudo o que está lá vai para todos os computadores que têm “{f.label || f.folderId}”.</p>
                  <button className="btn" disabled={busy === f.folderId} onClick={() => guard(() => store(f, taken.path, true))}>Usar esta pasta mesmo assim</button>
                </div>
              )}
            </div>
            <motion.button className="btn btn-primary" disabled={busy === f.folderId} onClick={() => accept(f)} whileTap={m.press}>Escolher onde guardar…</motion.button>
          </motion.article>
        ))}
        </AnimatePresence>
      </div>
    </motion.section>
      )}
    </AnimatePresence>
    {/* Outside the list: approving can succeed and still have something to say. */}
    {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
