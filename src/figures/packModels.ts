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
import { adoptMesh, newMesh, type FigureMesh } from "./instances";
import { adoptClips, clipsComingCount, dropClips, noClips, setClipBuilder } from "./clipSets";
import { PeopleClips, PersonPoser } from "./peoplePose";
import type { Template } from "./kit";
import type { PackAnswer } from "./packWorker";
import { afterPlaybackStart, makeResident, meshHere } from "./residency";
import { fineLru, modelLru, templateEvicted } from "./meshBudget";
import { askAgain, giveAgain, meshBytes, wanted } from "./meshVertices";
import { meshOf } from "./instances";
import { noteRefusal, onMemoryRefused } from "../data/pageRoom";

/** How long after its build was refused for want of memory a figure is asked for again, ms. */
const REFUSED_RETRY_MS = 30_000;

let worker: Worker | null = null;
const adopted = new Map<string, Template>();
const asked = new Map<string, Promise<void>>();
const answers = new Map<string, () => void>();
/** Figures asked for and not drawn yet: fetched, built or put on the GPU (`packModelsStatus`). */
const pending = new Set<string>();
/** Figures whose fetch failed on its way and is being tried again (`PackAnswer.retrying`): still loading. */
const retrying = new Set<string>();
/** Figures the worker could not have (no readable model, or it failed to build), and why: drawn as their stand-ins. */
const failed = new Map<string, string>();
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

/** Whether a figure's model was asked for and cannot be had: its units show as its stand-in. */
export function packModelFailed(name: string): boolean {
  return failed.has(name);
}

/** A game model the GPU tracks' model worker could not have (`render/gpuTracks/store.ts`): drawn as its stand-in. */
export function noteStandIn(name: string, why: string): void {
  if (failed.has(name)) return;
  console.warn(`pack figure ${name}: could not be read: ${why}, drawn as a simple figure`);
  failed.set(name, why);
  changed();
}

/**
 * The game models asked for and not drawn yet, honestly: `loading` still on their way (fetched, built or uploaded, or a hero's own movements,
 * `retrying` of them after a failed fetch) and `failed` that could not be had and stay their stand-ins.
 */
export function packModelsStatus(): { loading: number; retrying: number; failed: number } {
  return { loading: pending.size + clipsComingCount(pending), retrying: retrying.size, failed: failed.size };
}

/** Why, for each reason how many figures and the first few of them (the load line, `load/sources.ts`). */
export function packModelsFailures(): string[] {
  const by = new Map<string, string[]>();
  for (const [name, why] of failed) by.set(why, [...(by.get(why) ?? []), name.slice(name.indexOf('@model:') < 0 ? 0 : name.indexOf('@model:') + 7)]);
  return [...by].map(([why, names]) => `${names.length}: ${why} (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', ...' : ''})`);
}

/**
 * Full-detail models' finest builds (`Template.fine`), asked of the worker when a figure is big on screen and kept
 * while drawn: one is tens of megabytes, so those not drawn for a few seconds go once they hold more than their share
 * of the figure budget together (`meshBudget.ts` fineLru; their GPU copy goes on its own, `render/webgpu/figures.ts`),
 * and come back when asked for again.
 */
const fines = new Map<string, Template>();
/** Finest builds asked of the worker and not whole on the GPU yet. */
const fineAsked = new Set<string>();
/** Figures whose finest build could not be had: not asked for again this visit. */
const fineFailed = new Set<string>();
const templateBytes = (t: Template, mesh: FigureMesh): number =>
  meshBytes(mesh) + [t.team, t.fixed, t.teamN, t.fixedN, t.teamJ, t.fixedJ, t.fixedX].reduce((s, a) => s + (a?.byteLength ?? 0), 0);

/** A figure's finest build when it is here (and on the GPU); else null, and it is asked for. */
function fineOf(name: string): Template | null {
  const f = fines.get(name);
  if (f && meshHere(meshOf(f))) {
    fineLru.touch(name);
    return f;
  }
  // Its copy on the GPU went (another renderer, a full card): asked for afresh.
  if (f) dropFine(name);
  if (worker && !fineAsked.has(name) && !fineFailed.has(name)) {
    // The worker builds it once no figure is waiting (`packWorker.ts`).
    fineAsked.add(name);
    worker.postMessage({ name, fine: true });
  }
  return null;
}

function dropFine(name: string): void {
  fines.delete(name);
  fineLru.remove(name);
}

/** Builds whose vertices were asked for again, by what asked the worker for them (`name`, or `built:` and the kind). */
const refills = new Map<string, FigureMesh[]>();

/**
 * How a worker's figure gives its meshes' vertices once more (`meshVertices.ts`): it is asked of the worker again, and
 * the meshes that miss theirs take them from the answer.
 */
