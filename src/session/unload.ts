/**
 * Putting things away: Unload the data, Unload the level, and New (both, then the load step, for another level and
 * other data). Each one also forgets what the next start would bring back (`workspaceKeep.ts`), so an unloaded
 * thing stays unloaded after a restart. The data are the match's rows and the hits the Vehicles tab loaded by itself
 * (vehicles', persons'): each has its memory of its own, and one button gives all of it back.
 *
 * In a session the host's room follows by itself (`room.ts` builds what members need from what is on screen); the
 * session's data is cleared too (an empty one, which every viewer reads as none), so members are no longer offered
 * the host's old data. What members loaded themselves stays theirs.
 */

import { create } from "zustand";
import { releasePersonHits, usePersonHits } from "../person/client";
import { useStore } from "../state/store";
import { releaseHits, useHitMass } from "../vehicle/mass/client";
import { useSharedHits } from "../vehicle/mass/sessionHits";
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

/** Whether the Vehicles tab holds hits this viewer loaded; a session's hits at a member's are the host's to put away. */
const ownHits = (loaded: boolean, shared: boolean): boolean =>
  loaded && (!shared || hosting());
export function hitsLoaded(): boolean {
  return (
    ownHits(!!useHitMass.getState().stats, !!useSharedHits.getState().pack) ||
    !!usePersonHits.getState().stats
  );
}
/** The same, for a panel. */
export function useHitsLoaded(): boolean {
  const hits = useHitMass((s) => !!s.stats);
  const persons = usePersonHits((s) => !!s.stats);
  const shared = useSharedHits((s) => !!s.pack);
  return ownHits(hits, shared) || persons;
}

/**
 * The map that stayed when the data went: it still takes memory, which the panel says while that map is there
 * (`WorkspaceActions`). Not held here, or it could never go.
 */
export const useMapLeft = create<{ map: WeakRef<object> | null }>(() => ({
  map: null,
}));

/** The data put away: nothing drawn, nothing kept to load back at the next start. */
export function unloadData(): void {
  if (useStore.getState().load.active) return;
  if (!useSharedHits.getState().pack || hosting()) {
    releaseHits();
    useSharedHits.setState({ pack: null, loading: null });
  }
  releasePersonHits();
  const { level } = useStore.getState();
  useMapLeft.setState({ map: level ? new WeakRef(level) : null });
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
