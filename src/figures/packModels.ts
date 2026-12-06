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
  mesh.data.byteLength + [t.team, t.fixed, t.teamN, t.fixedN, t.teamJ, t.fixedJ].reduce((s, a) => s + (a?.byteLength ?? 0), 0);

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

function adopt(a: PackAnswer): void {
  if (a.finest) {
    adoptFine(a);
    return;
  }
  const done = answers.get(a.name);
  answers.delete(a.name);
  if (!a.lods?.length || !a.meshes || a.meshes.length !== a.lods.length) {
    if (a.error) console.warn(`pack figure ${a.name}: ${a.error}`);
    done?.();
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
  if (a.fine) full.fine = () => fineOf(a.name);
  makeResident(meshes, () => {
    adopted.set(a.name, full);
    packFigureArrived();
    done?.();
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
    }
    waits.push(w);
  }
  return Promise.all(waits).then(() => undefined);
}

/** Hands the pack worker the packs a session's host shared (`session/sharedPacks.ts`); false without a worker. */
export function postSessionPacks(msg: import("./packWorker").PackInstall): boolean {
  if (!worker) return false;
  worker.postMessage(msg);
  return true;
}

/** How many pack figures were asked of the worker, and how many of them are here whole (for probes). */
export function packModelsState(): {
  asked: number;
  here: number;
  waiting: number;
  /** Full-detail builds here, asked for and not on the GPU yet, and their megabytes. */
  fine: { here: number; asked: number; mb: number };
} {
  return { asked: asked.size, here: adopted.size, waiting: answers.size, fine: { here: fines.size, asked: fineAsked.size, mb: Math.round(fineBytes / 1e6) } };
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
  // A worker that cannot run: the figures it was asked for stay their stand-ins, and later ones are built here.
  worker.onerror = () => {
    setPackTemplateSource(null);
    worker = null;
    for (const done of answers.values()) done();
    answers.clear();
  };
  setPackTemplateSource({ get: (name) => adopted.get(name), load });
  return true;
}
