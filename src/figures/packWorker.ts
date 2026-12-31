/**
 * Pack figures (`figurepack.ts`: a local figure pack's figures and the model
 * packs' units) built off the page's thread: fetched, decoded and built here,
 * full, coarse and far, with their meshes, and handed over whole without a
 * copy. The page adopts them a few at a time (`packModels.ts`); built there, a
 * model took tens of milliseconds of the frame it arrived in, and sixty of
 * them arrived while a recording played.
 */

import { CATALOG, figurePackReady, installSessionPacks } from "./catalog";
import { dropPackData, ensureHeld, heldFine, heldSocket, loadPackFigures, packFigureData, packFigureFailure, packFigureLoaded, packFigureReason, packItemFigure, packItemSkin, packStandIn, setItemLook, setPackDataRoom, setSharedFigureSource, WORKER_DATA_ROOM } from "./figurepack";
import { buildMeshFine, finestDeferred } from "./meshfig";
import { setSkinApp } from "./skinLayout";
import { sharedFigureBytes } from "./sharedFigure";
import { meshOf } from "./instances";
import { muzzlesOf, turretParts } from "./mounts";
import { topsOf } from "./cabin";
import { turretOf } from "./turret";
import { attachRig, heldRigOf, readyGrip } from "./personRig";
import { readClipFile, readClips, type Clip } from "./clips";
import { bakePoses, clipMesh, readSkeleton, socketMatrix, type HeldPart, type ModelSkeleton, type PoseSet } from "./clipFigure";
import { ITEM_JOINT, type PersonSkeleton } from "./peoplePose";
import { clipSource, type ClipSource } from "./clipSets";
import { TemplateCache } from "./kit";
import { tinyFromPx } from "./detail";
import { tinyBuild, tinyReady } from "./tiny";
import type { Template } from "./kit";
import { itemLook } from "./itemLook";
import { splitHeld } from "./heldName";

export interface PackAsk {
  name: string;
  /** The figure's finest build alone (a full-detail model's, `Template.fine`), asked for when it is big on screen. */
  fine?: boolean;
  /**
   * The figure as the page would build it now, without its data from a pack: a catalogue figure, or what a pack
   * figure whose data is not on the page yet stands in as (`builtFigure` in `packModels.ts`).
   */
  built?: boolean;
  /** With `built`: only built here ahead of its first draw and kept (no answer); a later `built` ask takes it from here. */
  ahead?: boolean;
  /** The figure's full build with its triangles (`Template.team`, `fixed`), which the page's own figures go without. */
  whole?: boolean;
  /** The figure's own movements (`clipSets.ts`): its poses, and its builds bound to its joints. */
  clips?: boolean;
}

/** Packs a session's host shared, installed here as on the page (`session/sharedPacks.ts`). */
/** The packs a session's host shared, for each worker that builds figures (`packModels.ts` `postSessionPacks`). */
export interface PackInstall {
  session: { models: import("./modelpack").ModelPackIndex | null; catalogs: import("./unitcatalog").UnitCatalogIndex | null; figures?: import("./figurepack").FigurePackIndex | null };
}

/** The page let its figures go (the match was unloaded): what is kept here for them goes too. */
export interface PackRelease {
  release: true;
}

/** A template without its coarse, far and finest builds (those come as their own). */
export type PlainTemplate = Omit<Template, "coarse" | "far" | "fine">;

export interface PackMesh {
  data: Float32Array;
  count: number;
  /** Its parts (`FigureMesh.parts`): a figure whose turrets turn on their own. */
  parts?: Uint32Array;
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
  /** Which of `lods` is the tiny build (`tiny.ts`; -1 or absent: none), and below which length it is drawn (`Template.tinyFromPx`). */
  tiny?: number;
  tinyPx?: number;
  /** The figure has a finest build, asked for on its own (`PackAsk.fine`). */
  fine?: boolean;
  /** This answer is that finest build (to `PackAsk.fine`): `lods` and `meshes` hold it alone. */
  finest?: boolean;
  /** This answer is to `PackAsk.built`. */
  built?: boolean;
  /** The built figure has a finest build of its own (`Template.fine`), which only the page makes: it builds it there. */
  fineHere?: boolean;
  /**
   * Not an answer yet: the figure's fetch failed on its way and is tried again (this many times so far, with
   * `PACK_RETRY_S` between); the answer comes once it is here or the server says there is no such model.
   */
  retrying?: number;
  /** This answer is to `PackAsk.whole`: `lods` holds the full build with its triangles, no mesh. */
  whole?: boolean;
  /** This answer is to `PackAsk.clips`: `meshes` in the order full, coarse, far (each once, as `coarse` and `far` say); no set: it has none that can be played. */
  clips?: boolean;
  poses?: PoseSet;
  /** A person's joints, for the clips all people of a pack share (`shared` names them); the clips themselves with the first. */
  person?: { skeleton: PersonSkeleton; shared: string; library?: { clips: Clip[]; joints: string[]; hip: number } };
  error?: string;
}

