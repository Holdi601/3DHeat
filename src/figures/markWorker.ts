/**
 * Puts hit marks onto a figure off the main thread (`hitmarks.ts`): builds
 * the figure, snaps the points onto its surface (`snap.ts`) and answers with
 * them and the figure's main turret; or finds the scale a battle's points
 * are in (`fitScale`) from the figures hit most. A figure is built once.
 */
import { CATALOG, figurePackReady, installSessionPacks } from './catalog';
import { loadPackFigures, setPackDataRoom, setSharedFigureSource } from './figurepack';
import type { PackInstall } from './packWorker';
import { sharedFigureBytes } from './sharedFigure';
import type { Template } from './kit';
import { fitScale, gunJoints, reachOf, snapToFigure, type GunJoint } from './snap';
import { turretOf } from './turret';
import { readSkeleton, type ModelSkeleton } from './clipFigure';
import { clipSource } from './clipSets';
import { limbTriangles, type LimbTriangles } from './limbMarks';
import { markTurrets, type MarkTurrets } from './mounts';

/** The figures snapped onto last, with the grid their triangles are found by: a vehicle's marks come in runs. */
const built = new Map<string, Template | null>();
const BUILT_KEPT = 8;

function figureOf(figure: string): Template | null {
  let t = built.get(figure);
  if (t === undefined) {
    t = CATALOG[figure] ? CATALOG[figure].build() : null;
    built.set(figure, t);
    for (const k of built.keys()) if (built.size > BUILT_KEPT) built.delete(k);
  }
  return t;
}

/** The joints a figure's own clips move, read again here: its marks go with them. */
const joints = new Map<string, Promise<ModelSkeleton | null>>();

async function jointsOf(figure: string): Promise<ModelSkeleton | null> {
  const from = clipSource(figure);
  if (!from) return null;
  const v = encodeURIComponent(from.tag);
  const r = await fetch(from.skin ? `${from.skin}?v=${v}` : `${from.model}?v=${v}&raw=1`);
  if (r.status !== 200) return null;
  const scale = Number(r.headers.get('x-heat3d-scale'));
  return readSkeleton(new Uint8Array(await r.arrayBuffer()), scale > 0 ? scale : 1);
}

function jointsKept(figure: string): Promise<ModelSkeleton | null> {
  let j = joints.get(figure);
  if (!j) {
    joints.set(figure, (j = jointsOf(figure).catch(() => null)));
    for (const k of joints.keys()) if (joints.size > BUILT_KEPT) joints.delete(k);
  }
  return j;
}

interface Ask {
  id: number;
  /** A person: the triangles their marks lie on are asked for too (`limbMarks.ts`). */
  person?: boolean;
  figure: string;
  pts: Float32Array;
  yaw: Float32Array;
  dir: Float32Array;
  /** Per point the part it struck (`HitPart`), where known. */
  on?: Uint8Array;
  scale?: number;
  fit?: { figure: string; pts: Float32Array; dir: Float32Array }[];
}

setSharedFigureSource(sharedFigureBytes);
setPackDataRoom(0);
/** The shared packs being put in place: a figure asked for after them waits for it. */
let installing: Promise<unknown> = Promise.resolve();

self.onmessage = async (e: MessageEvent<Ask | PackInstall>) => {
  if ('session' in e.data) {
    const s = e.data.session;
    installing = installing.then(() => installSessionPacks(s.models, s.catalogs, s.figures)).then(() => {
      built.clear();
      joints.clear();
    });
    return;
  }
  const { id, figure, pts, yaw, dir, on, scale, fit, person } = e.data;
  // The figures as the model worker draws them: a local figure pack's (`figurepack.ts`) when there is one.
  await figurePackReady;
  await installing;
  await loadPackFigures(fit ? fit.map((f) => f.figure) : [figure]);
  if (fit) {
    let s = 1;
    try {
      s = fitScale(fit.flatMap((f) => {
        const t = figureOf(f.figure);
        return t ? [{ t, pts: f.pts, dir: f.dir }] : [];
      }));
    } catch {
      // Figures that fail to build say nothing of the scale.
    }
    (self as unknown as Worker).postMessage({ id, box: null, snapped: null, scale: s });
    return;
  }
  let box = null;
  let snapped: Float32Array | null = null;
  let reach: number | undefined;
  let guns: (GunJoint | null)[] | undefined;
  let limbs: LimbTriangles | null = null;
  const skeleton = person ? await jointsKept(figure) : null;
  let turrets: MarkTurrets | null = null;
  try {
    const t = figureOf(figure);
    if (t) {
      box = turretOf(t);
      snapped = snapToFigure(t, pts, yaw, dir, scale ?? 1, on);
      reach = reachOf(t);
      guns = gunJoints(t);
      if (person) limbs = limbTriangles(t, snapped, skeleton);
      turrets = markTurrets(t);
    }
  } catch {
    // A figure that fails to build leaves its marks where the data says.
  }
  (self as unknown as Worker).postMessage({ id, box, snapped, reach, guns, turrets, limbs }, [snapped, limbs?.walk, limbs?.clips].flatMap((a) => (a ? [a.buffer] : [])));
};
