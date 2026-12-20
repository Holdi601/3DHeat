/**
 * Putting things away: Unload the data, Unload the level, and New (both, then the load step, for another level and
 * other data). Each one also forgets what the next start would bring back (`workspaceKeep.ts`), so an unloaded
 * thing stays unloaded after a restart.
 *
 * In a session the host's room follows by itself (`room.ts` builds what members need from what is on screen); the
 * session's data is cleared too (an empty one, which every viewer reads as none), so members are no longer offered
 * the host's old data. What members loaded themselves stays theirs.
 */

import { useStore } from "../state/store";
import { noteDataFiles } from "./dataRefs";
import { clearLevelRequest } from "./levelRequest";
import { useSessionStore } from "./store";
import { forgetWorkspace, keepNow, useRestored } from "./workspaceKeep";

/** Whether this viewer is the host of a session it is in (its data is the session's). */
function hosting(): boolean {
  const s = useSessionStore.getState();
  return (
    s.role === "host" && (s.state === "joined" || s.state === "reconnecting")
  );
}

/** The session's data cleared (the host's): an empty one, read as none (`client.ts`, `info`). */
async function clearSessionData(): Promise<void> {
  if (!hosting() || !useSessionStore.getState().info?.dataset) return;
  const { session } = await import("./client");
  session.dataset({ name: "", hash: "", size: 0, published: false });
}

/** The data put away: nothing drawn, nothing kept to load back at the next start. */
export function unloadData(): void {
  if (useStore.getState().load.active) return;
  useStore.getState().setDataset(null);
  // Its files forgotten too: the kept workspace names none, the app keeps no paths, a browser no handles.
  noteDataFiles([], []);
  void clearSessionData().catch(() => {});
  useRestored.setState({ what: null });
  keepNow();
}

/** The level put away (the map or model under the data); nothing asked for by name any more either. */
export function unloadLevel(): void {
  useStore.getState().setLevel(null);
  clearLevelRequest();
  useRestored.setState({ what: null });
  keepNow();
}

/**
 * New: data and level put away and nothing kept, then the load step shown (the side panel on Open files and the
 * levels), for another level and other data. The board and the notes stay: they are the session's, not the data's.
 */
export async function startNew(): Promise<void> {
  unloadData();
  unloadLevel();
  forgetWorkspace();
  const { showLoadGroup } = await import("../ui/panels/OpenData");
  showLoadGroup();
}

/** Start empty (right after the last work came back at the start): the same as New. */
export function startEmpty(): Promise<void> {
  return startNew();
}
