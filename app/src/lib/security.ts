import type { SecurityCheck } from "../types";

/** This computer: safe, needs attention, or not fully known. */
export type Protection = "ok" | "attention" | "unknown";

/** Overall protection from this computer's checklist. */
export function localProtection(checks: SecurityCheck[]): Protection {
  if (checks.length === 0) return "unknown";
  if (checks.some((c) => c.ok === false)) return "attention";
  if (checks.every((c) => c.ok === true)) return "ok";
  return "unknown";
}
