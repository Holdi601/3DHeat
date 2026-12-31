/**
 * The figures moved by their own clips: which have any (from the packs' index), their poses and meshes once the pack
 * worker has made them, and whether a figure can be drawn with them now. Until everything of one is on the GPU, and
 * for good where something of it cannot be had, it keeps its built movement (`personRig.ts`).
 */

import type { ClipFacts } from './clips';
import type { PoseSet } from './clipFigure';
import type { HeldLight } from './gunBeams';
import { splitHeld } from './heldName';
import type { FigureMesh } from './instances';
import type { Template } from './kit';
import type { PersonPoser } from './peoplePose';
import { poseStore } from './poseStore';

/** Where a figure's clips are read from: its model's file (its joints), the clips' file, what the index says of each. */
export interface ClipSource {
  model: string;
  tag: string;
  clips: string;
  names: Record<string, ClipFacts>;
  /** A person's: the file of its joints; `clips` is then every person's of its pack, one and the same (`shared`). */
  skin?: string;
  shared?: string;
  /** A person with clips of their own: the joint of the hand that holds their item (`ClipIndex.hand`). */
  hand?: string;
}

export interface ClipBuilds {
  /** Its poses as made; none for a person, posed as the rows say (`person`). */
  set?: PoseSet;
  person?: PersonPoser;
  /** Its builds bound to joints, by the template each stands in for. */
  meshes: Map<Template, FigureMesh>;
  /** The lights and lasers on the weapon in their hands. */
  lights?: HeldLight[];
  /** Its poses were whole on the GPU once (`clipsComing`). */
  shown?: boolean;
}

const sources = new Map<string, ClipSource>();
const here = new Map<string, ClipBuilds>();
const asked = new Set<string>();
/** Those whose clips cannot be had, until the figure is let go. */
const none = new Set<string>();
let ask: ((name: string) => void) | null = null;

/** The packs' figures with clips, replaced whole; on the page and in the pack worker. */
export function setClipSources(next: Map<string, ClipSource>): void {
  sources.clear();
  none.clear();
  for (const [k, v] of next) sources.set(k, v);
}

export function clipSource(name: string): ClipSource | undefined {
  // A person holding an item moves as the person does.
  const own = sources.get(name);
  if (own) return own;
  const h = splitHeld(name);
  const s = h ? sources.get(h.person) : undefined;
  return s?.skin || s?.hand ? s : undefined;
}

/** Whether a person moved by clips holds their item bound to their hand's joint, as one figure (`heldName.ts`). */
export function holdsByClips(name: string): boolean {
  const s = clipSource(name);
  return !!s?.skin || !!s?.hand;
}

/** Whether any installed pack has clips at all. */
export function anyClips(): boolean {
  return sources.size > 0;
}

/** Who makes a figure's clip builds (`packModels.ts`: the worker). */
export function setClipBuilder(f: ((name: string) => void) | null): void {
  ask = f;
}

/** The poses of a person with clips of their own, one and the same whatever they hold; `by` the figures that use them. */
const bodies = new Map<string, { set: PoseSet; by: Set<string> }>();
const bodyOf = (name: string) => splitHeld(name)?.person ?? name;

export function adoptClips(name: string, b: ClipBuilds): void {
  dropPoses(name);
  if (b.set) {
    const body = bodies.get(bodyOf(name)) ?? { set: b.set, by: new Set<string>() };
    bodies.set(bodyOf(name), body);
    body.by.add(name);
    b = { ...b, set: body.set };
  }
  here.set(name, b);
}

function dropPoses(name: string): void {
  const body = bodies.get(bodyOf(name));
  if (!body?.by.delete(name) || body.by.size) return;
  poseStore.drop(body.set);
  bodies.delete(bodyOf(name));
}

/** The figure was let go: its poses and meshes go with it, and are asked for again when it is drawn next. */
export function dropClips(name: string): void {
  dropPoses(name);
  here.delete(name);
  asked.delete(name);
  none.delete(name);
}

/** The clips of a figure whose model is here cannot be had: it moves as built (`clipsComing`). */
export function noClips(name: string): void {
  none.add(name);
}

/**
 * Whether a figure with clips of its own (a hero) waits for them: asked for, and its poses not on the GPU yet. Until
 * then it is not shown: the built movement splits a hero's odd standing pose where joints lie near each other, and
 * drew one as a dark sheet. False for good where they cannot be had, and for those moved by clips all people of a pack share.
 */
export function clipsComing(name: string): boolean {
  if (sources.size === 0 || !ask || none.has(name)) return false;
  const s = clipSource(name);
  if (!s || s.skin) return false;
  const b = builds(name);
  if (!b) return true;
  if (b.shown || !b.set) return false;
  b.shown = poseStore.baseOf(b.set) >= 0;
  return !b.shown && poseStore.coming(b.set);
}

/** How many figures wait for their own clips now, beside those `but` counts already. */
export function clipsComingCount(but: { has(name: string): boolean }): number {
  let n = 0;
  if (ask) for (const name of asked) if (!here.has(name) && !none.has(name) && !but.has(name) && clipSource(name) && !clipSource(name)!.skin) n++;
  return n;
}

function builds(name: string): ClipBuilds | null {
  if (!clipSource(name)) return null;
  const b = here.get(name);
  if (!b && ask && !asked.has(name)) {
    asked.add(name);
    ask(name);
  }
  return b ?? null;
}

/** A person moved by their pack's clips: the mesh of the build drawn (else of `like`) and what poses it; null: not (yet). Asks for what is missing. */
export function personClipsFor(name: string, drawn: Template, like: Template): { mesh: FigureMesh; poser: PersonPoser; lights?: HeldLight[] } | null {
  if (!clipSource(name)?.skin) return null;
  const b = builds(name);
  const mesh = b?.person && (b.meshes.get(drawn) ?? b.meshes.get(like));
  return mesh ? { mesh, poser: b!.person!, lights: b!.lights } : null;
}

/** Whether a person's clips and builds are here to draw them by (`personClipsFor`, `clipsFor`); asks for them where not. */
export function personClipsHere(name: string): boolean {
  if (!holdsByClips(name)) return false;
  const b = builds(name);
  return !!b?.person || !!b?.set;
}

/**
 * What to draw a build of a figure as (the finest and the tiniest have no clips: then as `like`), and where its poses are; null: not (yet) with its own clips. Asks for what is missing.
 */
export function clipsFor(name: string, drawn: Template, like: Template = drawn): { mesh: FigureMesh; set: PoseSet; base: number } | null {
  if (sources.size === 0 || clipSource(name)?.skin) return null;
  const b = builds(name);
  if (!b?.set) return null;
  const mesh = b.meshes.get(drawn) ?? b.meshes.get(like);
  if (!mesh) return null;
  const base = poseStore.baseOf(b.set);
  return base < 0 ? null : { mesh, set: b.set, base };
}
