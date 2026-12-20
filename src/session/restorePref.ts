/**
 * Whether 3DHeat puts the last work back when it starts (the level, the data, the view and the session it was in,
 * `workspaceKeep.ts`): a setting under the gear, on by default (that is how it always worked). Off, every start is an
 * empty one; what is on screen is still kept while it runs, so switching it on again brings that back next time.
 *
 * Kept in this browser's storage (the app's window has its own).
 */

import { create } from "zustand";

const KEY = "heat3d.restoreOnStart";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function read(s: Storage | null = storage()): boolean {
  try {
    return s?.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export const useRestorePref = create<{ on: boolean }>(() => ({ on: read() }));

/** Whether the last level, data and session come back when 3DHeat starts (default yes). */
export function restoreOnStart(s: Storage | null = storage()): boolean {
  return read(s);
}

/** Sets it, for this and every later start. */
export function setRestoreOnStart(
  on: boolean,
  s: Storage | null = storage(),
): void {
  try {
    if (on) s?.removeItem(KEY);
    else s?.setItem(KEY, "0");
  } catch {
    /* not kept: this start only */
  }
  useRestorePref.setState({ on });
}
