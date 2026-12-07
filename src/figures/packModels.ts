/**
 * Pack figures on the page's thread: asked of a worker (`packWorker.ts`),
 * which fetches, decodes and builds each, and adopted here once all of its
 * meshes are on the GPU (`residency.ts`). Until then a unit keeps the figure
 * its model stands in for; then it changes to the model in one frame. Nothing
 * of a model is fetched, decoded, built or uploaded whole in a frame here: a
 * recording whose sixty models arrived while it played held a frame each
 * time one did.
 *
 * Installed by the engine (`installPackModels`); without it (tests, tools,
 * workers) `figurepack.ts` builds pack figures where it is asked, as before.
 */

import { packFigureArrived, setPackTemplateSource } from "./figurepack";
import { adoptMesh, type FigureMesh } from "./instances";
import type { Template } from "./kit";
import type { PackAnswer } from "./packWorker";
import { afterPlaybackStart, makeResident } from "./residency";

let worker: Worker | null = null;
const adopted = new Map<string, Template>();
const asked = new Map<string, Promise<void>>();
const answers = new Map<string, () => void>();
/** Figures asked for and not drawn yet: fetched, built or put on the GPU (`packModelsStatus`). */
const pending = new Set<string>();
/** Figures whose fetch failed on its way and is being tried again (`PackAnswer.retrying`): still loading. */
const retrying = new Set<string>();
/** Figures the worker could not have (no readable model, or it failed to build): drawn as their stand-ins. */
const failed = new Set<string>();
const listeners = new Set<() => void>();
let stateStamp = 0;
const changed = (): void => {
  stateStamp++;
  for (const f of listeners) f();
};

/** Calls `f` whenever pack figures are asked for, arrive, are tried again or fail (`packModelsStatus`); returns the undo. */
export function onPackModelsChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Changes whenever `packModelsStatus` may have (for `useSyncExternalStore`). */
export function packModelsStamp(): number {
  return stateStamp;
}

/** A game model the GPU tracks' model worker could not have (`render/gpuTracks/store.ts`): drawn as its stand-in. */
export function noteStandIn(name: string): void {
  if (failed.has(name)) return;
  console.warn(`pack figure ${name}: could not be loaded, drawn as a simple figure`);
  failed.add(name);
  changed();
}

/**
 * The game models asked for and not drawn yet, honestly: `loading` still on their way (fetched, built or uploaded,
 * `retrying` of them after a failed fetch) and `failed` that could not be had and stay their stand-ins.
 */
export function packModelsStatus(): { loading: number; retrying: number; failed: number } {
  return { loading: pending.size, retrying: retrying.size, failed: failed.size };
}

/**
 * Full-detail models' finest builds (`Template.fine`), asked of the worker when a figure is big on screen and kept
 * while drawn: one is tens of megabytes, so those not drawn for a while go once they hold more than `FINE_BYTES`
 * together (their GPU copy goes on its own, `render/webgpu/figures.ts`), and come back when asked for again.
 */
const FINE_BYTES = 768e6;
/** How long a finest build not drawn is kept at least, ms. */
const FINE_IDLE_MS = 3000;
const fines = new Map<string, { t: Template; bytes: number; used: number }>();
/** Finest builds asked of the worker and not whole on the GPU yet. */
const fineAsked = new Set<string>();
/** Figures whose finest build could not be had: not asked for again this visit. */
const fineFailed = new Set<string>();
let fineBytes = 0;

const templateBytes = (t: Template, mesh: FigureMesh): number =>
  mesh.data.byteLength + [t.team, t.fixed, t.teamN, t.fixedN, t.teamJ, t.fixedJ, t.fixedX].reduce((s, a) => s + (a?.byteLength ?? 0), 0);

/** A figure's finest build when it is here (and on the GPU); else null, and it is asked for. */
function fineOf(name: string): Template | null {
  const f = fines.get(name);
  const now = performance.now();
  if (f) {
    f.used = now;
    return f.t;
  }
  if (worker && !fineAsked.has(name) && !fineFailed.has(name)) {
    // The worker builds it once no figure is waiting (`packWorker.ts`).
    fineAsked.add(name);
    worker.postMessage({ name, fine: true });
  }
  return null;
}

function keepFine(name: string, t: Template, mesh: FigureMesh): void {
  const now = performance.now();
  const bytes = templateBytes(t, mesh);
  const had = fines.get(name);
  if (had) fineBytes -= had.bytes;
  fines.set(name, { t, bytes, used: now });
  fineBytes += bytes;
  // Over the budget: those drawn longest ago go first, never one drawn in the last few seconds.
  if (fineBytes <= FINE_BYTES) return;
  for (const [n, x] of [...fines].sort((a, b) => a[1].used - b[1].used)) {
    if (fineBytes <= FINE_BYTES || now - x.used < FINE_IDLE_MS) break;
    fines.delete(n);
    fineBytes -= x.bytes;
  }
}

