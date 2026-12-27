import type { FolderView, View } from "../types";

/** What the screens can ask the app to do. */
export interface Actions {
  refresh: () => Promise<void>;
  refreshConflicts: () => Promise<void>;
  add: () => void;
  ignores: (f: FolderView) => void;
  versions: (f: FolderView) => void;
  /** "Recuperar arquivo…", already searching for `query` when given. */
  recover: (folderId: string, query?: string) => void;
  problem: (f: FolderView) => void;
  share: (f: FolderView) => void;
  go: (v: View) => void;
}
