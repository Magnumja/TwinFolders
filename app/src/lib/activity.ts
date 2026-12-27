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

/** Short ID -> name of computers that were disconnected (get_former_devices). */
export type Former = Record<string, string>;

/** Name for a who-key ("local" or a short `by`). */
export function nameOf(whoKey: string, devices: DeviceView[], myName: string, former: Former = {}): string {
  if (whoKey === "local") return myName || "Este computador";
  return devices.find((d) => d.id.startsWith(whoKey))?.name || (former[whoKey] ? `${former[whoKey]} (desconectado)` : whoKey);
}

export function whoName(e: ActivityEntry, devices: DeviceView[], myName: string, former?: Former): string {
  return nameOf(e.by ?? "local", devices, myName, former);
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

// ---------------------------------------------------------------------------
// "Por pessoa": what each computer worked on, in plain words.

const DAY = 86_400_000;
const ms = (iso: string) => new Date(iso).getTime();
const midnight = (t: number) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** "Hoje", "Ontem" or "3 de dezembro". */
export function dayLabel(dayStart: number, now = new Date()): string {
  const today = midnight(now.getTime());
  if (dayStart === today) return "Hoje";
  if (dayStart === today - DAY) return "Ontem";
  return new Date(dayStart).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });
}

/** A stretch of work: changes no more than `gapMs` apart. */
export interface WorkBlock {
  from: number;
  to: number;
  count: number;
}

/** Splits times (any order) into work blocks, oldest first. */
export function workBlocks(times: number[], gapMs = 60 * 60_000): WorkBlock[] {
  const asc = [...times].sort((a, b) => a - b);
  const out: WorkBlock[] = [];
  for (const t of asc) {
    const last = out[out.length - 1];
    if (last && t - last.to <= gapMs) {
      last.to = t;
      last.count += 1;
    } else out.push({ from: t, to: t, count: 1 });
  }
  return out;
}

export interface DayWork {
  /** Local midnight, ms. */
  day: number;
  label: string;
  count: number;
  blocks: WorkBlock[];
}

/** One file and what happened to it in the period. */
export interface FileWork {
  folderId: string;
  folderLabel: string;
  path: string;
  count: number;
  /** The latest thing done to it was a deletion. */
  deleted: boolean;
  last: string;
}

export interface PersonDigest {
  whoKey: string;
  changes: number;
  files: number;
  folders: number;
  deletions: number;
  last?: string;
  /** Newest day first. */
  days: DayWork[];
  /** Most worked-on files first (then most recent). */
  worked: FileWork[];
}

/** Everything one computer ("local" or a short `by`) did in `list`. */
export function digest(list: ActivityEntry[], whoKey: string, now = new Date()): PersonDigest {
  const mine = list.filter((e) => (e.by ?? "local") === whoKey);
  const files = new Map<string, FileWork>();
  const byDay = new Map<number, number[]>();
  const folders = new Set<string>();
  let deletions = 0;
  let last: string | undefined;
  for (const e of mine) {
    const t = ms(e.time);
    if (!last || t > ms(last)) last = e.time;
    if (e.action === "deleted") deletions += 1;
    folders.add(e.folderId);
    const d = midnight(t);
    byDay.set(d, [...(byDay.get(d) ?? []), t]);
    const k = `${e.folderId}\u0000${e.path}`;
    const f = files.get(k);
    if (!f) files.set(k, { folderId: e.folderId, folderLabel: e.folderLabel, path: e.path, count: 1, deleted: e.action === "deleted", last: e.time });
    else {
      f.count += 1;
      if (t > ms(f.last)) {
        f.last = e.time;
        f.deleted = e.action === "deleted";
      }
    }
  }
  const days = [...byDay.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, ts]) => ({ day, label: dayLabel(day, now), count: ts.length, blocks: workBlocks(ts) }));
  const worked = [...files.values()].sort((a, b) => b.count - a.count || ms(b.last) - ms(a.last));
  return { whoKey, changes: mine.length, files: files.size, folders: folders.size, deletions, last, days, worked };
}

