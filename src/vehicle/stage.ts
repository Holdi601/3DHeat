/**
 * The vehicle heatmap on the engine's stage: the scene built from the loaded
 * data and the settings each frame (nothing rebuilt while nothing changed),
 * the colour ramp the heatmap uses, and the turntable - the camera kept on a
 * circle round the vehicle, turning by itself while the turntable is on,
 * and turned by hand otherwise: the mouse looks, which on the circle is
 * walking round it; W and S go in and out.
 */

import { Vector3 } from 'three';
import type { Dataset, HeatColorScheme } from '../state/types';
import { usePlateHover, useVehicleStore } from '../state/vehicleStore';
import { buildColorLut } from '../render/colors';
import type { FlyCamera } from '../render/camera';
import { templateOfFigure, VehicleScene, type VehicleFrame } from './scene';
import { hitsAtRest, offsetSoon, shiftHits } from './fit';
import type { Vec3 } from '../race/geometry';
import { vehicleView } from './view';
import { atRest, namesOf, packUnitOf, plateAt, plateCounts, platesOf, platesOfHits, type Plate, type PlateCount } from './plates';
import { aimSoon, type Aim, type AimNow } from '../figures/aim';
import { placesOf } from './places';
import type { VehicleHit } from './hits';
import { useHitMass, type HitMassState } from './mass/client';
import { batchesOf, markInstances, surfaceInstance, type MarkPlace } from './gpuMeshes';
import { INSTANCE_STRIDE, type FigureBatch, type FigureMesh } from '../figures/instances';
import type { Rgb } from '../race/geometry';
import { useNearMiss } from '../state/nearMissStore';
import { nearMissesSoon } from '../nearmiss/model';
import { missBounds, missesOnUnit, unitMisses, type UnitMiss, type UnitPick } from '../nearmiss/unit';
import { areaKeep } from './area';

const WHITE: Rgb = [1, 1, 1];

/** What the plate view shows now (the stage's last build), for the overlay's card: the unit's plates and their hits. */
export interface PlateView {
  list: Plate[];
  counts: PlateCount[];
}
let shownPlates: PlateView | null = null;
export function plateView(): PlateView | null {
  return shownPlates;
}

export type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

export class VehicleStage {
  readonly scene = new VehicleScene();
  private lut: Uint8Array = new Uint8Array(0);
  private lutScheme: HeatColorScheme | null = null;
  private lutKey = 0;
  private figure: string | null = null;
  private frameWanted = false;
  /** The box of the vehicle drawn (world), null when none is. */
  box: Box | null = null;
  /** How far the hits were moved to lie on the figure (m, figure frame). */
  offset: Vec3 = [0, 0, 0];
  private readonly fwd = new Vector3();
  private plateKey: unknown[] = [];
  private plateAtHit: Map<number, number> = new Map();
  private plateCounts: PlateCount[] = [];
  /** Hits on turret and gun plates, their points turned back to the turret's rest (`restPoints`). */
  private atRest = new Map<number, Vec3>();
  private hoverAt: { x: number; y: number } | null = null;
  private hoverT = 0;

