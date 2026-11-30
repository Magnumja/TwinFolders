import type { ActivityEntry, DeviceView } from "../types";

export type Period = "today" | "week" | "month" | "all";
export const PERIODS: { id: Period; label: string }[] = [
  { id: "today", label: "Hoje" },
  { id: "week", label: "7 dias" },
  { id: "month", label: "30 dias" },
  { id: "all", label: "Tudo" },
];

/** "local" or a device ID; matches an entry's short `by`. */
export interface ActivityFilter {
  who: "all" | "local" | string;
  folder: "all" | string;
  period: Period;
  query: string;
}

/** Name for a who-key ("local" or a short `by`). */
export function nameOf(whoKey: string, devices: DeviceView[], myName: string): string {
  if (whoKey === "local") return myName || "Este computador";
  return devices.find((d) => d.id.startsWith(whoKey))?.name || whoKey;
}

export function whoName(e: ActivityEntry, devices: DeviceView[], myName: string): string {
  return nameOf(e.by ?? "local", devices, myName);
}

/** Syncthing reports a new file as "modified" too, so both read as a change. */
export function verb(e: ActivityEntry): string {
  if (e.action === "deleted") return "apagou";
  if (e.kind === "dir" && e.action === "added") return "criou a pasta";
  return "alterou";
}

function since(period: Period, now: Date): number {
  if (period === "all") return 0;
  if (period === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return now.getTime() - (period === "week" ? 7 : 30) * 86_400_000;
}

export function filterActivity(list: ActivityEntry[], f: ActivityFilter, now = new Date()): ActivityEntry[] {
  const from = since(f.period, now);
  const q = f.query.trim().toLowerCase();
  return list.filter((e) => {
    if (f.who === "local" ? !!e.by : f.who !== "all" && !(e.by && f.who.startsWith(e.by))) return false;
    if (f.folder !== "all" && e.folderId !== f.folder) return false;
    if (from && new Date(e.time).getTime() < from) return false;
    return !q || e.path.toLowerCase().includes(q) || e.folderLabel.toLowerCase().includes(q);
  });
}

/** Groups (already newest-first) entries into Hoje / Ontem / dd de mês. */
export function groupByDay(list: ActivityEntry[], now = new Date()): { label: string; items: ActivityEntry[] }[] {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(now);
  const groups: { label: string; items: ActivityEntry[] }[] = [];
  for (const e of list) {
    const d = day(new Date(e.time));
    const label =
      d === today ? "Hoje" : d === today - 86_400_000 ? "Ontem" : new Date(d).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(e);
    else groups.push({ label, items: [e] });
  }
  return groups;
}

/** Latest change per computer ("local" for this one). */
export function lastByWho(list: ActivityEntry[]): Map<string, ActivityEntry> {
  const m = new Map<string, ActivityEntry>();
  for (const e of list) {
    const k = e.by ?? "local";
    if (!m.has(k)) m.set(k, e);
  }
  return m;
}

/** How much a computer changed, over a (already filtered) list. */
export interface WhoTally {
  changes: number;
  deletions: number;
  /** ISO of the most recent change, if any. */
  last?: string;
}

/** Per-computer tallies. Key is "local" (this computer) or a short `by`. */
export function summarize(list: ActivityEntry[]): Map<string, WhoTally> {
  const m = new Map<string, WhoTally>();
  for (const e of list) {
    const k = e.by ?? "local";
    const t = m.get(k) ?? { changes: 0, deletions: 0 };
    t.changes += 1;
    if (e.action === "deleted") t.deletions += 1;
    if (!t.last || new Date(e.time).getTime() > new Date(t.last).getTime()) t.last = e.time;
    m.set(k, t);
  }
  return m;
}

/** A run of rapid deletions by one computer — worth flagging. */
export interface DeletionBurst {
  /** "local" or a short `by`. */
  whoKey: string;
  count: number;
  /** ISO of the first deletion in the run. */
  from: string;
  /** ISO of the last deletion in the run. */
  to: string;
}

/**
 * Bursts of deletions by a single computer: a run of at least `threshold`
 * deletions where each is within `gapMs` of the previous one. A sudden
 * mass-delete (select-all → delete) lands as events seconds apart, so this
 * catches it without flagging the odd cleanup. Newest run first.
 */
export function deletionBursts(
  list: ActivityEntry[],
  opts: { gapMs?: number; threshold?: number } = {},
): DeletionBurst[] {
  const gapMs = opts.gapMs ?? 2 * 60_000;
  const threshold = opts.threshold ?? 10;
  const byWho = new Map<string, ActivityEntry[]>();
  for (const e of list) {
    if (e.action !== "deleted") continue;
    const k = e.by ?? "local";
    const arr = byWho.get(k);
    if (arr) arr.push(e);
    else byWho.set(k, [e]);
  }
  const bursts: DeletionBurst[] = [];
  for (const [whoKey, dels] of byWho) {
    const asc = [...dels].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
    let i = 0;
    while (i < asc.length) {
      let end = i;
      while (
        end + 1 < asc.length &&
        new Date(asc[end + 1].time).getTime() - new Date(asc[end].time).getTime() <= gapMs
      ) {
        end++;
      }
      if (end - i + 1 >= threshold) {
        bursts.push({ whoKey, count: end - i + 1, from: asc[i].time, to: asc[end].time });
      }
      i = end + 1;
    }
  }
  return bursts.sort((a, b) => new Date(b.to).getTime() - new Date(a.to).getTime());
}