function adoptFine(a: PackAnswer): void {
  const x = a.lods?.[0];
  const m = a.meshes?.[0];
  if (!x || !m) {
    fineAsked.delete(a.name);
    if (a.error) console.warn(`pack figure ${a.name} (full detail): ${a.error}`);
    fineFailed.add(a.name);
    return;
  }
  const t: Template = { ...x };
  // The figure's own bounds, so sizing and picking stay the same whichever build is drawn.
  const base = adopted.get(a.name);
  if (base) {
    t.min = base.min;
    t.max = base.max;
  }
  const mesh = adoptMesh(t, m.data, m.count);
  // Drawn from the frame it is whole on the GPU; until then the figure's second build stands in. It counts as asked
  // for until then: its upload takes seconds, and asked again each frame meanwhile, the worker built it over and
  // over and each copy queued hundreds of megabytes more for the GPU.
  makeResident([mesh], () => {
    fineAsked.delete(a.name);
    keepFine(a.name, t, mesh);
  });
}

/**
 * Figures built for the page by a worker of their own (`PackAsk.built`): the catalogue's figures, and what a pack
 * figure stands in as until its model is here. A vehicle's build and its coarse build are tens of milliseconds, and a
 * jump in time brings a dozen kinds on screen at once: built on the page they held its frames. Kept by kind once all
 * of a figure's meshes are on the GPU (`residency.ts`); until then its unit is drawn as its box or symbol.
 */
let builder: Worker | null = null;
/** Built figures here, with their meshes; `resident` once those are on the GPU. */
const built = new Map<string, { t: Template; meshes: FigureMesh[]; resident: boolean }>();
/** Kinds asked of the builder and not here yet. */
const building = new Set<string>();
/** Kinds asked to be built ahead of their first draw (kept in the worker until drawn). */
const ahead = new Set<string>();
/** Kinds the builder could not build, or whose finest build only the page makes: built on the page as before. */
const buildHere = new Set<string>();

function adoptBuilt(a: PackAnswer): void {
  building.delete(a.name);
  if (!a.lods?.length || !a.meshes || a.meshes.length !== a.lods.length || a.fineHere) {
    if (a.error) console.warn(`figure ${a.name}: ${a.error}`);
    buildHere.add(a.name);
    return;
  }
  const lods: Template[] = a.lods.map((x) => ({ ...x }));
  const meshes: FigureMesh[] = lods.map((t, i) => adoptMesh(t, a.meshes![i].data, a.meshes![i].count));
  const full = lods[0];
  const coarse = a.coarse !== undefined && a.coarse >= 0 ? lods[a.coarse] : undefined;
  const far = a.far !== undefined && a.far >= 0 ? lods[a.far] : undefined;
  if (coarse) full.coarse = () => coarse;
  if (far) full.far = () => far;
  // Asked for by a unit to draw (figures built ahead stay in the worker): on the GPU a slice a frame
  // (`residency.ts`), then drawn from the next frame on.
  const b = { t: full, meshes, resident: false };
  built.set(a.name, b);
  makeResident(meshes, () => (b.resident = true));
}

/**
 * A figure built off the page's thread, as `CATALOG[kind].build()` (or, for a pack figure whose model is not here,
 * its stand-in) would build it here: the template once it is built and its meshes are on the GPU; null while it is
 * on its way (asked for now); undefined where the page builds it itself (no worker, or a figure the worker cannot
 * build whole). `draw` false: only built ahead (`FigureReplay.warm`) and kept in the worker until a unit draws it.
 */
export function builtFigure(kind: string, draw = true): Template | null | undefined {
  const b = built.get(kind);
  if (b) return b.resident ? b.t : null;
  if (!builder || buildHere.has(kind)) return undefined;
  if (!draw) {
    // Built ahead and kept in the worker; asked for whole once a unit draws it.
    if (!ahead.has(kind)) {
      ahead.add(kind);
      builder.postMessage({ name: kind, built: true, ahead: true });
    }
    return null;
  }
  if (!building.has(kind)) {
    building.add(kind);
    builder.postMessage({ name: kind, built: true });
  }
  return null;
}

/** The figures built for the page (`builtFigure`): how many are here, on the GPU, on their way, and their megabytes (for probes). */
export function builtFiguresState(): { here: number; resident: number; building: number; mb: number } {
  let bytes = 0;
  let resident = 0;
  for (const b of built.values()) {
    if (b.resident) resident++;
    for (const m of b.meshes) bytes += m.data.byteLength;
  }
  return { here: built.size, resident, building: building.size, mb: Math.round(bytes / 1e6) };
}