  build(d: Dataset | null, scheme: HeatColorScheme): [VehicleFrame, boolean] {
    const s = useVehicleStore.getState();
    if (scheme !== this.lutScheme) {
      this.lutScheme = scheme;
      this.lut = buildColorLut(scheme, this.lut.length ? this.lut : undefined);
      this.lutKey++;
    }
    const mass = useHitMass.getState();
    if (mass.active) return this.buildMass(mass);

    this.markCount = 0;
    const view = vehicleView(d, s);
    if (view.figure !== this.figure) {
      this.figure = view.figure;
      this.frameWanted = view.figure !== null;
    }
    this.box = view.figure ? this.scene.bounds(view.figure) : null;
    const tpl = view.figure ? templateOfFigure(view.figure) : null;
    // Until it is known how far the hits are moved, the vehicle stands without them.
    const offset = tpl && s.fit && view.fits ? offsetSoon(tpl, view.placed) : NO_OFFSET;
    this.offset = offset ?? NO_OFFSET;
    // The plates, where the pack has them: which plate each hit struck (once per hit list), what struck each, and where
    // a hit on a turned turret lies on the turret at rest. The heat needs that too; the plates themselves are drawn when asked for.
    let plates: { list: Plate[]; counts: PlateCount[]; picked: number } | null = null;
    const list = platesOf(view.figure);
    const plated = !!list && list.length > 0;
    shownPlates = null;
    if (list && plated) {
      const unit = packUnitOf(view.figure)!;
      const names = namesOf(unit.game);
      // Where the turrets pointed: worked out over some frames, and again once its columns are here (null meanwhile).
      const aim = d ? aimSoon(d) : null;
      const key = [list, view.all, names, view.hits, aim, view.figure];
      if (!same(key, this.plateKey)) {
        const other = this.plateKey[0] !== list || this.plateKey[1] !== view.all || this.plateKey[2] !== names;
        if (other) this.plateAtHit = platesOfHits(view.all, list, names);
        if (other || this.plateKey[4] !== aim || this.plateKey[5] !== view.figure)
          this.atRest = d && view.set && aim ? restPoints(d, aim, view.set, view.all, list, this.plateAtHit, view.figure!) : NO_REST;
        this.plateCounts = plateCounts(view.hits, list, this.plateAtHit);
        this.plateKey = key;
      }
      if (s.plates) {
        const hover = usePlateHover.getState().plate;
        plates = { list, counts: this.plateCounts, picked: hover < list.length ? hover : -1 };
        shownPlates = { list, counts: this.plateCounts };
      }
    }
    // Near misses round the unit (docs/near-misses.md), beside or instead of the hits.
    const nm = useNearMiss.getState();
    const misses = nm.unitShow !== 'hits' && tpl && view.vehicle ? this.missesOf(d, view.vehicle.id, view.figure!, tpl, nm.unitRange, s) : null;
    if (nm.unitShow !== this.unitShown) {
      this.unitShown = nm.unitShow;
      this.frameWanted = view.figure !== null;
    }
    if (misses?.length && this.box) {
      // The camera frames the misses too: they lie metres round the figure.
      const b = missBounds(misses)!;
      const lift = -(tpl?.min[1] ?? 0);
      this.box = {
        minX: Math.min(this.box.minX, b.min[0]), minY: this.box.minY, minZ: Math.min(this.box.minZ, b.min[2]),
        maxX: Math.max(this.box.maxX, b.max[0]), maxY: Math.max(this.box.maxY, b.max[1] + lift), maxZ: Math.max(this.box.maxZ, b.max[2]),
      };
    }
    const built = this.scene.build({
      plates,
      misses,
      figure: view.figure ?? '',
      hits: nm.unitShow === 'misses' ? NO_HITS : offset ? shiftHits(plated ? hitsAtRest(view.hits, this.atRest) : view.hits, offset) : NO_HITS,
      look: { radius: s.radius, exposure: s.exposure, showPoints: s.showPoints, showHeat: s.showHeat, showArrows: s.showArrows, colourBy: s.colourBy, heatBy: s.heatBy },
      lut: this.lut,
      lutKey: this.lutKey,
      selected: s.selected,
    });
    // The painted surface: the GPU keeps it, a frame draws it as one instance (`frameBatches`).
    const surface = this.scene.surfaceMesh.shown;
    if (surface !== this.surface) {
      this.surface = surface;
      built[1] = true;
    }
    return built;
  }

  private unitShown: string = 'hits';
  private missKey: unknown[] = [];
  private missList: UnitMiss[] | null = null;

  /**
   * The near misses on the unit shown, placed round its figure: those whose victim's unit is this one (every person
   * for a person's figure) and which the filters let through, in the distance range. Kept while nothing they come from changes.
   */
  private missesOf(d: Dataset | null, vehicle: string, figure: string, tpl: { min: Vec3; max: Vec3 }, range: [number, number] | null, f: UnitPick): UnitMiss[] | null {
    const set = d ? nearMissesSoon(d) : null;
    if (!set) return null;
    const keep = areaKeep();
    const key = [set, vehicle, figure, range?.[0], range?.[1], f.matches, f.shooters, f.weapons, f.areaBy, keep];
    if (same(key, this.missKey)) return this.missList;
    this.missKey = key;
    const own = missesOnUnit(set.misses, vehicle, figure, f, keep).filter((m) => !range || (m.distance >= range[0] && m.distance <= range[1]));
    const centre: Vec3 = [(tpl.min[0] + tpl.max[0]) / 2, (tpl.min[1] + tpl.max[1]) / 2, (tpl.min[2] + tpl.max[2]) / 2];
    this.missList = unitMisses(own, { centre, groundY: tpl.min[1] });
    return this.missList;
  }