function againFor(key: string, ask: () => void, meshes: () => FigureMesh[]): () => void {
  return () => {
    if (refills.has(key)) return;
    refills.set(key, meshes());
    ask();
  };
}

/** The answer to an ask for vertices; false when `key` was not asked for them. */
function refilled(key: string, a: PackAnswer): boolean {
  const meshes = refills.get(key);
  if (!meshes) return false;
  refills.delete(key);
  const back: FigureMesh[] = [];
  meshes.forEach((m, i) => {
    const x = a.meshes?.[i];
    if (x && wanted(m) && giveAgain(m, x.data, x.count)) back.push(m);
  });
  makeResident(back);
  return true;
}

/** The build drawn in place of one whose mesh is asked for again: another of the figure's that is here (`Template.drawnAs`). */
function drawnAsOf(lods: Template[]): (b: Template) => Template {
  return (b) => {
    const m = meshOf(b);
    if (meshHere(m)) return b;
    askAgain(m);
    return lods.find((x) => meshHere(meshOf(x))) ?? b;
  };
}

function keepFine(name: string, t: Template, mesh: FigureMesh): void {
  fines.set(name, t);
  // Over the budget those drawn longest ago go first, a few at a time when the page is idle, never one drawn in the
  // last few seconds.
  fineLru.add(name, templateBytes(t, mesh), [mesh], () => fines.delete(name));
}

function adoptFine(a: PackAnswer): void {
  const x = a.lods?.[0];
  const m = a.meshes?.[0];
  if (!x || !m) {
    fineAsked.delete(a.name);
    if (a.error) console.warn(`pack figure ${a.name} (full detail): ${a.error}`);
    fineFailed.add(a.name);
    if (a.error && noteRefusal(a.error)) setTimeout(() => fineFailed.delete(a.name), REFUSED_RETRY_MS);
    return;
  }
  const t: Template = { ...x };
  // The figure's own bounds, so sizing and picking stay the same whichever build is drawn.
  const base = adopted.get(a.name);
  if (base) {
    t.min = base.min;
    t.max = base.max;
  }
  const mesh = adoptMesh(t, m.data, m.count, m.parts, () => dropFine(a.name));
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
  if (refilled(`built:${a.name}`, a)) return;
  if (!a.lods?.length || !a.meshes || a.meshes.length !== a.lods.length || a.fineHere) {
    if (a.error) console.warn(`figure ${a.name}: ${a.error}`);
    buildHere.add(a.name);
    return;
  }
  const lods: Template[] = a.lods.map((x) => ({ ...x }));
  const again = againFor(`built:${a.name}`, () => builder?.postMessage({ name: a.name, built: true }), () => meshes);
  const meshes: FigureMesh[] = lods.map((t, i) => adoptMesh(t, a.meshes![i].data, a.meshes![i].count, a.meshes![i].parts, again));
  a.meshes = undefined; // as in `adopt`
  const full = lods[0];
  const coarse = a.coarse !== undefined && a.coarse >= 0 ? lods[a.coarse] : undefined;
  const far = a.far !== undefined && a.far >= 0 ? lods[a.far] : undefined;
  if (coarse) full.coarse = () => coarse;
  if (far) full.far = () => far;
  full.drawnAs = drawnAsOf(lods);
  // Asked for by a unit to draw (figures built ahead stay in the worker): on the GPU a slice a frame
  // (`residency.ts`), then drawn from the next frame on.
  const b = { t: full, meshes, resident: false };
  built.set(a.name, b);
  makeResident(meshes, () => {
    b.resident = true;
    // Kept by last use within the figure budget; let go, it is built again when a unit draws it next.
    modelLru.add(`built:${a.name}`, lods.reduce((s, t, i) => s + templateBytes(t, meshes[i]), 0), meshes, () => {
      if (built.get(a.name) !== b) return;
      built.delete(a.name);
      ahead.delete(a.name);
      templateEvicted(b.t);
    });
  });
}

/**
 * A figure built off the page's thread, as `CATALOG[kind].build()` (or, for a pack figure whose model is not here,
 * its stand-in) would build it here: the template once it is built and its meshes are on the GPU; null while it is
 * on its way (asked for now); undefined where the page builds it itself (no worker, or a figure the worker cannot
 * build whole). `draw` false: only built ahead (`FigureReplay.warm`) and kept in the worker until a unit draws it.
 */
