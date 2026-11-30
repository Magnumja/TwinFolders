"use client";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion } from "motion/react";
import type { ActivityEntry, Overview, SecurityCheck } from "../types";
import { lastByWho } from "../lib/activity";
import { localProtection, onlineSummary, type Protection } from "../lib/security";
import { relativeTime } from "../lib/format";
import { deviceState } from "./Team";
import { motionTokens, springs } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";

const WORD: Record<Protection, string> = { ok: "Protegido", attention: "Precisa de atenção", unknown: "A conferir" };
const MARK: Record<Protection, string> = { ok: "✓", attention: "!", unknown: "?" };

function lastText(iso?: string): string {
  return iso ? `mudou algo ${relativeTime(iso)}` : "sem mudanças recentes";
}

/**
 * One place for the office's protection posture: this computer's encryption
 * checklist plus every computer's connection and last access. Encryption is
 * only knowable on each machine, so remote rows say so instead of guessing.
 */
export function OfficeSecurity({ overview, role }: { overview: Overview; role: "hub" | "personal" }) {
  const [checks, setChecks] = useState<SecurityCheck[] | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const m = useSafeMotion(motionTokens.distance.xs);

  useEffect(() => {
    invoke<SecurityCheck[]>("get_security").then(setChecks).catch(() => setChecks([]));
    const load = () => invoke<ActivityEntry[]>("get_activity", { limit: 2000 }).then(setActivity).catch(() => setActivity([]));
    load();
    const un = listen("activity-changed", load).catch(() => null);
    return () => {
      un.then((u) => u?.());
    };
  }, []);

  const last = useMemo(() => lastByWho(activity), [activity]);
  const prot: Protection = checks ? localProtection(checks) : "unknown";
  const bad = (checks ?? []).filter((c) => c.ok === false);
  const { online, total } = onlineSummary(overview.devices);
  const me = overview.myName || "Este computador";
  const cryptoLabel =
    prot === "ok" ? "Protegido" : prot === "attention" ? `${bad.length} ${bad.length === 1 ? "item" : "itens"} a corrigir` : "A conferir";

  return (
    <section className="panel office-sec" aria-label="Segurança do escritório">
      <div className="panel-head">
        <div>
          <h2>{role === "hub" ? "Segurança do escritório" : "Segurança dos seus computadores"}</h2>
          <p className="sub">Criptografia, conexão e últimos acessos — num lugar só.</p>
        </div>
        <div className={`posture posture-${prot}`}>
          <span className="posture-dot" aria-hidden="true" />
          <div>
            <strong className="block">{WORD[prot]}</strong>
            <span className="sub small">{total > 0 ? `${online} de ${total} ${total === 1 ? "computador online" : "computadores online"}` : "este computador"}</span>
          </div>
        </div>
      </div>

      <ul className="sec-rows">
        <li className="sec-head" aria-hidden="true">
          <span>Computador</span>
          <span>Conexão</span>
          <span>Último acesso</span>
          <span>Criptografia</span>
        </li>
        <motion.li layout="position" initial={m.initial} animate={m.animate} transition={springs.snappy}>
          <span className="sec-name">
            <strong className="ellipsis">{me}</strong>
            <span className="sub small">{role === "hub" ? "Central" : "Este computador"}</span>
          </span>
          <span className="sec-conn status-ok">Este computador</span>
          <span className="sec-last sub">{lastText(last.get("local")?.time)}</span>
          <span className={`sec-crypto crypto-${prot}`}>
            <span className="crypto-mark" aria-hidden="true">{MARK[prot]}</span>
            {cryptoLabel}
          </span>
        </motion.li>
        <AnimatePresence initial={false}>
          {overview.devices.map((d) => {
            const s = deviceState(d);
            return (
              <motion.li key={d.id} layout="position" initial={m.initial} animate={m.animate} exit={m.exit} transition={springs.snappy}>
                <span className="sec-name">
                  <strong className="ellipsis">{d.name || d.id.slice(0, 7)}</strong>
                  <span className="sub small">{role === "hub" ? "Equipe" : "Pareado"}</span>
                </span>
                <span className={`sec-conn status-${s.tone}`}>{s.text}</span>
                <span className="sec-last sub">{lastText(last.get(d.id.slice(0, 7))?.time)}</span>
                <span className="sec-crypto sub small">no próprio computador</span>
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>

      <p className="sub small office-sec-note">
        A criptografia é conferida no próprio computador (Preferências → Segurança); daqui a central vê conexão e últimos acessos. Só aparecem as pastas sincronizadas — o resto de cada computador nunca é visto.
      </p>
    </section>
  );
}