  /**
   * The hit analysis's vehicle (docs/vehicle-hits.md): its model's plates in the colours the worker's metric gives,
   * its hits' marks where they struck the plates at rest. Everything here was made when the worker answered; the
   * frame only hands it on.
   */
  private massZero: { list: Plate[]; counts: PlateCount[] } | null = null;
  /** The marks as disc instances (absolute, and moved to the frame's origin), made when the marks change. */
  private marksAbs: Float32Array | null = null;
  private marksRel = new Float32Array(0);
  private markCount = 0;
  private marksKey: unknown[] = [];
  private surface: FigureMesh | null = null;
  private readonly surfaceAt = new Float32Array(INSTANCE_STRIDE);
  private readonly batchList: FigureBatch[] = [];

  private buildMass(mass: HitMassState): [VehicleFrame, boolean] {
    const s = useVehicleStore.getState();
    const figure = mass.figure;

    if (figure !== this.figure) {
      this.figure = figure;
      this.frameWanted = figure !== null;
    }
    shownPlates = null;
    if (!figure) {
      this.surface = null;
      this.markCount = 0;
      return this.scene.build({ figure: '', hits: [], look: { radius: s.radius, exposure: s.exposure, showPoints: s.showPoints, showHeat: false, showArrows: false, colourBy: 'outcome' }, lut: this.lut, lutKey: this.lutKey, selected: null });
    }
    this.box = this.scene.bounds(figure);
    this.offset = [0, 0, 0];
    const list = platesOf(figure);
    let plates: { list: Plate[]; counts: PlateCount[]; picked: number; colours: Float32Array | null } | null = null;
    if (list && list.length) {
      if (this.massZero?.list !== list) this.massZero = { list, counts: list.map(() => ({ hits: 0, through: 0, stopped: 0, ricochet: 0, kills: 0 })) };
      const hover = usePlateHover.getState().plate;
      const picked = hover >= 0 && hover < list.length ? hover : mass.plate;
      plates = { list, counts: this.massZero.counts, picked, colours: mass.colours };
      shownPlates = { list, counts: this.massZero.counts };
    }
    // The heat painted on the surface where it is shown (the worker made it, the GPU has it), else the plates.
    const heat = mass.layer === 'heat' && mass.heatMesh ? mass.heatMesh : null;
    const [frame, changed0] = this.scene.build({
      plates,
      figure,
      hits: NO_HITS,
      marks: mass.drawn ?? NO_MARKS,
      marksDrawn: false,
      noSurface: heat !== null,
      look: { radius: s.radius, exposure: s.exposure, showPoints: s.showPoints, showHeat: false, showArrows: false, colourBy: 'outcome' },
      lut: this.lut,
      lutKey: this.lutKey,
      selected: s.selected,
    });
    let changed = changed0;
    const surface = heat ?? this.scene.surfaceMesh.shown;
    if (surface !== this.surface) {
      this.surface = surface;
      changed = true;
    }
    const lift = this.scene.lift;
    const drawn = mass.showMarks && s.showPoints ? (mass.drawn ?? NO_MARKS) : NO_MARKS;
    const mk = [drawn, lift, s.selected];
    if (!same(mk, this.marksKey)) {
      this.marksKey = mk;
      const sel = s.selected;
      const places: MarkPlace[] = drawn.map((m) => {
        const picked = sel !== null && m.hit.id === sel.id;
        const r = (m.r ?? 0.02) * (picked ? 1.8 : 1);
        return { p: m.p, n: m.n ?? [0, 1, 0], colour: picked ? WHITE : (m.colour ?? WHITE), r };
      });
      this.marksAbs = places.length ? markInstances(places, lift, this.marksAbs ?? undefined) : null;
      this.markCount = places.length;
      changed = true;
    }
    return [frame, changed];
  }