/** Seconds between a failed fetch and the next try, then the last of them for good: a model is never given up on. */
export const PACK_RETRY_S = [2, 5, 10, 20, 40, 60];
const tries = new Map<string, number>();

const ARRAYS = ["team", "fixed", "teamN", "fixedN", "teamJ", "fixedJ", "fixedX"] as const;

setSharedFigureSource(sharedFigureBytes);
setPackDataRoom(WORKER_DATA_ROOM);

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

self.onmessage = async (e: MessageEvent<PackAsk | PackInstall | PackRelease | { skinApp: boolean }>) => {
  // The page runs in the app: models are laid out with the app's limits (`skinLimits`).
  if ("skinApp" in e.data) {
    setSkinApp(e.data.skinApp);
    return;
  }
  if ("release" in e.data) {
    builtHere = new TemplateCache();
    aheadQueue.length = 0;
    dropPackData();
    return;
  }
  if ("session" in e.data) {
    await installSessionPacks(e.data.session.models, e.data.session.catalogs, e.data.session.figures);
    return;
  }
  if (e.data.built) {
    if (e.data.ahead) {
      if (!aheadQueue.includes(e.data.name)) aheadQueue.push(e.data.name);
      pumpAhead();
      return;
    }
    await answerBuilt(e.data.name);
    return;
  }
  if (e.data.whole) {
    await answerWhole(e.data.name);
    return;
  }
  if (e.data.clips) {
    await answerClips(e.data.name);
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
  await lookOfItem(name);
  // The tiny builds' simplifier (a module of its own, loaded once).
  if (!fineAsk) await tinyReady;
  const entry = CATALOG[name];
  if (entry && !packFigureLoaded(name) && packFigureFailure(name) === "retry") {
    // Asked again a while later, and the page told (its unit stays the stand-in, counted as still loading).
    const key = fineAsk ? `fine|${name}` : name;
    const n = (tries.get(key) ?? 0) + 1;
    tries.set(key, n);
    if (!fineAsk) post({ name, retrying: n });
    setTimeout(() => void answer(name, fineAsk), PACK_RETRY_S[Math.min(n, PACK_RETRY_S.length) - 1] * 1000);
    return;
  }
  tries.delete(fineAsk ? `fine|${name}` : name);
  if (!entry || !packFigureLoaded(name)) {
    post({ name, ...(fineAsk ? { finest: true } : {}), ...(entry ? { error: `could not be read: ${packFigureReason(name)}` } : {}) });
    return;
  }
  try {
    const data = packFigureData(name);
    const deferred = !!data && finestDeferred(data);
    // The finest build alone, from the figure's data (the rest of the figure is on the page already).
    // A person's finest build moves its limbs as its other builds do (`personRig.ts`).
    // A person holding an item (`holdItem.ts`): the item's finest build in the hands of the person's.
    const t = fineAsk ? heldFine(name, attachRig(name, data && deferred ? buildMeshFine(data) : null)) : entry.build();
    if (!t) {
      post({ name, finest: true });
      return;
    }
    post(...packed(name, t, fineAsk, { ...(fineAsk ? { finest: true } : deferred && t.fine ? { fine: true } : {}) }, !fineAsk));
  } catch (err) {
    post({ name, error: String(err), ...(fineAsk ? { finest: true } : {}) });
  }
}

/** Figures built for the page (`PackAsk.built`), kept here: those built ahead wait here until a unit draws them. */
let builtHere = new TemplateCache();
/** Figures asked for ahead (`PackAsk.ahead`), built one at a time between the asks for figures to draw now. */
const aheadQueue: string[] = [];
let aheadRunning = false;

function pumpAhead(): void {
  if (aheadRunning || !aheadQueue.length) return;
  aheadRunning = true;
  setTimeout(() => {
    void figurePackReady.then(() => {
      const name = aheadQueue.shift()!;
      try {
        const t = buildFor(name);
        t?.coarse?.();
        t?.far?.();
      } catch {
        // Asked again when drawn: the error is answered then.
      }
      aheadRunning = false;
      pumpAhead();
    });
  }, 0);
}

/**
 * A held figure's item given its own look (`itemLook.ts`) before the figure is built: its atlas made here once, read
 * into the item's vertex colours (`holdItem.ts`). Any other figure, or an item without an atlas: nothing to wait for.
 */
async function lookOfItem(name: string): Promise<void> {
  const h = splitHeld(name);
  const skin = h && packItemSkin(h.item);
  if (skin) setItemLook(h.item, await itemLook(skin));
}

/** A figure as the page's catalogue builds it, a pack figure as its stand-in (kept: `builtHere`); null for none. */
function buildFor(name: string): Template | null {
  ensureHeld(name);
  const entry = CATALOG[name];
  if (!entry) return null;
  const own = packStandIn(name);
  return builtHere.get(name, own ?? entry.build);
}

/** A figure built for the page (`PackAsk.built`): as the page's catalogue builds it, a pack figure as its stand-in. */
async function answerBuilt(name: string): Promise<void> {
  const post = (a: PackAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(a, transfer);
  // A local figure pack and the model packs are in place first, as on the page.
  await figurePackReady;
  try {
    const t = buildFor(name);
    if (!t) {
      post({ name, built: true });
      return;
    }
    post(...packed(name, t, false, { built: true, ...(t.fine ? { fineHere: true } : {}) }));
    // The page keeps it from here (its meshes went with the answer).
    builtHere.drop(name);
  } catch (err) {
    post({ name, built: true, error: String(err) });
  }
}

/** The figure's full build with its triangles, for what reads them on the page (the Vehicles tab's shown vehicle). */
async function answerWhole(name: string): Promise<void> {
  const post = (a: PackAnswer) => (self as unknown as Worker).postMessage(a);
  await figurePackReady;
  await loadPackFigures([name]);
  try {
    // An item (`packItemFigure`) is no catalogue figure: built from its data alone.
    const t = packFigureLoaded(name) ? (CATALOG[name]?.build() ?? packItemFigure(name)) : null;
    if (!t) {
      post({ name, whole: true, error: `could not be read: ${packFigureReason(name)}` });
      return;
    }
    const { coarse: _c, far: _f, fine: _n, ...plain } = t;
    post({ name, whole: true, lods: [plain] });
  } catch (err) {
    post({ name, whole: true, error: String(err) });
  }
}

/** A file a pack's index names; null: there is none. */
async function fileOf(url: string): Promise<{ bytes: Uint8Array; scale: number } | null> {
  const r = await fetch(url);
  // The pack's measure, where it is not the game's own (`figureFromModelGlb`).
  const scale = Number(r.headers.get("x-heat3d-scale"));
  return r.status === 200 ? { bytes: new Uint8Array(await r.arrayBuffer()), scale: scale > 0 ? scale : 1 } : null;
}

/** The shared clips handed to the page already. */
const libraries = new Set<string>();
/** Keys a second they are read at: a run's step takes a quarter of a second. */
const PEOPLE_FPS = 30;

/** A person's joints and builds, for the clips every person of the pack shares (`peoplePose.ts`). */
async function answerPerson(name: string, from: ClipSource, t: Template): Promise<[PackAnswer, Transferable[]]> {
  const v = encodeURIComponent(from.tag);
  const first = !libraries.has(from.shared!);
  if (first) libraries.add(from.shared!);
  try {
    const [skin, clips] = await Promise.all([fileOf(`${from.skin}?v=${v}`), first ? fileOf(`${from.clips}?v=${v}`) : null]);
    if (!skin || (first && !clips)) throw new Error("its files are not there");
    const m = readSkeleton(skin.bytes, skin.scale);
    if (!m) throw new Error("no joints");
    const library = clips ? readClipFile(clips.bytes.buffer as ArrayBuffer, PEOPLE_FPS) : undefined;
    const [meshes, at] = clipBuilds(t, m, name);
    const k = m.skeleton;
    const skeleton: PersonSkeleton = {
      names: k.names,
      parent: k.parent,
      rest: Float32Array.from(k.rest.flatMap((r) => r.t.map((x) => x * m.scale))),
      inverseBind: Float32Array.from(k.inverseBind.flatMap((a) => Array.from(a, (x, i) => (i % 4 === 3 ? x * m.scale : x)))),
    };
    return [
      { name, clips: true, person: { skeleton, shared: from.shared!, ...(library ? { library } : {}) }, meshes, coarse: at[1], far: at[2] },
      [...meshes.map((x) => x.data.buffer as ArrayBuffer), ...(library?.clips.map((c) => c.data.buffer as ArrayBuffer) ?? [])],
    ];
  } catch (e) {
    if (first) libraries.delete(from.shared!);
    throw e;
  }
}

/** A figure's builds bound to its joints, each once, and which of them the full, coarse and far ones are. */
function clipBuilds(t: Template, m: ModelSkeleton, name: string): [PackMesh[], number[]] {
  const builds = [t, t.coarse?.() ?? null, t.far?.() ?? null];
  const lods: Template[] = [];
  const at = builds.map((b) => (b ? (lods.includes(b) ? lods.indexOf(b) : lods.push(b) - 1) : -1));
  const own = clipSource(name)?.hand;
  const joint = m.skeleton.names.indexOf(own ?? ITEM_JOINT);
  const meshes: PackMesh[] = [];
  for (const b of lods) {
    // Without its rig: that cuts triangles across the knees and elbows, where the model has no vertices.
    const mesh = meshOf(joint < 0 ? b : { ...b, rig: undefined });
    let held: HeldPart | undefined;
    if (b.held && joint >= 0) {
      // A held figure's name is no unit's: its person's rig, which placed the item's grip.
      const rig = heldRigOf(name);
      const grip = rig && readyGrip(rig, b.min[1]);
      const n = b.fixed.length / 7;
      // By the item's own place for the hand, where the figure's hand is a joint and no weapon's one is.
      const lies = own ? heldSocket(name) : null;
      if (grip) held = { from: n - b.held, to: n, joint, grip, ...(lies ? { toJoint: socketMatrix(lies.socket, lies.grip) } : {}) };
    }
    const data = clipMesh(mesh.data, mesh.count, m, held);
    if (!data) throw new Error("a build does not fit its joints");
    meshes.push({ data, count: mesh.count });
  }
  return [meshes, at];
}

/** The figure's poses and its builds bound to joints: built again here, as their triangles stayed behind (`packed`). */
async function answerClips(name: string): Promise<void> {
  const post = (a: PackAnswer, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(a, transfer);
  await figurePackReady;
  const from = clipSource(name);
  try {
    if (!from) throw new Error("no clips");
    await loadPackFigures([name]);
    ensureHeld(name);
    await lookOfItem(name);
    const t = packFigureLoaded(name) ? CATALOG[name]?.build() : null;
    if (from.skin) {
      if (!t) throw new Error("its model is not there");
      post(...(await answerPerson(name, from, t)));
      return;
    }
    const v = encodeURIComponent(from.tag);
    const [model, clips] = await Promise.all([fileOf(`${from.model}?v=${v}&raw=1`), fileOf(`${from.clips}?v=${v}`)]);
    if (!t || !model || !clips) throw new Error("its files are not there");
    const skeleton = readSkeleton(model.bytes, model.scale);
    const poses = skeleton && bakePoses(skeleton, readClips(clips.bytes.buffer as ArrayBuffer), from.names);
    if (!skeleton || !poses) throw new Error("no joints, or no clip that moves");
    const [meshes, at] = clipBuilds(t, skeleton, name);
    post({ name, clips: true, poses, meshes, coarse: at[1], far: at[2] }, [poses.data.buffer as ArrayBuffer, ...meshes.map((m) => m.data.buffer as ArrayBuffer)]);
  } catch (err) {
    post({ name, clips: true, error: String(err) });
  }
}

/** A built figure's answer: its builds (full, coarse, far) and their meshes, each array its own buffer, handed over. */
function packed(name: string, t: Template, fineAsk: boolean, extra: Partial<PackAnswer>, withTiny = false): [PackAnswer, Transferable[]] {
  const c = fineAsk ? null : (t.coarse?.() ?? null);
  const f = fineAsk ? null : (t.far?.() ?? null);
  // A game model's tiny build, from its far one (null where the far build is light already or nothing is left).
  let tiny: Template | null = null;
  if (withTiny && f && f !== t) {
    try {
      tiny = tinyBuild(f);
    } catch {
      tiny = null;
    }
  }
  const transfer = new Set<ArrayBuffer>();
  // Each array copied into its own buffer before it is handed over: a build may share its arrays with what it
  // keeps (a hybrid's built hull).
  const plain = (x: Template | null): PlainTemplate | null => {
    if (!x) return null;
    const { coarse: _c, far: _f, fine: _n, ...rest } = x;
    // What the page reads off the triangles, worked out here: they stay behind (a third of a model's memory), as a
    // figure on the page is drawn by its mesh. `wholeFigure` (`packModels.ts`) asks for them where they are read.
    const out: PlainTemplate = { ...rest, bare: true, turret: turretOf(x), tops: x === t ? topsOf(x) : null, ...(turretParts(x.joints).length ? { muzzles: muzzlesOf(x).slice() } : {}) };
    for (const k of ARRAYS) {
      const a = out[k];
      if (!a) continue;
      const own = a.slice(0, 0);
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
    return { data: m.data, count: m.count, ...(m.parts ? { parts: m.parts } : {}) };
  };
  const lods = [t];
  const at = (x: Template | null) =>
    x ? (lods.includes(x) ? lods.indexOf(x) : lods.push(x) - 1) : -1;
  const coarse = at(c);
  const far = at(f);
  const tinyAt = at(tiny);
  const tinyExtra = tiny && f ? { tiny: tinyAt, tinyPx: tinyFromPx(f.triangles) } : {};
  return [{ name, lods: lods.map((x) => plain(x)!), meshes: lods.map((x) => mesh(x)!), coarse, far, ...tinyExtra, ...extra }, [...transfer]];
}
