"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../lib/invoke";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion } from "motion/react";
import type { ActivityEntry, AuditEntry, Overview, SecurityCheck } from "../types";
import { PERIODS, collapseRuns, deletionBursts, filterActivity, groupByDay, nameOf, summarize, verb, whoName, type ActivityFilter, type Former } from "../lib/activity";
import { relativeTime } from "../lib/format";
import { motionTokens, springs } from "../lib/motion-tokens";
import { useSafeMotion } from "../hooks/useSafeMotion";
import { Empty, IconAlert, IconPulse, IconSearch, Mark, Tabs } from "./ui";
import { PeopleDigest } from "./People";

const LIMIT = 2000;

// Kept for the session: switching tabs or screens and coming back keeps the
// question being asked (filters, search, tab).
let savedFilter: ActivityFilter = { who: "all", folder: "all", period: "week", query: "" };
let savedTab: "files" | "log" = "files";
let savedMode: "people" | "timeline" = "people";
let savedScroll = 0;

function time(iso: string) {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** Opens "Recuperar arquivo…" at a deleted file. */
export type Recover = (folderId: string, path: string) => void;

/** Changes in the synced folders, here and on the other computers. */
function FileActivity({ overview, onRecover }: { overview: Overview; onRecover?: Recover }) {
  const [list, setList] = useState<ActivityEntry[] | null>(null);
  const [f, setF] = useState<ActivityFilter>(() => savedFilter);
  const [mode, setMode] = useState(() => savedMode);
  useEffect(() => {
    savedFilter = f;
    savedMode = mode;
  }, [f, mode]);
  // Coming back also returns to the same place in the list, once it has loaded.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (list === null || restored.current) return;
    restored.current = true;
    const main = document.querySelector("main");
    if (main && savedScroll > 0) main.scrollTop = savedScroll;
  }, [list]);
  useEffect(() => {
    const main = document.querySelector("main");
    const keep = () => {
      savedScroll = main?.scrollTop ?? 0;
    };
    main?.addEventListener("scroll", keep, { passive: true });
    return () => main?.removeEventListener("scroll", keep);
  }, []);
  const m = useSafeMotion(motionTokens.distance.xs);
  const load = useCallback(async () => {
    try {
      setList(await invoke<ActivityEntry[]>("get_activity", { limit: LIMIT }));
    } catch {
      setList([]);
    }
  }, []);
  useEffect(() => {
    load();
    const un = listen("activity-changed", load).catch(() => null);
    return () => {
      un.then((u) => u?.());
    };
  }, [load]);

  const [former, setFormer] = useState<Former>({});
  useEffect(() => {
    invoke<Former>("get_former_devices").then((f) => setFormer(f ?? {})).catch(() => undefined);
  }, []);
  // A folder no longer synced here has no history to look into.
  const recover = onRecover && ((id: string) => (overview.folders.some((x) => x.id === id) ? onRecover : undefined));

  const shown = useMemo(() => (list ? filterActivity(list, f) : []), [list, f]);
  const groups = useMemo(() => groupByDay(shown.slice(0, 400)), [shown]);
  const runsOf = (items: ActivityEntry[]) => collapseRuns(items);
  // Everyone's activity in the chosen period/folder — independent of the who filter.
  const scoped = useMemo(() => (list ? filterActivity(list, { ...f, who: "all" }) : []), [list, f]);
  const tally = useMemo(() => summarize(scoped), [scoped]);
  const alerts = useMemo(() => deletionBursts(scoped), [scoped]);
  const me = overview.myName || "Este computador";
  const who = [{ id: "local", name: me }, ...overview.devices.map((d) => ({ id: d.id, name: d.name || d.id.slice(0, 7) }))];

  return (
    <>
      <AnimatePresence initial={false}>
        {alerts.length > 0 && (
          <motion.section key="alerts" className="alerts" aria-label="Alertas" layout initial={m.initial} animate={m.animate} exit={m.exit} transition={springs.snappy}>
            {alerts.slice(0, 4).map((a) => {
              const name = nameOf(a.whoKey, overview.devices, me, former);
              const full = a.whoKey === "local" ? "local" : overview.devices.find((d) => d.id.startsWith(a.whoKey))?.id ?? a.whoKey;
              return (
                <button key={`${a.whoKey}-${a.to}`} className="alert-row" onClick={() => setF({ ...f, who: full })}>
                  <span className="alert-mark"><IconAlert /></span>
                  <span className="grow">
                    <strong className="block">{name} apagou {a.count} arquivos em seguida</strong>
                    <span className="sub small block">{relativeTime(a.to)}. Ver o que foi apagado.</span>
                  </span>
                </button>
              );
            })}
          </motion.section>
        )}
      </AnimatePresence>

      <div className="activity-mode">
        <Tabs
          label="Como ver"
          items={[
            { id: "people" as const, label: "Por pessoa" },
            { id: "timeline" as const, label: "Cada mudança" },
          ]}
          value={mode}
          onChange={setMode}
          layoutId="activity-mode"
        />
        <Tabs label="Período" items={PERIODS} value={f.period} onChange={(period) => setF({ ...f, period })} layoutId="activity-period" />
        <label className="select">
          <span className="sr-only">Pasta</span>
          <select value={f.folder} onChange={(e) => setF({ ...f, folder: e.target.value })}>
            <option value="all">Todas as pastas</option>
            {overview.folders.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </label>
      </div>

      {mode === "people" ? (
        list === null ? (
          <p className="sub">Carregando…</p>
        ) : (
          <PeopleDigest
            list={scoped}
            devices={overview.devices}
            myName={me}
            former={former}
            recoverIn={recover}
            scope={`${{ today: "hoje", week: "últimos 7 dias", month: "últimos 30 dias", all: "todo o registro" }[f.period]}, ${f.folder === "all" ? "todas as pastas" : `pasta ${overview.folders.find((x) => x.id === f.folder)?.label ?? ""}`}`}
            onPick={(key) => {
              const full = key === "local" ? "local" : overview.devices.find((d) => d.id.startsWith(key))?.id ?? key;
              setF({ ...f, who: full, query: "" });
              setMode("timeline");
            }}
          />
        )
      ) : (
      <>
      <section className="activity-people" aria-label="Mudanças por computador">
        {who.map((w) => {
          const key = w.id === "local" ? "local" : w.id.slice(0, 7);
          const t = tally.get(key);
          const on = f.who === w.id;
          const count = t?.changes ?? 0;
          const summary =
            count === 0
              ? f.period === "all"
                ? "sem mudanças registradas"
                : "sem mudanças no período"
              : `${count} ${count === 1 ? "mudança" : "mudanças"}${t && t.deletions > 0 ? ` · ${t.deletions} apagada${t.deletions > 1 ? "s" : ""}` : ""}`;
          return (
            <button key={w.id} className={on ? "person on" : "person"} aria-pressed={on} onClick={() => setF({ ...f, who: on ? "all" : w.id })}>
              <strong className="ellipsis">{w.name}</strong>
              <span className="sub small">
                {summary}
                {t?.last ? ` · ${relativeTime(t.last)}` : ""}
              </span>
            </button>
          );
        })}
      </section>

      <section className="panel activity" aria-label="Mudanças nos arquivos">
        <div className="table-tools activity-tools">
          <label className="search">
            <IconSearch />
            <input value={f.query} onChange={(e) => setF({ ...f, query: e.target.value })} placeholder="Buscar arquivo" aria-label="Buscar arquivo" />
          </label>
        </div>

        {list === null ? (
          <p className="sub activity-note">Carregando…</p>
        ) : shown.length === 0 ? (
          <Empty
            icon={<IconPulse size={28} />}
            title={list.length === 0 ? "Nenhuma mudança registrada ainda" : "Nada nesse filtro"}
            text={list.length === 0 ? "Quando alguém mudar um arquivo numa pasta sincronizada, aparece aqui: quem, o quê e quando." : "Troque o período, a pasta ou o computador."}
          />
        ) : (
          <div className="activity-days">
            {groups.map((g) => (
              <div key={g.label} className="activity-day">
                <h3>{g.label}</h3>
                <ul className="activity-list">
                  <AnimatePresence initial={false}>
                    {runsOf(g.items).map(({ entry: e, count, from }) => (
                      <motion.li key={`${e.time}|${e.folderId}|${e.path}|${e.by ?? ""}|${e.action}`} layout="position" initial={m.initial} animate={m.animate} transition={springs.snappy}>
                        <span className="activity-time sub">{time(e.time)}</span>
                        <span className={e.by ? "who" : "who who-me"}>{whoName(e, overview.devices, me, former)}</span>
                        <span className={e.action === "deleted" ? "act deleted" : "act"}>{verb(e)}</span>
                        <span className="activity-path ellipsis" title={`${e.folderLabel}/${e.path}`}>
                          <span className="sub">{e.folderLabel} / </span>
                          {e.path}
                          {count > 1 && <span className="sub"> · {count} vezes desde {time(from)}</span>}
                        </span>
                        {e.action === "deleted" && recover?.(e.folderId) && (
                          <button className="inline-link activity-recover" onClick={() => onRecover?.(e.folderId, e.path)} aria-label={`Recuperar ${e.path}`}>Recuperar</button>
                        )}
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              </div>
            ))}
            {shown.length > 400 && <p className="sub activity-note">Mostrando as 400 mudanças mais recentes desse filtro.</p>}
          </div>
        )}
      </section>
      </>
      )}
      <p className="sub small activity-scope">
        O que aparece aqui: arquivos criados, alterados ou apagados dentro das pastas sincronizadas, registrados enquanto o TwinFolders está aberto neste computador.
        O que nunca aparece: a tela, sites, programas abertos, mensagens e qualquer arquivo fora dessas pastas. Cada pessoa do time é avisada disso no próprio app.
      </p>
    </>
  );
}

/** What was done through the app on this computer. */
function ActionLog() {
  const [list, setList] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    invoke<AuditEntry[]>("get_audit").then(setList).catch(() => setList([]));
  }, []);
  if (list === null) return <p className="sub">Carregando…</p>;
  if (list.length === 0) return <Empty icon={<IconPulse size={28} />} title="Nenhuma ação registrada" text="Aprovações, compartilhamentos, convites e desconexões feitos neste computador aparecem aqui." />;
  return (
    <section className="panel activity" aria-label="Ações neste computador">
      <ul className="activity-list audit-list">
        {list.slice(0, 500).map((e, i) => (
          <li key={`${e.at}-${i}`}>
            <span className="activity-time sub">{new Date(e.at * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
            <strong>{e.action}</strong>
            <span className="activity-path ellipsis sub" title={e.detail}>{e.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ActivityView({ overview, onRecover }: { overview: Overview; onRecover?: Recover }) {
  const [tab, setTab] = useState<"files" | "log">(() => savedTab);
  useEffect(() => {
    savedTab = tab;
  }, [tab]);
  const m = useSafeMotion(motionTokens.distance.xs);
  return (
    <div className="view">
      <header className="hero">
        <div className="grow">
          <h1>Atividade</h1>
          <p className="hero-sub">Quem mudou o quê, e quando, nas pastas sincronizadas.</p>
        </div>
        <Tabs
          label="Tipo de atividade"
          items={[
            { id: "files" as const, label: "Arquivos" },
            { id: "log" as const, label: "Ações neste computador" },
          ]}
          value={tab}
          onChange={setTab}
          layoutId="activity-tab"
        />
      </header>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={tab} className="view-stack" initial={m.initial} animate={m.animate} exit={m.exit} transition={{ duration: motionTokens.duration.fast }}>
          {tab === "files" ? <FileActivity overview={overview} onRecover={onRecover} /> : <ActionLog />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** Preferences: this computer's security checklist. */
export function SecurityChecklist() {
  const [checks, setChecks] = useState<SecurityCheck[] | null>(null);
  useEffect(() => {
    invoke<SecurityCheck[]>("get_security").then(setChecks).catch(() => setChecks([]));
  }, []);
  return (
    <div className="security">
      <strong>Segurança deste computador</strong>
      {checks === null ? (
        <p className="muted small">Conferindo…</p>
      ) : (
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.id} className={c.ok === true ? "check-ok" : c.ok === false ? "check-bad" : "check-unknown"}>
              <Mark kind={c.ok === true ? "ok" : c.ok === false ? "error" : "unknown"} />
              <span className="grow">
                <span className="block">{c.title}</span>
                <span className="muted small block">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
