/**
 * The board's movement maps and the question asked of them ("Fastest way"):
 * maps loaded by level (with a level from the levels folder, or picked), where
 * from, where to, which class of gun, and the answer with its picture.
 *
 * The times over the whole map are worked out off the main thread
 * (`move.worker.ts`) when the start or the class changes; moving the target
 * only reads them.
 */

import { create } from "zustand";
import { isMoveMapFile, parseMoveMap, type MoveMap } from "./format";
import {
  answer,
  profileFor,
  type MoveAnswer,
  type MoveFrom,
  type Point,
} from "./query";
import { buildMoveOverlay, type MoveOverlay } from "./overlay";
import type { MoveField } from "./route";
import type { MoveRequest, MoveReply } from "./move.worker";

export function moveMapKey(game: string, level: string): string {
  return `${(game || "_").toLowerCase()}/${level.toLowerCase()}`;
}

export interface MoveState {
  maps: Record<string, MoveMap>;
  status: "idle" | "loading" | "working" | "error";
  message: string;
  /** The level the question is asked on (its key), set by the board from the loaded level. */
  level: string | null;
  from: MoveFrom;
  to: Point | null;
  /** Clicks on the board go to this question (where to, or where from) instead of the board's tool. */
  picking: boolean;
  /** The next click sets the start, not the target. */
  pickingFrom: boolean;
  cls: string;
  /** Run with the knife out (the fastest anyone runs), not the class's gun in hand. */
  knife: boolean;
  field: MoveField | null;
  answer: MoveAnswer | null;
  overlay: MoveOverlay | null;
  loadFiles: (files: File[]) => Promise<number>;
  addMap: (m: MoveMap) => void;
  setLevel: (key: string | null) => void;
  setFrom: (from: MoveFrom) => void;
  pickFrom: () => void;
  setPicking: (on: boolean) => void;
  setClass: (cls: string) => void;
  setKnife: (on: boolean) => void;
  click: (p: Point) => void;
  clear: () => void;
}

let worker: Worker | null = null;
let asked = 0;

/** The map the question is asked on: the level's own, else the only one loaded. */
export function currentMap(
  s: Pick<MoveState, "maps" | "level">,
): MoveMap | null {
  if (s.level && s.maps[s.level]) return s.maps[s.level];
  if (s.level) {
    const name = s.level.split("/").pop();
    const hit = Object.entries(s.maps).filter(
      ([k]) => k.split("/").pop() === name,
    );
    if (hit.length === 1) return hit[0][1];
  }
  const all = Object.values(s.maps);
  return all.length === 1 ? all[0] : null;
}

function post(m: MoveRequest, transfer: Transferable[] = []): void {
  if (!worker) {
    worker = new Worker(new URL("./move.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e: MessageEvent<MoveReply>) => {
      const d = e.data;
      if (d.id !== asked) return; // a later question replaced it
      if (d.type === "error") {
        useMoveMap.setState({ status: "error", message: d.message });
        return;
      }
      useMoveMap.setState({ field: d.field, status: "idle", message: "" });
      refresh();
    };
  }
  worker.postMessage(m, transfer);
}

/** Works out the field for the current start and class (in the worker). */
function recompute(): void {
  const s = useMoveMap.getState();
  const m = currentMap(s);
  if (!m) {
    useMoveMap.setState({ field: null, answer: null, overlay: null });
    return;
  }
  asked++;
  useMoveMap.setState({ status: "working" });
  post({
    type: "field",
    id: asked,
    key: `${m.head.game}/${m.head.level}`,
    from: s.from,
    profile: profileFor(m, s.cls, s.knife),
  });
}

/** The answer and the picture for the current target, from the field already there. */
function refresh(): void {
  const s = useMoveMap.getState();
  const m = currentMap(s);
  if (!m || !s.field) return;
  const a = s.to ? answer(m, s.field, s.from, s.to, s.cls) : null;
  useMoveMap.setState({
    answer: a,
    overlay: buildMoveOverlay(m, s.field, a?.path ?? []),
  });
}

/** Sends a map to the worker once (it keeps its own copy). */
const sent = new WeakSet<MoveMap>();
function share(m: MoveMap): void {
  if (sent.has(m)) return;
  sent.add(m);
  post({ type: "map", key: `${m.head.game}/${m.head.level}`, map: m });
}

export const useMoveMap = create<MoveState>((set, get) => ({
  maps: {},
  status: "idle",
  message: "",
  level: null,
  from: { kind: "spawn", origin: 0 },
  to: null,
  picking: false,
  pickingFrom: false,
  cls: "all",
  knife: true,
  field: null,
  answer: null,
  overlay: null,
  loadFiles: async (files) => {
    let n = 0;
    for (const f of files.filter((x) => isMoveMapFile(x.name))) {
      set({ status: "loading", message: f.name });
      try {
        get().addMap(await parseMoveMap(await f.arrayBuffer()));
        n++;
        set({ status: "idle", message: "" });
      } catch (e) {
        set({ status: "error", message: `${f.name}: ${(e as Error).message}` });
      }
    }
    return n;
  },
  addMap: (m) => {
    set({
      maps: { ...get().maps, [moveMapKey(m.head.game, m.head.level)]: m },
    });
    share(m);
    if (currentMap(get()) === m) recompute();
  },
  setLevel: (key) => {
    if (key === get().level) return;
    set({ level: key, field: null, answer: null, overlay: null, to: null });
    const m = currentMap(get());
    if (m) {
      share(m);
      recompute();
    }
  },
  setFrom: (from) => {
    set({ from, pickingFrom: false });
    recompute();
  },
  pickFrom: () => set({ pickingFrom: true, picking: true }),
  setPicking: (on) =>
    set({ picking: on, ...(on ? {} : { pickingFrom: false }) }),
  setClass: (cls) => {
    set({ cls });
    recompute();
  },
  setKnife: (knife) => {
    set({ knife });
    recompute();
  },
  click: (p) => {
    if (get().pickingFrom) {
      get().setFrom({ kind: "spot", point: p });
      return;
    }
    set({ to: p });
    refresh();
  },
  clear: () =>
    set({
      to: null,
      answer: null,
      overlay:
        get().field && currentMap(get())
          ? buildMoveOverlay(currentMap(get())!, get().field!, [])
          : null,
    }),
}));

/** Reads a level's movement map from the levels folder (by `get`, the folder's file reader); quiet when it fails. */
export async function loadMoveMapOf(
  path: string,
  level: string,
  get: (path: string) => Promise<Blob | null>,
): Promise<void> {
  try {
    const blob = await get(path);
    if (blob)
      await useMoveMap
        .getState()
        .loadFiles([new File([blob], `${level}.movemap.bin`)]);
  } catch {
    // A map that cannot be read leaves "Fastest way" without one, as before; the panel offers to pick it.
  }
}