const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
const hm = (t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

/** "Mexeu em 7 arquivos de 2 pastas (14 mudanças, 1 apagado)." */
export function digestSentence(d: PersonDigest): string {
  if (d.changes === 0) return "Não mexeu em nenhum arquivo das pastas sincronizadas nesse período.";
  const extra = d.deletions > 0 ? `, ${n(d.deletions, "apagado", "apagados")}` : "";
  return `Mexeu em ${n(d.files, "arquivo", "arquivos")} de ${n(d.folders, "pasta", "pastas")} (${n(d.changes, "mudança", "mudanças")}${extra}).`;
}

/** "das 09:12 às 11:30 e das 14:00 às 17:40" / "às 09:12" / "entre 08:00 e 19:10, em 5 períodos". */
export function blocksSentence(blocks: WorkBlock[]): string {
  if (blocks.length > 3) return `entre ${hm(blocks[0].from)} e ${hm(blocks[blocks.length - 1].to)}, em ${blocks.length} períodos`;
  const parts = blocks.map((b) => (b.to - b.from < 60_000 ? `às ${hm(b.from)}` : `das ${hm(b.from)} às ${hm(b.to)}`));
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} e ${parts[parts.length - 1]}`;
}

/** "salvou 5 vezes" / "apagou" / "mexeu 1 vez". */
export function fileWorkText(f: FileWork): string {
  if (f.deleted) return f.count > 1 ? `mexeu ${f.count} vezes e apagou` : "apagou";
  return f.count === 1 ? "alterou 1 vez" : `alterou ${f.count} vezes`;
}

/** Consecutive saves of one file by one computer within `windowMs`, as one row. */
export interface Run {
  entry: ActivityEntry;
  count: number;
  /** ISO of the oldest entry in the run. */
  from: string;
}

/** Collapses a newest-first list: "alterou Contrato.docx (5 vezes, 14:02–14:40)". */
export function collapseRuns(list: ActivityEntry[], windowMs = 15 * 60_000): Run[] {
  const out: Run[] = [];
  for (const e of list) {
    const last = out[out.length - 1];
    const same =
      last &&
      last.entry.path === e.path &&
      last.entry.folderId === e.folderId &&
      (last.entry.by ?? "") === (e.by ?? "") &&
      last.entry.action === e.action &&
      ms(last.from) - ms(e.time) <= windowMs &&
      midnight(ms(last.from)) === midnight(ms(e.time));
    if (same) {
      last.count += 1;
      last.from = e.time;
    } else out.push({ entry: e, count: 1, from: e.time });
  }
  return out;
}

/**
 * Plain text of "Por pessoa", to paste in an e-mail or keep: one block per
 * computer with the sentence, the days and the files touched most.
 */
export function digestReport(people: { name: string; d: PersonDigest }[], scope: string): string {
  const busy = people.filter((p) => p.d.changes > 0);
  const quiet = people.filter((p) => p.d.changes === 0).map((p) => p.name);
  const lines = [`Atividade nas pastas sincronizadas: ${scope}`, ""];
  for (const { name, d } of busy) {
    lines.push(`${name}: ${digestSentence(d)}`);
    for (const day of d.days.slice(0, 7)) lines.push(`  ${day.label}: ${blocksSentence(day.blocks)} (${n(day.count, "mudança", "mudanças")})`);
    const top = d.worked.slice(0, 5).map((f) => `${f.path} (${fileWorkText(f)})`);
    if (top.length) lines.push(`  Em que mais mexeu: ${top.join("; ")}`);
    lines.push("");
  }
  if (quiet.length) lines.push(`Sem mudanças: ${quiet.join(", ")}.`, "");
  lines.push("Só mudanças em arquivos das pastas sincronizadas. A tela, sites, programas e o resto de cada computador nunca são vistos.");
  return lines.join("\n");
}
