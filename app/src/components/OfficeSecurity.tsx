"use client";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SecurityCheck } from "../types";
import { localProtection, type Protection } from "../lib/security";
import { Mark, type MarkKind } from "./ui";

const WORD: Record<Protection, string> = { ok: "Protegido", attention: "Precisa de atenção", unknown: "A conferir" };
const MARK: Record<Protection, MarkKind> = { ok: "ok", attention: "error", unknown: "unknown" };

/**
 * This computer's protection: what needs fixing in full, what is fine in one
 * line. Encryption is only knowable on each machine, so for the others it
 * says where to look instead of guessing.
 */
export function OfficeSecurity({ role }: { role: "hub" | "personal" }) {
  const [checks, setChecks] = useState<SecurityCheck[] | null>(null);
  useEffect(() => {
    invoke<SecurityCheck[]>("get_security").then(setChecks).catch(() => setChecks([]));
  }, []);
  const prot: Protection = checks ? localProtection(checks) : "unknown";
  const open = (checks ?? []).filter((c) => c.ok !== true);
  const fine = (checks ?? []).filter((c) => c.ok === true);
  const bad = open.filter((c) => c.ok === false).length;

  return (
    <section className="office-sec" aria-label="Segurança deste computador">
      <div className="section-head">
        <h2>Segurança deste computador</h2>
        <p className={`posture is-${MARK[prot]}`}>
          <Mark kind={MARK[prot]} /> {bad > 0 ? `${bad} ${bad === 1 ? "item" : "itens"} a corrigir` : WORD[prot]}
        </p>
      </div>
      <div className="panel">
        {open.length > 0 && (
          <ul className="sec-open">
            {open.map((c) => (
              <li key={c.id} className={c.ok === false ? "is-error" : "is-unknown"}>
                <Mark kind={c.ok === false ? "error" : "unknown"} />
                <span className="grow">
                  <strong className="block">{c.title}</strong>
                  <span className="sub block">{c.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {fine.length > 0 && (
          <ul className="sec-fine" aria-label="Em ordem">
            {fine.map((c) => (
              <li key={c.id} className="is-ok" title={c.detail}><Mark kind="ok" /> {c.title}</li>
            ))}
          </ul>
        )}
        <p className="sub sec-note">
          {role === "hub"
            ? "Nos computadores do time, a criptografia só pode ser conferida em cada um, em Preferências. Daqui a central vê a ligação e a atividade das pastas sincronizadas; o resto de cada computador nunca é visto."
            : "A criptografia dos outros computadores só pode ser conferida em cada um, em Preferências."}
        </p>
      </div>
    </section>
  );
}