export function builtFigure(kind: string, draw = true): Template | null | undefined {
  const b = built.get(kind);
  if (b) {
    if (!b.resident) return null;
    modelLru.touch(`built:${kind}`);
    return b.t;
  }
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
    for (const m of b.meshes) bytes += meshBytes(m);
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
  if (a.whole) {
    adoptWhole(a);
    return;
  }
  if (a.clips) {
    adoptOwnClips(a);
    return;
  }
  retrying.delete(a.name);
  const refill = refilled(a.name, a);
  if (refill && !answers.has(a.name)) return;
  const done = answers.get(a.name);
  answers.delete(a.name);
  if (!a.lods?.length || !a.meshes || a.meshes.length !== a.lods.length) {
    if (a.error) console.warn(`pack figure ${a.name}: ${a.error}`);
    // Refused for want of memory, not for want of a model: asked for again once room was made.
    if (a.error && noteRefusal(a.error)) setTimeout(() => {
      asked.delete(a.name);
      failed.delete(a.name);
      packFigureArrived();
    }, REFUSED_RETRY_MS);
    // Nothing to draw it as but its stand-in (no model, or none for this name): counted as such when it had one.
    if (a.error) failed.set(a.name, a.error);
    early.delete(a.name);
    pending.delete(a.name);
    done?.();
    changed();
    return;
  }
  const lods: Template[] = a.lods.map((x) => ({ ...x }));
  const again = againFor(a.name, () => worker?.postMessage({ name: a.name }), () => meshes);
  const meshes: FigureMesh[] = lods.map((t, i) =>
    adoptMesh(t, a.meshes![i].data, a.meshes![i].count, a.meshes![i].parts, again),
  );
  // The closures here live as long as the figure and keep the answer: not its vertices, which the meshes let go of.
  a.meshes = undefined;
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
  full.drawnAs = drawnAsOf(lods);
  makeResident(meshes, () => {
    adopted.set(a.name, full);
    // It could not be had before, and so its movements neither.
    if (failed.has(a.name)) dropClips(a.name);
    const moves = early.get(a.name);
    early.delete(a.name);
    if (moves) adoptOwnClips(moves);
    // Kept by last use within the figure budget; let go, it is asked of the worker again when drawn next.
    modelLru.add(`pack:${a.name}`, lods.reduce((s, t, i) => s + templateBytes(t, meshes[i]), 0), meshes, () => evictPack(a.name, full));
    failed.delete(a.name);
    pending.delete(a.name);
    packFigureArrived();
    done?.();
    changed();
  });
}

/** The clips every person of a pack shares, by the pack's file. */
const libraries = new Map<string, PeopleClips>();

/**
 * Movements that came before their figure: they wait for it. A person with another item in their hands is asked for by
 * its movements alone; let go here, they were asked for again each frame, and the item in the hands never changed.
 */
const early = new Map<string, PackAnswer>();

/** A figure's own movements: drawn with from when its meshes are on the GPU (its poses follow, `poseStore.ts`). */
function adoptOwnClips(a: PackAnswer): void {
  const full = adopted.get(a.name);
  if (a.person?.library) libraries.set(a.person.shared, new PeopleClips(a.person.library.clips, a.person.library));
  const people = a.person && libraries.get(a.person.shared);
  if (!full || !(a.poses || people) || !a.meshes) {
    // Said once: it keeps its built movement.
    if (a.error) console.info(`pack figure ${a.name}: moves as built (${a.error})`);
    if (full || failed.has(a.name)) {
      noClips(a.name);
      packFigureArrived();
      return;
    }
    if (a.error || !a.meshes) dropClips(a.name);
    else {
      early.set(a.name, a);
      void load([a.name]);
    }
    return;
  }
  const set = a.poses;
  const person = people && new PersonPoser(a.person!.skeleton, people);
  const made = a.meshes.map((m) => newMesh(m.data, m.count, full.skin));
  const meshes = new Map<Template, FigureMesh>([[full, made[0]]]);
  const coarse = full.coarse?.();
  const far = full.far?.();
  if (coarse && a.coarse !== undefined && a.coarse >= 0) meshes.set(coarse, coarse.skin ? made[a.coarse] : newMesh(a.meshes[a.coarse].data, made[a.coarse].count));
  if (far && a.far !== undefined && a.far >= 0) meshes.set(far, far.skin ? made[a.far] : newMesh(a.meshes[a.far].data, made[a.far].count));
  makeResident([...new Set(meshes.values())], () => {
    if (adopted.get(a.name) !== full) return;
    adoptClips(a.name, person ? { person, meshes, lights: a.lights } : { set, meshes });
    packFigureArrived();
  });
}

/** A pack model let go (`modelLru`): asked for again when drawn next; its finest build goes with it. */
function evictPack(name: string, t: Template): void {
  if (adopted.get(name) !== t) return;
  adopted.delete(name);
  asked.delete(name);
  early.delete(name);
  if (fines.has(name)) dropFine(name);
  fineFailed.delete(name);
  dropClips(name);
  templateEvicted(t);
  changed();
}

/**
 * Figures with their triangles (`PackAsk.whole`), for what reads them on the page: the vehicle the Vehicles tab shows,
 * its heat's surface. The last few asked for are kept.
 */
