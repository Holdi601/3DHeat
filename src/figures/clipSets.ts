/**
 * The figures moved by their own clips: which have any (from the packs' index), their poses and meshes once the pack
 * worker has made them, and whether a figure can be drawn with them now. Until everything of one is on the GPU, and
 * for good where something of it cannot be had, it keeps its built movement (`personRig.ts`).
 */

import type { ClipFacts } from './clips';
import type { PoseSet } from './clipFigure';
import type { FigureMesh } from './instances';
import type { Template } from './kit';
import { poseStore } from './poseStore';

/** Where a figure's clips are read from: its model's file (its joints), the clips' file, what the index says of each. */
export interface ClipSource {
  model: string;
  tag: string;
  clips: string;
  names: Record<string, ClipFacts>;
}

export interface ClipBuilds {
  set: PoseSet;
  /** Its builds bound to joints, by the template each stands in for. */
  meshes: Map<Template, FigureMesh>;
}

const sources = new Map<string, ClipSource>();
const here = new Map<string, ClipBuilds>();
const asked = new Set<string>();
let ask: ((name: string) => void) | null = null;

/** The packs' figures with clips, replaced whole; on the page and in the pack worker. */
export function setClipSources(next: Map<string, ClipSource>): void {
  sources.clear();
  for (const [k, v] of next) sources.set(k, v);
}

export function clipSource(name: string): ClipSource | undefined {
  return sources.get(name);
}

/** Whether any installed pack has clips at all. */
export function anyClips(): boolean {
  return sources.size > 0;
}

/** Who makes a figure's clip builds (`packModels.ts`: the worker). */
export function setClipBuilder(f: ((name: string) => void) | null): void {
  ask = f;
}

export function adoptClips(name: string, b: ClipBuilds): void {
  here.set(name, b);
}

/** The figure was let go: its poses and meshes go with it, and are asked for again when it is drawn next. */
export function dropClips(name: string): void {
  const b = here.get(name);
  if (b) poseStore.drop(b.set);
  here.delete(name);
  asked.delete(name);
}

/** What to draw a build of a figure as, and where its poses are; null: not (yet) with its own clips. Asks for what is missing. */
export function clipsFor(name: string, drawn: Template): { mesh: FigureMesh; set: PoseSet; base: number } | null {
  if (!sources.has(name)) return null;
  const b = here.get(name);
  if (!b) {
    if (ask && !asked.has(name)) {
      asked.add(name);
      ask(name);
    }
    return null;
  }
  const mesh = b.meshes.get(drawn);
  if (!mesh) return null;
  const base = poseStore.baseOf(b.set);
  return base < 0 ? null : { mesh, set: b.set, base };
}