function adopt(a: PackAnswer): void {
  if (a.built) {
    adoptBuilt(a);
    return;
  }
  if (a.retrying !== undefined) {
    // Not an answer: tried again in the worker, and the figure counts as still loading meanwhile.
    if (a.retrying === 1) console.info(`pack figure ${a.name}: fetch failed, trying again`);
    if (!retrying.has(a.name)) {
      retrying.add(a.name);
      changed();
    }
    return;
  }
  if (a.finest) {
    adoptFine(a);
    return;
  }
  retrying.delete(a.name);
  const done = answers.get(a.name);
  answers.delete(a.name);
  if (!a.lods?.length || !a.meshes || a.meshes.length !== a.lods.length) {
    if (a.error) console.warn(`pack figure ${a.name}: ${a.error}`);
    // Nothing to draw it as but its stand-in (no model, or none for this name): counted as such when it had one.
    if (a.error) failed.add(a.name);
    pending.delete(a.name);
    done?.();
    changed();
    return;
  }
  const lods: Template[] = a.lods.map((x) => ({ ...x }));
  const meshes: FigureMesh[] = lods.map((t, i) =>
    adoptMesh(t, a.meshes![i].data, a.meshes![i].count),
  );
  const full = lods[0];
  const coarse =
    a.coarse !== undefined && a.coarse >= 0 ? lods[a.coarse] : undefined;
  const far = a.far !== undefined && a.far >= 0 ? lods[a.far] : undefined;
  if (coarse) full.coarse = () => coarse;
  if (far) full.far = () => far;
  const tiny = a.tiny !== undefined && a.tiny >= 0 ? lods[a.tiny] : undefined;
  if (tiny && a.tinyPx) {
    full.tiny = () => tiny;
    full.tinyFromPx = a.tinyPx;
  }
  if (a.fine) full.fine = () => fineOf(a.name);
  makeResident(meshes, () => {
    adopted.set(a.name, full);
    failed.delete(a.name);
    pending.delete(a.name);
    packFigureArrived();
    done?.();
    changed();
  });
}

function load(names: string[]): Promise<void> {
  const waits: Promise<void>[] = [];
  for (const name of names) {
    if (adopted.has(name)) continue;
    let w = asked.get(name);
    if (!w) {
      w = new Promise<void>((resolve) => answers.set(name, resolve));
      asked.set(name, w);
      // Not into the start of playback: asked once it is over.
      afterPlaybackStart(() => worker?.postMessage({ name }));
      pending.add(name);
      changed();
    }
    waits.push(w);
  }
  return Promise.all(waits).then(() => undefined);
}

/** Hands the pack worker the packs a session's host shared (`session/sharedPacks.ts`); false without a worker. */
export function postSessionPacks(msg: import("./packWorker").PackInstall): boolean {
  if (!worker) return false;
  worker.postMessage(msg);
  // The builder's catalogue too; what it built before stands as built (as the page's own builds did).
  builder?.postMessage(msg);
  return true;
}

/** How many pack figures were asked of the worker, and how many of them are here whole (for probes). */
export function packModelsState(): {
  asked: number;
  here: number;
  /** Of those, with a tiny build (`tiny.ts`). */
  tiny: number;
  waiting: number;
  /** Full-detail builds here, asked for and not on the GPU yet, and their megabytes. */
  fine: { here: number; asked: number; mb: number };
} {
  return { asked: asked.size, here: adopted.size, tiny: [...adopted.values()].filter((t) => t.tiny).length, waiting: answers.size, fine: { here: fines.size, asked: fineAsked.size, mb: Math.round(fineBytes / 1e6) } };
}

/**
 * Pack figures built in a worker from now on (where workers can be made); call once, on the page's thread. Returns
 * whether it took over.
 */
export function installPackModels(): boolean {
  if (worker) return true;
  if (typeof Worker === "undefined" || typeof document === "undefined")
    return false;
  try {
    worker = new Worker(new URL("./packWorker.ts", import.meta.url), {
      type: "module",
    });
  } catch {
    return false;
  }
  worker.onmessage = (e: MessageEvent<PackAnswer>) => adopt(e.data);
  // A second one for the page's built figures (`builtFigure`): beside a pack model's build, never behind it.
  try {
    builder = new Worker(new URL("./packWorker.ts", import.meta.url), { type: "module" });
    builder.onmessage = (e: MessageEvent<PackAnswer>) => adopt(e.data);
    builder.onerror = () => {
      builder = null;
      for (const k of building) buildHere.add(k);
      building.clear();
    };
  } catch {
    builder = null;
  }
  // A worker that cannot run: the figures it was asked for stay their stand-ins, and later ones are built here.
  worker.onerror = () => {
    setPackTemplateSource(null);
    worker = null;
    for (const done of answers.values()) done();
    answers.clear();
    retrying.clear();
    pending.clear();
    changed();
  };
  setPackTemplateSource({ get: (name) => adopted.get(name), load });
  return true;
}