const wholes = new Map<string, Template | null>();
const wholeAsks = new Map<string, { done: Promise<void>; end: () => void }>();
const WHOLES_KEPT = 4;
const isItem = (name: string) => name.startsWith("item@model:");

function adoptWhole(a: PackAnswer): void {
  const t = a.lods?.[0] ?? null;
  if (a.error) console.warn(`pack figure ${a.name} (its triangles): ${a.error}`);
  wholes.set(a.name, t ? { ...t } : null);
  // Items held in the hands (`packItemFigure`) are all kept: a match has a few dozen, each small, drawn every frame.
  let over = -WHOLES_KEPT;
  for (const k of wholes.keys()) if (!isItem(k)) over++;
  for (const k of wholes.keys()) {
    if (over <= 0) break;
    if (isItem(k)) continue;
    wholes.delete(k);
    over--;
  }
  const w = wholeAsks.get(a.name);
  wholeAsks.delete(a.name);
  packFigureArrived();
  w?.end();
}

/** A pack figure with its triangles: null where it has none to give, undefined while it is on its way (asked for now). */
function wholeFigure(name: string): Template | null | undefined {
  const t = wholes.get(name);
  if (t === undefined) {
    void loadWhole(name);
    return undefined;
  }
  if (isItem(name)) return t;
  // The last used are the last to go.
  wholes.delete(name);
  wholes.set(name, t);
  return t;
}

function loadWhole(name: string): Promise<void> {
  if (wholes.has(name) || !worker) return Promise.resolve();
  let w = wholeAsks.get(name);
  if (!w) {
    let end = (): void => undefined;
    const done = new Promise<void>((resolve) => (end = resolve));
    wholeAsks.set(name, (w = { done, end }));
    worker.postMessage({ name, whole: true });
  }
  return w.done;
}

/** Forgets the figures not in use, on the page and on the GPU (the data they were of was unloaded). */
export function releaseFigures(): void {
  modelLru.clear();
  fineLru.clear();
  wholes.clear();
  // What the next data asks for and cannot have is said anew.
  for (const name of failed.keys()) asked.delete(name);
  failed.clear();
  changed();
  for (const w of [worker, builder]) w?.postMessage({ release: true });
}

/** A pack model as the page has it, used now (the figure budget keeps it longest). */
function adoptedTemplate(name: string): Template | undefined {
  const t = adopted.get(name);
  if (t) modelLru.touch(`pack:${name}`);
  return t;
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

/** The packs a session's host shared, as last handed out. */
let sessionPacks: import("./packWorker").PackInstall | null = null;
const sessionFollowers = new Set<(msg: import("./packWorker").PackInstall) => void>();

/**
 * For a worker that builds figures of its own (the GPU tracks' models, the hit marks): `post` gets the shared packs
 * now, if there are any, and again whenever more of them were installed on the page.
 */
export function followSessionPacks(post: (msg: import("./packWorker").PackInstall) => void): void {
  sessionFollowers.add(post);
  if (sessionPacks) post(sessionPacks);
}

/** Hands the workers the packs a session's host shared (`session/sharedPacks.ts`); false without a pack worker. */
export function postSessionPacks(msg: import("./packWorker").PackInstall): boolean {
  sessionPacks = msg;
  for (const post of sessionFollowers) post(msg);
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
  return { asked: asked.size, here: adopted.size, tiny: [...adopted.values()].filter((t) => t.tiny).length, waiting: answers.size, fine: { here: fines.size, asked: fineAsked.size, mb: Math.round(fineLru.bytes / 1e6) } };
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
  // In the app the workers lay models out with the app's limits (`skinLimits`): the page's own flag is not theirs.
  const app = typeof globalThis !== "undefined" && "__TAURI_INTERNALS__" in globalThis;
  if (app) worker.postMessage({ skinApp: true });
  setClipBuilder((name) => worker?.postMessage({ name, clips: true }));
  // A second one for the page's built figures (`builtFigure`): beside a pack model's build, never behind it.
  try {
    builder = new Worker(new URL("./packWorker.ts", import.meta.url), { type: "module" });
    builder.onmessage = (e: MessageEvent<PackAnswer>) => adopt(e.data);
    if (app) builder.postMessage({ skinApp: true });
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
    setClipBuilder(null);
    setPackTemplateSource(null);
    worker = null;
    for (const done of answers.values()) done();
    answers.clear();
    for (const w of wholeAsks.values()) w.end();
    wholeAsks.clear();
    retrying.clear();
    pending.clear();
    changed();
  };
  if (sessionPacks) for (const w of [worker, builder]) w?.postMessage(sessionPacks);
  onMemoryRefused(releaseFigures);
  setPackTemplateSource({ get: adoptedTemplate, load, whole: wholeFigure, loadWhole });
  return true;
}
