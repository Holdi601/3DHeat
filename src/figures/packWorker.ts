/**
 * Pack figures (`figurepack.ts`: a local figure pack's figures and the model
 * packs' units) built off the page's thread: fetched, decoded and built here,
 * full, coarse and far, with their meshes, and handed over whole without a
 * copy. The page adopts them a few at a time (`packModels.ts`); built there, a
 * model took tens of milliseconds of the frame it arrived in, and sixty of
 * them arrived while a recording played.
 */

import { CATALOG, figurePackReady, installSessionPacks } from "./catalog";
import { loadPackFigures, packFigureData, packFigureLoaded, setSharedFigureSource } from "./figurepack";
import { buildMeshFine, finestDeferred } from "./meshfig";
import { sharedFigureBytes } from "./sharedFigure";
import { meshOf } from "./instances";
import type { Template } from "./kit";

export interface PackAsk {
  name: string;
  /** The figure's finest build alone (a full-detail model's, `Template.fine`), asked for when it is big on screen. */
  fine?: boolean;
}

/** Packs a session's host shared, installed here as on the page (`session/sharedPacks.ts`). */
export interface PackInstall {
  session: { models: import("./modelpack").ModelPackIndex | null; catalogs: import("./unitcatalog").UnitCatalogIndex | null };
}

/** A template without its coarse, far and finest builds (those come as their own). */
export type PlainTemplate = Omit<Template, "coarse" | "far" | "fine">;

export interface PackMesh {
  data: Float32Array;
  count: number;
}

export interface PackAnswer {
  name: string;
  /**
   * The figure's builds, each once: the full one first. Absent: the figure could not be had (no data, or it failed
   * to build); it stays the figure it stands in for.
   */
  lods?: PlainTemplate[];
  /** Each build's mesh, as `lods`. */
  meshes?: PackMesh[];
  /** Which of `lods` the coarse and far builds are (-1: the figure has none). */
  coarse?: number;
  far?: number;
  /** The figure has a finest build, asked for on its own (`PackAsk.fine`). */
  fine?: boolean;
  /** This answer is that finest build (to `PackAsk.fine`): `lods` and `meshes` hold it alone. */
  finest?: boolean;
  error?: string;
}

const ARRAYS = ["team", "fixed", "teamN", "fixedN", "teamJ", "fixedJ"] as const;

setSharedFigureSource(sharedFigureBytes);

/** Finest builds asked for, the latest first (the figure just come close). */
const fineQueue: string[] = [];
let fineRunning = false;

/**
 * One finest build at a time, each after what is already waiting (a figure asked for is built first: a model still
 * to come never waits behind a long queue of finest builds).
 */
function pumpFine(): void {
  if (fineRunning || !fineQueue.length) return;
  fineRunning = true;
  setTimeout(() => {
    const name = fineQueue.shift()!;
    void answer(name, true).finally(() => {
      fineRunning = false;
      pumpFine();
    });
  }, 0);
}

self.onmessage = async (e: MessageEvent<PackAsk | PackInstall>) => {
  if ("session" in e.data) {
    await installSessionPacks(e.data.session.models, e.data.session.catalogs);
    return;
  }
  if (e.data.fine) {
    if (!fineQueue.includes(e.data.name)) fineQueue.unshift(e.data.name);
    pumpFine();
    return;
  }
  await answer(e.data.name, false);
};

async function answer(name: string, fineAsk: boolean): Promise<void> {
  const post = (a: PackAnswer, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(a, transfer);
  await figurePackReady;
  await loadPackFigures([name]);
  const entry = CATALOG[name];
  if (!entry || !packFigureLoaded(name)) {
    post({ name, ...(fineAsk ? { finest: true } : {}) });
    return;
  }
  try {
    const data = packFigureData(name);
    const deferred = !!data && finestDeferred(data);
    // The finest build alone, from the figure's data (the rest of the figure is on the page already).
    const t = fineAsk ? (data && deferred ? buildMeshFine(data) : null) : entry.build();
    if (!t) {
      post({ name, finest: true });
      return;
    }
    const c = fineAsk ? null : (t.coarse?.() ?? null);
    const f = fineAsk ? null : (t.far?.() ?? null);
    const transfer = new Set<ArrayBuffer>();
    // Each array copied into its own buffer before it is handed over: a build may share its arrays with what it
    // keeps (a hybrid's built hull).
    const plain = (x: Template | null): PlainTemplate | null => {
      if (!x) return null;
      const { coarse: _c, far: _f, fine: _n, ...rest } = x;
      const out: PlainTemplate = { ...rest };
      for (const k of ARRAYS) {
        const a = out[k];
        if (!a) continue;
        // A finest build goes to the page for its mesh alone (it is drawn, never placed or read on the page's
        // thread): its arrays stay behind, a third of its tens of megabytes.
        const own = fineAsk ? a.slice(0, 0) : a.slice();
        transfer.add(own.buffer as ArrayBuffer);
        (out as Record<string, unknown>)[k] = own;
      }
      return out;
    };
    const mesh = (x: Template | null): PackMesh | null => {
      if (!x) return null;
      // Made for this build alone (`meshOf` keeps it with the template, which goes nowhere else).
      const m = meshOf(x);
      transfer.add(m.data.buffer as ArrayBuffer);
      return { data: m.data, count: m.count };
    };
    const lods = [t];
    const at = (x: Template | null) =>
      x ? (lods.includes(x) ? lods.indexOf(x) : lods.push(x) - 1) : -1;
    const coarse = at(c);
    const far = at(f);
    post(
      {
        name,
        lods: lods.map((x) => plain(x)!),
        meshes: lods.map((x) => mesh(x)!),
        coarse,
        far,
        ...(fineAsk ? { finest: true } : deferred && t.fine ? { fine: true } : {}),
      },
      [...transfer],
    );
  } catch (err) {
    post({ name, error: String(err), ...(fineAsk ? { finest: true } : {}) });
  }
}
