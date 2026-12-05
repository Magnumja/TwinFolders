// What this computer is, for words that only hold here ("neste Mac") and for
// naming its file manager. Read lazily so tests and SSR without navigator work.
const ua = () => (typeof navigator === "undefined" ? "" : navigator.userAgent);

export const ON_WINDOWS = ua().includes("Windows");
export const FILE_MANAGER = ON_WINDOWS ? "Explorer" : "Finder";

/** "neste PC" / "neste Mac", from the profile's os when known, else from the browser. */
export function hereFor(os?: string | null): string {
  if (os === "windows") return "neste PC";
  if (os === "macos") return "neste Mac";
  const u = ua();
  return u.includes("Windows") ? "neste PC" : u.includes("Mac") ? "neste Mac" : "neste computador";
}
