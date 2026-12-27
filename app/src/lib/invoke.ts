import { invoke as tauri, type InvokeArgs } from "@tauri-apps/api/core";

/** How the backend marks a command refused because this computer is locked. */
const BLOCKED = /^(Error: )?\[bloqueado\]\s*/;

let askPassword: (() => Promise<boolean>) | null = null;

/** The shell says how to ask for the owner's password (Lock.tsx). */
export function onBlocked(ask: () => Promise<boolean>) {
  askPassword = ask;
  return () => {
    if (askPassword === ask) askPassword = null;
  };
}

/**
 * Every call to the backend goes through here. Buttons already ask for the
 * password first (`guard`); this covers the lock closing in the middle, e.g.
 * while a form was being filled: ask, then repeat the refused command, which
 * did nothing. The "[bloqueado]" mark never reaches the screen.
 */
export async function invoke<T>(...call: [cmd: string, args?: InvokeArgs]): Promise<T> {
  try {
    return await tauri<T>(...call);
  } catch (e) {
    if (!BLOCKED.test(String(e))) throw e;
    const refused = String(e).replace(BLOCKED, "") || "Este computador é protegido pela central.";
    if (!askPassword || !(await askPassword())) throw refused;
    return tauri<T>(...call).catch((again) => {
      throw BLOCKED.test(String(again)) ? refused : again;
    });
  }
}
