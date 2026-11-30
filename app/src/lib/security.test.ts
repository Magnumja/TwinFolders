import { describe, expect, it } from "vitest";
import type { DeviceView, SecurityCheck } from "../types";
import { localProtection, onlineSummary } from "./security";

const chk = (ok: boolean | null): SecurityCheck => ({ id: "x", ok, title: "", detail: "" });
const dev = (connected: boolean, paused = false): DeviceView => ({
  id: "d",
  name: "",
  connected,
  paused,
  address: "",
  lastSeen: null,
  inRate: 0,
  outRate: 0,
});

describe("security helpers", () => {
  it("summarizes this computer's protection", () => {
    expect(localProtection([])).toBe("unknown");
    expect(localProtection([chk(true), chk(true)])).toBe("ok");
    expect(localProtection([chk(true), chk(false)])).toBe("attention");
    expect(localProtection([chk(true), chk(null)])).toBe("unknown");
    expect(localProtection([chk(false), chk(null)])).toBe("attention");
  });

  it("counts computers online (connected, not paused)", () => {
    expect(onlineSummary([dev(true), dev(false), dev(true, true)])).toEqual({ online: 1, total: 3 });
    expect(onlineSummary([])).toEqual({ online: 0, total: 0 });
  });
});