  /**
   * The figure batches the frame draws (the painted surface; in the hit analysis its marks too), their positions
   * moved to `origin` (`FrameParams.viewProjRel`). Only the marks' places are copied a frame - the meshes are on
   * the GPU already.
   */
  frameBatches(origin: ArrayLike<number>): FigureBatch[] | null {
    surfaceInstance(0, this.surfaceAt);
    this.surfaceAt[0] -= origin[0];
    this.surfaceAt[1] -= origin[1];
    this.surfaceAt[2] -= origin[2];
    let rel: Float32Array | null = null;
    if (this.marksAbs && this.markCount) {
      const need = this.markCount * INSTANCE_STRIDE;
      if (this.marksRel.length < need) this.marksRel = new Float32Array(need);
      rel = this.marksRel;
      rel.set(this.marksAbs.subarray(0, need));
      for (let i = 0; i < need; i += INSTANCE_STRIDE) {
        rel[i] -= origin[0];
        rel[i + 1] -= origin[1];
        rel[i + 2] -= origin[2];
      }
    }
    return batchesOf(this.surface, this.surfaceAt, rel, this.markCount, this.batchList);
  }

  /**
   * A click at canvas pixel (x, y) of a w x h canvas: the hit drawn nearest
   * it is selected (its card opens), or the selection cleared when none is.
   * `viewProj` is the view's world-to-clip matrix (OpenGL depth, mirror in).
   */
  click(x: number, y: number, w: number, h: number, viewProj: Float32Array): void {
    const m = viewProj;
    const project = (px: number, py: number, pz: number): [number, number] | null => {
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 1e-6) return null;
      const cx = (m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw;
      const cy = (m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw;
      return [((cx + 1) / 2) * w, ((1 - cy) / 2) * h];
    };
    useVehicleStore.getState().patch({ selected: this.scene.pick(project, [x, y]) });
  }

  /**
   * The pointer at canvas pixel (x, y) (null: off the canvas): the plate under it is the one the overlay names and the
   * view lights. Only while plates are shown, and only when the pointer moved.
   */
  hover(at: { x: number; y: number } | null, w: number, h: number, viewProj: Float32Array): void {
    const shown = shownPlates;
    const was = usePlateHover.getState().plate;
    if (!shown || !at) {
      this.hoverAt = null;
      if (was !== -1) usePlateHover.setState({ plate: -1 });
      return;
    }
    // Asked again when the pointer moved two pixels or more, at most every 40 ms.
    const now = performance.now();
    if (this.hoverAt && (Math.abs(this.hoverAt.x - at.x) + Math.abs(this.hoverAt.y - at.y) < 2 || now - this.hoverT < 40)) return;
    this.hoverAt = { x: at.x, y: at.y };
    this.hoverT = now;
    const m = viewProj;
    const lift = this.scene.lift;
    const project = (px: number, py: number, pz: number): [number, number, number] | null => {
      py += lift;
      const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (cw <= 1e-6) return null;
      const cx = (m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw;
      const cy = (m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw;
      return [((cx + 1) / 2) * w, ((1 - cy) / 2) * h, cw];
    };
    const i = plateAt(shown.list, project, [at.x, at.y]);
    if (i !== was) usePlateHover.setState({ plate: i });
  }

  /** Whether the view should frame the vehicle (a new one is shown); asked once. */
  takeFrameRequest(): boolean {
    if (!this.frameWanted || !this.box) return false;
    this.frameWanted = false;
    return true;
  }

  /**
   * Frames the vehicle: from the front left and a little above unless the
   * view is kept, as close as the whole of it fits however the turntable
   * turns it - its longest side across the view, its height (and, seen from
   * above, its length) up it.
   */
  frameCamera(cam: FlyCamera, fovDeg: number, aspect: number, mirror: [number, number, number], keep: boolean): void {
    const b = this.box;
    if (!b) return;
    // From ahead and to the left (yaw 130: looking back along -x, towards +z).
    if (!keep) cam.setOrientationDegrees(130, -18);
    const across = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    const height = b.maxY - b.minY;
    const p = Math.abs(cam.pitch);
    const tv = Math.tan((fovDeg * Math.PI) / 360);
    const th = tv * Math.max(0.2, aspect);
    const up = 0.5 * (height * Math.cos(p) + across * Math.sin(p)) * 1.1;
    const side = 0.5 * across * 1.05;
    // The near half of the vehicle is nearer the eye than its middle: back off by a quarter of it.
    const dist = Math.max(up / tv, side / th) + across * 0.25;
    const f = cam.forward(this.fwd);
    const cx = ((b.minX + b.maxX) / 2) * mirror[0], cy = ((b.minY + b.maxY) / 2) * mirror[1], cz = ((b.minZ + b.maxZ) / 2) * mirror[2];
    cam.position.set(cx - f.x * dist, cy - f.y * dist, cz - f.z * dist);
    cam.speed = Math.max(0.5, across * 0.5);
    cam.focusDistance = dist;
    cam.orthoHeight = 2.2 * Math.max(up, side / Math.max(0.2, aspect));
    cam.moved = true;
  }

  /**
   * Keeps the camera on its circle round the vehicle's middle, looking at it,
   * at the distance it is at; turns it round while the turntable is on.
   * `mirror` is the view's axis mirror (display = world x mirror). True when
   * the camera moved.
   */
  orbit(cam: FlyCamera, dt: number, mirror: [number, number, number]): boolean {
    const b = this.box;
    if (!b) return false;
    const s = useVehicleStore.getState();
    const cx = ((b.minX + b.maxX) / 2) * mirror[0];
    const cy = ((b.minY + b.maxY) / 2) * mirror[1];
    const cz = ((b.minZ + b.maxZ) / 2) * mirror[2];
    const size = Math.max(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ, 0.5);
    if (s.turntable && s.spin !== 0) cam.yaw += ((s.spin * Math.PI) / 180) * Math.min(dt, 0.1);
    const dist = Math.max(size * 0.3, Math.min(size * 20, cam.position.distanceTo(new Vector3(cx, cy, cz))));
    const f = cam.forward(this.fwd);
    const x = cx - f.x * dist, y = cy - f.y * dist, z = cz - f.z * dist;
    const moved = Math.abs(x - cam.position.x) + Math.abs(y - cam.position.y) + Math.abs(z - cam.position.z) > 1e-6;
    if (moved) {
      cam.position.set(x, y, z);
      cam.moved = true;
    }
    return moved;
  }
}

const NO_HITS: VehicleHit[] = [];
const NO_OFFSET: Vec3 = [0, 0, 0];
const NO_REST = new Map<number, Vec3>();
const NO_MARKS: NonNullable<Parameters<VehicleScene['build']>[0]['marks']> = [];

function same(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * The hits on turret and gun plates with their points where the model holds those plates at rest: the victim's turret
 * yaw and gun elevation at the hit (`aim.ts`, from its row then) turned back about the figure's turret and trunnion.
 */
function restPoints(d: Dataset, aim: Aim, set: NonNullable<ReturnType<typeof vehicleView>['set']>, hits: VehicleHit[], list: Plate[], at: Map<number, number>, figure: string): Map<number, Vec3> {
  const out = new Map<number, Vec3>();
  const t = templateOfFigure(figure);
  const turret = t?.joints?.find((j) => j.kind === 'yaw' && j.parent < 0)?.pivot ?? null;
  const gun = t?.joints?.find((j) => j.kind === 'pitch')?.pivot ?? null;
  if (!turret) return out;
  const places = placesOf(d, set);
  const now: AimNow = { yaw: NaN, pitch: NaN };
  for (const h of hits) {
    const i = at.get(h.id) ?? -1;
    if (i < 0 || !h.local || !/^(turret|gun)/.test(list[i].part)) continue;
    const row = places.rows[h.id * 2] ?? -1;
    if (row < 0) continue;
    aim.at(row, h.time, now);
    if (!Number.isFinite(now.yaw)) continue;
    out.set(h.id, atRest(h.local, list[i].part, now.yaw, now.pitch, turret as Vec3, gun as Vec3 | null));
  }
  return out;
}
