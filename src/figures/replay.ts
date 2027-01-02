/**
 * Box replay with figures: each live box becomes the figure of what it is -
 * a soldier on foot, the tank someone is driving, the aircraft a Tacview track
 * is - at its place, heading and (for aircraft) pitch and roll, in its box's
 * colour. What the data does not say anything about stays a box, or, when the
 * data is of people, becomes a soldier.
 *
 * What each person is comes from the dataset's own columns: name-like columns
 * (Name, Vehicle, Unit, Model...) are matched against the catalogue, type-like
 * ones (Type, Class, Icon...) against the class rules. The answer is cached
 * per label, so a frame costs the placing only.
 *
 * A swing-wing aircraft is drawn at the sweep its speed calls for: spread when
 * slow, swept when fast, between them its usual sweep. The speed is the
 * data's own (a Mach, TAS, IAS or speed column), else the distance between
 * its samples over the time between them.
 */

import { unitColumns, unitFigureAt, unitTypeText, type UnitColumns } from './unitFigures';
import { unitsPerMetreOf } from '../data/worldUnits';
import { PERSON_STRIDE } from '../render/peopleThrough';
import { VertexBuffer } from '../race/geometry';
import type { AttributeColumn, Dataset } from '../state/types';
import { lookSkin, noteSkinSize, type SkinRef } from './skinLayout';
import { lookFor, lookMode, sceneLookContext, sceneLookStamp } from './looks';
import { CUBE_STRIDE } from '../data/tracks';
import { CATALOG } from './catalog';
import { finish, newKit, placeFrame, poseFrame, TemplateCache, type Template } from './kit';
import { ring } from './parts';
import { wingmanOffset } from './formation';
import { planesAt } from '../data/squadrons';
import { recordedAnimAt, recordedAnimsSoon, type RecordedAnims } from './recordedAnims';
import { heldFigure, loadPackFigures, modelPackIndexStamp, ownGameModel, ownGameModelNamed, packFigureFailure, packFigureIndexed, packFigurePending, packFigureSource, packGameOf, packItemFigure } from './figurepack';
import { builtFigure, packModelFailed } from './packModels';
import { registerTemplateHolder } from './meshBudget';
import { buildAt, detailLevelHeld, FINE_FROM_PX, fineFromFor, fineHeld, FULL_FROM_PX, ITEM_FULL_PX, type DetailLevel } from './detail';
import { chooseModel, FIGURES_ONLY, modelChoiceOf, modelChoiceStamp } from './modelChoice';
import { operatorOf, operatorSlug } from './operators';
import { gearUpPitch, hasJoints, InstanceBatches, meshOf, NO_PITCH, spinPitch, type FigureMesh } from './instances';
import { legWord } from './meshVertices';
import { GEAR_UP_HELI, GEAR_UP_PLANE, gearUpRows } from './gearstate';
import { aimSoon, type Aim, type AimNow } from './aim';
import { addTurretParts, mountKeys, mountsSoon, type FlashSink } from './mounts';
import { ballAlpha, ballMesh, muzzleFlash } from '../render/weapons';
import { cameraTracks } from '../render/lookAids';
import type { Frame3, Vec3 } from '../race/geometry';
import { frameOfQuat, MotionModel } from './motion';
import { figureFor, heroColumnName, HERO_COLUMN } from './match';
import { SWING_MACH } from './specs/swing';
import { classify, Domain, isEffectDomain, noseOnFlight, packWord, WORD_BASE, WORD_DEAD, WORD_MOVING } from './symbolClass';
import { deadAt, deadSince, deathsSoon, type Deaths } from '../data/deaths';
import { looksOut, rideAt, ridersSoon, seatIn, type Riders } from '../data/riders';
import { seatHeight, seatsOf } from './cabin';
import { ridePlace } from './ridePlace';
import { ACTION, climbArms, climbPhase, gaitWord, itemAway, movingFigure, packRigOf, poseWord, reachBits, SEAT, sitHeight, sitWord, speedQ, stanceWord, USUAL_LEG_M, WEAPON, type SeatCode, type TeamTint } from './personRig';
import { beamMesh, beamOn, beamWords, type HeldLight } from './gunBeams';
import { heldItemsFor, type HeldItems } from './heldItems';
import { CLIMB_COLUMNS, ZIPLINE_COLUMNS, CUFFED_COLUMNS, SURRENDER_COLUMNS, WEAPON_LASER_COLUMNS, WEAPON_LIGHT_COLUMNS } from '../data/postureColumns';
import { climbColumn, CLIMB_S, flagColumn, heldArms, weaponArms, armCodes, armsBetween, armsWithNew, changeAt, shotFrom, ARMS_S, HANDS_UP_S } from './personActions';
import { personMotions, personNow, stanceCode, postureColumns, type PersonMotions, type PersonTrack, type PostureColumns } from './personMotion';
import type { Stance } from './infantry';
import { actionAt, actionsSoon, letGo, SLASHES, swingArms, THROWS, type PersonActions } from './personActions';
import { actionsAbout, clipActionsSoon, type ClipActions } from '../match/clipActions';
import { anyClips, clipsComing, clipsFor, holdsByClips, personClipsFor, personClipsHere } from './clipSets';
import { splitHeld } from './heldName';
import { matchOfRow, whoseColumn } from '../data/matchRows';
import { saidRowsSoon } from '../data/saidRows';
import { personState, type PersonPoser } from './peoplePose';
import type { ClipLimbs, Limbs } from './limbMarks';
import { feetAt, feetSteps, peopleTrackSteps, styleColumns, type PeopleTrack, type Step, type StyleColumns } from './peopleTrack';
import { POSE_WORDS } from './clipFigure';
import { poseStore } from './poseStore';
import { clipPoses, clipWords, type ClipPoses } from './clipWords';
import { catalogItem } from './unitcatalog';
import { factsOf } from '../match/abilityShown';
import { ringLevel, teamTintLevel } from '../ui/teamTint';
import { peopleMove } from '../ui/peopleMove';
import { itemFigure, reachFor } from './itemFigure';
import { personRows } from '../data/flight';
import { FRESH, markSlicePending, runSlice, sliceLeft, type SliceJob } from '../data/slices';
import { wreckColour } from './wreck';
import { chaffMetres, decoyAlpha, farLook, glyphPx } from '../render/symbols/lod';
import { dartMesh } from '../render/symbols/darts';
import type { Kitbag } from './infantry';
import { carryOfWeapon, hiddenRow, loadoutColumns, loadoutFigure, tacticalColumns, tacticalFigure, tacticalKey, textAt, type LoadoutColumns, type TacticalColumns } from './tactical';
import { drawPlacedGadgets } from './gadgetLayer';
import { LEAN_MAX, leanFrom, posed, stanceFrom } from './posture';
import { motionOn } from '../ui/motion';
import { cell, type RowRead } from '../data/packed';

export const NAME_COLUMN = /^(name|hero|agent|vehicle|vehicle.?name|unit|unit.?name|unit.?type|model|aircraft|plane|tank|ship|craft|loadout|kit|figure)$/i;
/**
 * A column naming the agent a player wears (Counter-Strike 2's pawn model, `ctm_sas`): only the game's own model of
 * it is drawn; without one the player stays the soldier with the gun the row names, as without the column.
 */
export const AGENT_COLUMN = /^agent$/i;
export const TYPE_COLUMN = /^(type|class|kind|category|icon|role|domain|vehicle.?type|vehicle.?class)$/i;
const MACH_COLUMN = /^mach(.?number)?$/i;
const TAS_COLUMN = /^(tas|true.?air.?speed)$/i;
const IAS_COLUMN = /^(ias|cas|indicated.?air.?speed|calibrated.?air.?speed)$/i;
const SPEED_COLUMN = /^(speed|air.?speed|ground.?speed|velocity|spd)\b/i;
const ALTITUDE_COLUMN = /^(altitude|alt|height.?asl)$/i;
const STANCE_COLUMN = /^(stance|posture|pose)$/i;
/**
 * A unit's team or faction, and its nation: what picks a model's look (`looks.ts`). `teamRaw` is the team the data
 * gave where the map-side correction (`data/teamSides.ts`) renumbered the teams 1 and 2: a team named `PAX` or `CN`
 * is only there then.
 */
const SIDE_COLUMN = /^(team|team.?name|team.?raw|side|faction|coalition|army|alliance)$/i;
const NATION_COLUMN = /^(country|nation|nationality)$/i;
const LEAN_COLUMN = /^(lean|leaning|peek)$/i;
/** Seconds a person takes to fall over. */
const FALL_S = 0.7;
/** How fast the legs of one who turns on the spot step, m/s. */
const STEP_ROUND = 0.3;
/** Seconds another item takes to come up. */
const SWAP_S = 0.4;
/** Item models by number. */
const ITEM_NUMBERS = new Map<string, number>();
function itemNumber(model: string): number {
  let n = ITEM_NUMBERS.get(model);
  if (n === undefined) ITEM_NUMBERS.set(model, (n = ITEM_NUMBERS.size));
  return n;
}
const FEET = { feet: 0, turning: 0 };
/** One finished pose: nothing mixed in. */
const STILL_POSES = { a: 0, b: 0, c: 0, wb: 0, wc: 0 };
const abilityFacts = (id: string) => factsOf(catalogItem(id));
/** Seconds of data time a change of stance takes to blend over, and the lean's time constant (figures without a rig). */
const POSE_BLEND = 0.2;
const LEAN_TAU = 0.08;

/** A swing wing's three states: spread (slow), its usual sweep, swept (fast). */
export type Sweep = 'spread' | 'mid' | 'swept';

/**
 * The sweep for a Mach: spread below `at[0]`, swept above `at[1]`, else the
 * middle. Once in a state it stays until the Mach is 0.03 past the threshold,
 * so a track flying at one doesn't flicker. Null when the Mach is unknown.
 */
export function sweepFor(mach: number, at: [number, number], prev: Sweep | null): Sweep | null {
  if (!Number.isFinite(mach)) return null;
  const band = 0.03;
  const lo = at[0] + (prev === 'spread' ? band : prev === 'mid' ? -band : 0);
  const hi = at[1] + (prev === 'swept' ? -band : prev === 'mid' ? band : 0);
  return mach < lo ? 'spread' : mach > hi ? 'swept' : 'mid';
}

/** The standard atmosphere at a height (metres): the speed of sound, m/s, and the density over sea level's. */
export function atmosphere(h: number): { sound: number; density: number } {
  const z = Number.isFinite(h) ? Math.max(-500, h) : 0;
  const t = z < 11000 ? 288.15 - 0.0065 * z : 216.65;
  const density = z < 11000 ? Math.pow(t / 288.15, 4.2559) : 0.2971 * Math.exp(-(z - 11000) / 6341.6);
  return { sound: 20.0468 * Math.sqrt(t), density };
}

/** A speed column's unit to metres a second, by its name ("Speed (km/h)", "speed_kts"). */
function speedUnit(name: string): number {
  if (/km.?h|kph/i.test(name)) return 1 / 3.6;
  if (/kn|kts?\b|knot/i.test(name)) return 0.514444;
  if (/mph/i.test(name)) return 0.44704;
  return 1;
}

export interface FigureReplayOptions {
  /** Data units a figure's metre takes: 1 is true size in data of metres. */
  scale: number;
  /** What an unknown thing becomes: a soldier (data of people), or a box. */
  unknown: 'soldier' | 'box';
  /**
   * The smallest a figure is drawn, in pixels along its longest side, as
   * Tacview draws them: true size up close, and further off grown just enough
   * to stay this big on screen. 0 or absent: always `scale`.
   */
  minPixels?: number;
  /** From how long on screen a full-detail model's finest build is drawn (`detail.ts` FINE_FROM_PX; raised while frames run late). */
  finePx?: number;
  /** From how long on screen a figure is drawn in its full build (`detail.ts` FULL_FROM_PX; raised while the frame draws too much). */
  fullPx?: number;
  /** Data units a pixel covers at a point (the camera's distance to it over the focal length in pixels). */
  pixelSize?: (x: number, y: number, z: number) => number;
  /** Each box's attitude, x y z w (from `MotionRefiner`), and 1 in `posed` where it has one. */
  poses?: Float32Array;
  posed?: Uint8Array;
  /** The playhead, seconds: where turrets and guns point now (`aim.ts`). Absent: as built. */
  time?: number;
  /** Far off (`render/symbols/lod.ts`): 0 figure, 1 arrow, 2 symbol; absent: figures only. */
  farMode?: number;
  /** Units out of sight are held where last seen rather than faded out (`TeamSettings.fogMode` 'off'). */
  fogOff?: boolean;
  /** Below this many pixels long at true size a unit is a symbol. */
  symbolThreshold?: number;
  symbolPx?: number;
  /** Each cube's position in double precision, x y z a cube (`MotionRefiner.exact`); the cube's own otherwise. */
  exact?: Float64Array;
  /**
   * Write the figures' positions relative to this point, for a view relative
   * to it (`FrameParams.viewProjRel`): worked out in double precision and only
   * then rounded, they keep their centimetres however far out the scene is.
   * Glyphs, darts' hit boxes and picking stay absolute.
   */
  origin?: ArrayLike<number>;
  /** The session on show (-1 for all): a tactical table's placed gadgets are drawn for it (`gadgetLayer.ts`). */
  session?: number;
  /** What else is drawn as instances with the figures: a replay's reinforced walls and barricades (`render/levelDamage.ts`). */
  extra?: (batches: InstanceBatches) => void;
}

/** Where a wingman flies from its leader, a frame's scratch. */
const wingAt = [0, 0, 0];

/** `fr` moved by minus `o`, for the instance buffers. */
function relativeFrame(fr: Frame3, o: ArrayLike<number> | undefined): Frame3 {
  return o ? { ...fr, o: [fr.o[0] - o[0], fr.o[1] - o[1], fr.o[2] - o[2]] } : fr;
}

/** The darts, one shape a domain (`render/symbols/darts.ts`). */
const DARTS = dartMesh();

/**
 * The ring on the ground under a person in their team's colour (the Team colour setting, `ui/teamTint.ts`): read
 * from far off and through the level's see-through walls even where a pack model's own look keeps its colours.
 * Strong: 0.5 m across its outside, subtle a thin one; a person of no team takes the neutral grey as their figure does.
 */
const RING_RADIUS = 0.5;
let teamRings: [FigureMesh, FigureMesh] | null = null;
export function teamRingMesh(level: 1 | 2): FigureMesh {
  if (!teamRings) {
    const build = (inner: number): FigureMesh => {
      const k = newKit();
      ring(k.team, k.fr, 0, 0, 0.015, RING_RADIUS, [0.92, 0.92, 0.92], 1, 28, inner);
      return meshOf(finish(k, 'ground'));
    };
    teamRings = [build(RING_RADIUS * 0.86), build(RING_RADIUS * 0.7)];
  }
  return teamRings[level - 1];
}
/** A unit's model is a dart below this many pixels long at true size ("At a distance: arrow"). */
const CPU_DART_PX = 3;

/** How long a stand-in and the model taking its place are drawn together. */
const SWAP_MS = 350;
/** A unit whose model takes longer than this to come shows as its stand-in meanwhile: better a plain figure than nobody there. */
const STAND_IN_AFTER_MS = 5000;

const aimNow: AimNow = { yaw: NaN, pitch: NaN };

/** The longest side of a template, metres. */
function longest(t: Template): number {
  return Math.max(t.max[0] - t.min[0], t.max[1] - t.min[1], t.max[2] - t.min[2], 0.1);
}

/**
 * The game a dataset is of, as the model packs tell it (`packGameOf` over its name columns, as `FigureReplay` asks):
 * null when no pack has its units, or before the packs' index is here.
 */
export function dataPackGame(d: Dataset): string | null {
  const names = d.attrs.filter((a) => a.kind === 'category' && a.categories && NAME_COLUMN.test(a.name.trim()));
  return packGameOf(names.flatMap((a) => a.categories ?? []));
}

/** The R6 model pack's game name (`model-pack.json` `game`). */
const R6_PACK = 'r6siege';

/** A Siege operator's own model from the R6 pack, by the operator's name; undefined where the pack has none. */
export function operatorModel(name: string): string | undefined {
  const op = operatorOf(name);
  if (!op) return undefined;
  const slug = operatorSlug(op.name);
  for (const x of [ownGameModel(R6_PACK, slug), ownGameModelNamed(R6_PACK, op.name), ownGameModelNamed(R6_PACK, name)]) if (x && CATALOG[x]) return x;
  return undefined;
}

/** A figure as its own clips move it: the mesh to draw, the instance's words, and the same for the marks on it. */
interface OwnMove {
  mesh: FigureMesh;
  words: ReturnType<typeof clipWords>;
  limbs: ClipLimbs;
  /** The lights and lasers of their weapon that are on. */
  beams?: HeldLight[];
}

/** `data`: the poses from the texture's joint `base` on; the figure's own at `at` in them. */
function ownMove(mesh: FigureMesh, base: number, at: number, poses: ClipPoses, tint: TeamTint, data: Uint16Array): OwnMove {
  const words = clipWords(base + at, poses, tint);
  return { mesh, words, limbs: { up: [words.up[0] - base, words.up[1], words.up[2]], yaw: words.yaw, pitch: words.pitch, data } };
}

export class FigureReplay {
  private dataset: Dataset | null = null;
  private names: AttributeColumn[] = [];
  private types: AttributeColumn[] = [];
  /** Per name column: whether it holds hero names (Dota 2's "Crystal Maiden": `heroColumnName`). */
  private heroCols: boolean[] = [];
  /** Whether every name column is an agent column (`AGENT_COLUMN`) and nothing else says what the rows are. */
  private agentOnly = false;
  private roll: AttributeColumn | null = null;
  /** A close-quarters table's columns (`tactical.ts`): its rows are soldiers, drones and placed gadgets. */
  private tactical: TacticalColumns | null = null;
  /** How people stand and lean, where the data says (`posture.ts`). */
  private stanceCol: AttributeColumn | null = null;
  private leanCol: AttributeColumn | null = null;
  /** Hands up and hands bound, flags per row (`SURRENDER_COLUMNS`, `CUFFED_COLUMNS`): the arms' action while set. */
  private surrenderCol: RowRead | null = null;
  private cuffedCol: RowRead | null = null;
  /** Whether the lamp and the laser of the weapon in the hands are on, per row (`gunBeams.ts`). */
  private lightOn: Uint8Array | null = null;
  private laserOn: Uint8Array | null = null;
  /** On a ladder, per row (`CLIMB_COLUMNS`). */
  private climbCol: Uint8Array | null = null;
  private zipCol: RowRead | null = null;
  private weaponCol: ArrayLike<number> | null = null;
  /** What each person holds (`heldItems.ts`), with the packs' stamp it was worked out against. */
  private held: HeldItems | null = null;
  private heldStamp = -1;
  /** Held figures by person figure and item model (`heldKind`): the person's own where it holds none. */
  private readonly heldKinds = new Map<string, Map<string, string>>();
  /** Per person: the pose drawn, the one it is blending from and since when (data seconds), and its lean now. */
  private readonly poses = new Map<number, { kind: string; prev: string | null; since: number; lean: number; t: number }>();
  /** The data's speed: a Mach, or metres a second (`airspeed` true, `indicated` to be corrected for height). */
  private mach: AttributeColumn | null = null;
  private airspeed: { col: AttributeColumn; unit: number; indicated: boolean } | null = null;
  private altitude: AttributeColumn | null = null;
  /** Per person, the swing-wing state drawn last, the row it was worked out at, and the Mach then. */
  private readonly sweeps = new Map<number, { row: number; mach: number; state: Sweep | null }>();
  private readonly kinds = new Map<string, string | null>();
  /**
   * `kinds` by the rows' category numbers, where there are at most two name and type columns: asked
   * for every unit every frame, the labels joined into a key were most of the figures' frame time.
   */
  private readonly kindsByIndex = new Map<number, string | null>();
  /** Per person, where they were drawn last and which way they went: the heading when the data has none. */
  private readonly lastSeen = new Map<number, { x: number; z: number; yaw: number }>();
  /** A gun's muzzle flash (`mounts.ts` `gunfire` rows): a flame at the muzzle, among the figures' instances. */
  private readonly flash: FlashSink = (x, y, z, r, alpha) => {
    if (alpha > 0.01) muzzleFlash((o, rr, col, a) => this.batches.add(ballMesh(), { o, f: [1, 0, 0], r: [0, 0, 1], u: [0, 1, 0] }, rr, col, ballAlpha(a)), [x, y, z], r, alpha);
  };
  /** Per unit the build it was last drawn at: its `detailLevel`, and 4 when its finest (`detail.ts` holds both). */
  private detailHeld = new Map<number, number>();
  /** `detailHeld` of each other camera built for (`forCamera`: a video member's), kept apart from this view's. */
  private readonly heldBy = new Map<string, Map<number, number>>();
  private readonly templates = new TemplateCache();

  constructor() {
    // A build let go from the page's figure budget (`meshBudget.ts`) is let go here too, and built again when drawn.
    registerTemplateHolder(this);
  }

  /** Forgets the kinds built as `t` (let go from the figure budget): built again from its source when drawn next. */
  dropTemplate(t: Template): void {
    for (const kind of this.templates.dropValue(t)) {
      this.madeKinds.delete(kind);
      this.interim.delete(kind);
    }
    for (const [kind, s] of this.swaps) if (s.was === t) this.swaps.delete(kind);
  }
  /** Per person, how many times true size it was drawn last frame. */
  readonly drawnScale = new Map<number, number>();
  /** Each person's figure's length, m, as drawn last frame (where a numbered fire zone burns along it). */
  readonly drawnLength = new Map<number, number>();
  /** Every figure the last build drew: which box and row it stands for, its figure, where and how big. */
  /**
   * The units placed this frame. `shown`: drawn as the figure of `kind` itself - not only as a symbol, and not as the
   * stand-in a pack model is drawn as until it is here (what lies on a figure, its hit marks, waits for that).
   * `limbs`: a person who moves, by the built walk (`personRig.ts`) or their game's clips: how, for what lies on a limb.
   */
  readonly placed: { box: number; row: number; kind: string; fr: Frame3; scale: number; min: Vec3; max: Vec3; shown: boolean; limbs?: Limbs }[] = [];
  /** The living people of the last build, for their shapes behind walls (`render/peopleThrough.ts`: PERSON_STRIDE numbers each). */
  peopleDrawn = new Float32Array(0);
  peopleCount = 0;
  /** Per box of the last build, its figure ('' for none) - which are weapons, for their smoke. */
  kindsDrawn: string[] = [];
  /**
   * What is drawn as triangles placed on the CPU: the effects and weapons
   * the other layers add. The figures themselves are `batches`, GPU instances.
   */
  readonly tris = new VertexBuffer();
  /** The figures, as instances of meshes uploaded once (`instances.ts`). */
  readonly batches = new InstanceBatches();
  /** Place the figures' triangles on the CPU into `tris` instead, as before instancing: for comparing the two. */
  cpuPlace = false;
  /** The boxes that stay boxes, in the cube layout. */
  rest = new Float32Array(0);
  restCount = 0;
  /** The far-off glyphs of the last build: figure instances (`render/symbols/shaders.ts`). */
  readonly glyphs = { data: new Float32Array(64 * 16), count: 0 };
  /** The columns naming the units persons send out (`unitFigures.ts`), and their figures found. */
  private units: UnitColumns | null = null;
  private readonly unitKinds = new Map<string, string | null>();
  /** Per person: its symbol word without the moving bit (`symbolClass.ts`). */
  private readonly words = new Map<number, number>();
  /** The persons' sides the words were made with. */
  private wordTeams: Dataset['personTeam'] = null;
  /** Per person: when its first row is, for a decoy's age, and its last. */
  private readonly lives = new Map<number, [number, number]>();

  /** The symbol word for a row (cached per person). */
  wordOf(d: Dataset, row: number, kind: string | null): number {
    if (d !== this.dataset) this.attach(d);
    // The persons' sides are those of the session shown (`data/sessionTeams.ts`).
    if (d.personTeam !== this.wordTeams) {
      this.wordTeams = d.personTeam;
      this.words.clear();
    }
    const p = d.personId ? d.personId[row] : -1 - row;
    let w = this.words.get(p);
    if (w === undefined) {
      const team = d.personTeam && d.personId ? d.personTeam[d.personId[row]] : null;
      w = packWord(classify(kind, this.typeText(d, row)), team);
      this.words.set(p, w);
    }
    return w;
  }

  /** Whether a row's thing points its nose along its flight when fast (`noseOnFlight`): by its symbol word, cached per person. */
  noseOn(d: Dataset, row: number): boolean {
    if (d !== this.dataset) this.attach(d);
    const p = d.personId ? d.personId[row] : -1 - row;
    const w = this.words.get(p) ?? this.wordOf(d, row, this.kindOf(d, row));
    return noseOnFlight((w >>> 16) & 15);
  }

  /** When a person's first and last rows are: every person's, worked out in one pass the first time one is asked for. */
  private lifeOf(d: Dataset, p: number): [number, number] {
    if (!this.lives.size && d.time && d.personId) {
      for (let r = 0; r < d.count; r++) {
        const q = d.personId[r];
        const l = this.lives.get(q);
        if (!l) this.lives.set(q, [d.time[r], d.time[r]]);
        else {
          if (d.time[r] < l[0]) l[0] = d.time[r];
          if (d.time[r] > l[1]) l[1] = d.time[r];
        }
      }
    }
    return this.lives.get(p) ?? [0, 0];
  }

  private glyph(x: number, y: number, z: number, px: number, f: ArrayLike<number>, alpha: number, u: ArrayLike<number>, team: ArrayLike<number>, word: number): void {
    const g = this.glyphs;
    if ((g.count + 1) * 16 > g.data.length) {
      const next = new Float32Array(g.data.length * 2);
      next.set(g.data);
      g.data = next;
    }
    g.data.set([x, y, z, px, f[0], f[1], f[2], alpha, u[0], u[1], u[2], 0, team[0], team[1], team[2], -WORD_BASE - word], g.count * 16);
    g.count++;
  }

  /** The game the data is of, as the model packs tell it (`packGameOf`), and the packs' index it was told by. */
  private packGame: string | null = null;
  private packStamp = -1;
  private choiceStamp = -1;


  private notePerson(at: ArrayLike<number>, scale: number, colour: ArrayLike<number>, alpha: number): void {
    const o = this.peopleCount++ * PERSON_STRIDE;
    if (this.peopleDrawn.length < o + PERSON_STRIDE) {
      const next = new Float32Array(Math.max(16 * PERSON_STRIDE, this.peopleDrawn.length * 2));
      next.set(this.peopleDrawn);
      this.peopleDrawn = next;
    }
    this.peopleDrawn.set([at[0], at[1], at[2], scale, colour[0], colour[1], colour[2], alpha], o);
  }

  /** The data was unloaded: nothing of it is kept here. */
  release(): void {
    if (!this.dataset) return;
    this.batches.reset();
    this.attach({ count: 0, attrs: [], personId: null, teamId: null, teamLabels: [], sessionId: null, personLabels: [] } as unknown as Dataset);
    this.dataset = null;
    this.gearRows = undefined;
    this.frameDeaths = null;
    this.frameActions = null;
    this.frameAnims = null;
    this.frameClips = null;
    this.framePeople = null;
    this.detailHeld.clear();
    this.heldBy.clear();
    this.placed.length = 0;
  }

  private attach(d: Dataset): void {
    this.dataset = d;
    // The figures only the match before had.
    this.batches.prune();
    this.packStamp = -1;
    this.kinds.clear();
    this.kindsByIndex.clear();
    this.words?.clear();
    this.lives?.clear();
    this.specials.clear();
    this.lastSeen.clear();
    this.sweeps.clear();
    const cats = d.attrs.filter((a) => a.kind === 'category' && a.categories);
    this.tactical = tacticalColumns(d);
    this.loadout = this.tactical ? null : loadoutColumns(d);
    this.lastGun.clear();
    this.lastKind.clear();
    this.stanceCol = d.attrs.find((a) => STANCE_COLUMN.test(a.name.trim())) ?? null;
    this.stanceOf = this.stanceCol && this.stanceCol.kind === 'category' ? (this.stanceCol.categories ?? []).map((c) => stanceFrom(c)) : null;
    this.leanCol = d.attrs.find((a) => LEAN_COLUMN.test(a.name.trim())) ?? null;
    const flag = (names: readonly string[]) => flagColumn(d.attrs.find((a) => names.includes(a.name.trim().toLowerCase())));
    this.surrenderCol = flag(SURRENDER_COLUMNS);
    this.cuffedCol = flag(CUFFED_COLUMNS);
    const on = [WEAPON_LIGHT_COLUMNS, WEAPON_LASER_COLUMNS].map((names) => d.attrs.find((a) => names.includes(a.name.trim().toLowerCase())));
    const holder = on.some(Boolean) ? whoseColumn(d) : null;
    [this.lightOn, this.laserOn] = on.map((c) => beamWords(c, d.count, holder?.data ?? null, holder?.count ?? 1));
    this.zipCol = flag(ZIPLINE_COLUMNS);
    const whose = d.attrs.some((a) => (CLIMB_COLUMNS as readonly string[]).includes(a.name.trim().toLowerCase())) ? whoseColumn(d) : null;
    this.climbCol = whose && climbColumn(d.attrs, whose.data, whose.count);
    this.weaponCol = armCodes(d.attrs);
    this.heldStamp = -1;
    this.held = null;
    this.heldKinds.clear();
    this.peopleTracks.clear();
    this.feet.clear();
    this.peopleJobs.clear();
    this.styles = null;
    this.poses.clear();
    this.posture = undefined;
    this.names = cats.filter((a) => NAME_COLUMN.test(a.name.trim()));
    this.heroCols = this.names.map((a) => HERO_COLUMN.test(a.name.trim()));
    this.sideCols = cats.filter((a) => SIDE_COLUMN.test(a.name.trim()));
    this.nationCol = cats.find((a) => NATION_COLUMN.test(a.name.trim())) ?? null;
    this.teamOf = d.teamId && d.teamLabels.length ? { id: d.teamId, labels: d.teamLabels } : null;
    this.lookCache.clear();
    this.types = cats.filter((a) => TYPE_COLUMN.test(a.name.trim()));
    this.units = unitColumns(d);
    this.unitKinds.clear();
    this.agentOnly = this.names.length > 0 && !this.types.length && !this.tactical && this.names.every((a) => AGENT_COLUMN.test(a.name.trim()));
    this.roll = d.attrs.find((a) => a.kind !== 'category' && /^roll$/i.test(a.name.trim())) ?? null;
    const num = (re: RegExp) => d.attrs.find((a) => a.kind !== 'category' && re.test(a.name.trim())) ?? null;
    this.mach = num(MACH_COLUMN);
    const tas = num(TAS_COLUMN);
    const ias = num(IAS_COLUMN);
    const speed = num(SPEED_COLUMN);
    this.airspeed = tas ? { col: tas, unit: 1, indicated: false } : ias ? { col: ias, unit: 1, indicated: true } : speed ? { col: speed, unit: speedUnit(speed.name), indicated: false } : null;
    this.altitude = num(ALTITUDE_COLUMN);
  }

  /** Columns that say a unit's team or faction, and its nation (a model's look is picked by them: `looks.ts`). */
  private sideCols: AttributeColumn[] = [];
  private nationCol: AttributeColumn | null = null;
  /** The recording's own team column (the mapping's `team`), when it has one. */
  private teamOf: { id: Uint16Array; labels: string[] } | null = null;
  /** Per model atlas, the look picked for each combination of side and nation values (category indices). */
  private readonly lookCache = new Map<SkinRef, Map<string, SkinRef | undefined>>();
  private lookStamp = '';

  /**
   * The atlas a unit of a model with looks is drawn with (`looks.ts`): by its team or faction, the level's climate,
   * its nation; undefined for a model without looks (its mesh's own).
   */
  private lookOf(ref: SkinRef | undefined, row: number): SkinRef | undefined {
    if (!ref?.looks?.length) return undefined;
    const ctx = sceneLookContext();
    const stamp = `${lookMode()}|${sceneLookStamp()}`;
    if (stamp !== this.lookStamp) {
      this.lookStamp = stamp;
      this.lookCache.clear();
    }
    const cat = (c: AttributeColumn) => (row >= 0 ? cell(c, row) : -1);
    const team = this.teamOf && row >= 0 ? this.teamOf.id[row] : -1;
    const key = `${team}|${this.sideCols.map(cat).join(',')}|${this.nationCol ? cat(this.nationCol) : -1}`;
    let byKey = this.lookCache.get(ref);
    if (!byKey) this.lookCache.set(ref, (byKey = new Map()));
    if (byKey.has(key)) return byKey.get(key);
    const name = (c: AttributeColumn) => (row >= 0 ? (c.categories?.[cell(c, row)] ?? '') : '');
    const teams = this.sideCols.map(name);
    if (team >= 0 && this.teamOf!.labels[team]) teams.push(this.teamOf!.labels[team]);
    const got = lookFor(ref, { ...ctx, teams, ...(this.nationCol ? { nation: name(this.nationCol) } : {}) }, lookSkin);
    byKey.set(key, got);
    return got;
  }

  /** The Mach a row's data gives, NaN when it has none. */
  private machAt(row: number): number {
    const v = (c: AttributeColumn | null) => (c ? cell(c, row) : NaN);
    const m = v(this.mach);
    if (Number.isFinite(m)) return m;
    const air = atmosphere(v(this.altitude));
    if (this.airspeed) {
      const s = v(this.airspeed.col) * this.airspeed.unit;
      if (Number.isFinite(s)) return (this.airspeed.indicated ? s / Math.sqrt(air.density) : s) / air.sound;
    }
    return NaN;
  }

  /**
   * A figure's name at the sweep its speed calls for: `<kind>@spread` or
   * `<kind>@swept` for a swing-wing aircraft, else the kind itself. The speed
   * is the row's own, else the distance from the person's row before over the
   * time between; without either the figure keeps its usual sweep.
   */
  sweptKind(d: Dataset, row: number, kind: string): string {
    const at = SWING_MACH.get(kind);
    if (!at || row < 0) return kind;
    if (d !== this.dataset) this.attach(d);
    const person = d.personId ? d.personId[row] : -1 - row;
    const last = this.sweeps.get(person);
    if (last && last.row === row) return named(kind, last.state);
    let mach = this.machAt(row);
    if (!Number.isFinite(mach) && last && d.time && d.personId && (!d.sessionId || d.sessionId[row] === d.sessionId[last.row])) {
      const dt = Math.abs(d.time[row] - d.time[last.row]);
      if (dt > 0 && dt <= 30) {
        const units = unitsPerMetreOf(d);
        const dist = Math.hypot(d.px[row] - d.px[last.row], d.py[row] - d.py[last.row], d.pz[row] - d.pz[last.row]) / units;
        mach = dist / dt / atmosphere(this.altitude ? cell(this.altitude, row) : NaN).sound;
      } else mach = last.mach;
    } else if (!Number.isFinite(mach) && last) mach = last.mach;
    const state = sweepFor(mach, at, last?.state ?? null) ?? last?.state ?? null;
    this.sweeps.set(person, { row, mach, state });
    return named(kind, state);
  }

  /** A table that names each soldier's gun (`loadoutColumns`), and the gun class each person last held. */
  private loadout: LoadoutColumns | null = null;
  private readonly lastGun = new Map<number, Kitbag>();

  /** The figure of a person the data says nothing more of: the soldier with the gun the row names (`loadoutKind`), else the plain soldier. */
  soldierKind(d: Dataset, row: number): string {
    if (d !== this.dataset) this.attach(d);
    return (row >= 0 && this.loadout ? this.loadoutKind(d, row) : null) ?? 'soldier';
  }

  /** A soldier's figure by the gun the row has them hold, and their side's band; the last gun's while they hold a knife or a grenade. */
  private loadoutKind(d: Dataset, row: number): string | null {
    const c = this.loadout!;
    const w = c.weapon.categories![cell(c.weapon, row)] ?? '';
    const side = c.side ? (c.side.categories![cell(c.side, row)] ?? '') : '';
    const p = d.personId ? d.personId[row] : -1;
    const carry = carryOfWeapon(w);
    if (carry) {
      if (p >= 0) this.lastGun.set(p, carry);
      const k = loadoutFigure(carry, side);
      return CATALOG[k] ? k : null;
    }
    // The gun they held last, on the side the row says: with a knife out as the teams change ends too.
    const k = loadoutFigure((p >= 0 ? this.lastGun.get(p) : undefined) ?? 'rifle', side);
    return CATALOG[k] ? k : null;
  }

  /** Whether the data has columns that say what things are; without them everything is a person. */
  knowsTypes(d: Dataset): boolean {
    if (d !== this.dataset) this.attach(d);
    return (this.names.length > 0 && !this.agentOnly) || this.types.length > 0 || !!this.tactical;
  }

  /**
   * Whether two rows name the same unit figure (`kindOf`), by the columns it is found by; null where the rows of a
   * person are always one kind of thing (close quarters, agents, no names at all).
   */
  sameNamed(d: Dataset): ((a: number, b: number) => boolean) | null {
    if (!this.knowsTypes(d) || this.tactical || this.agentOnly) return null;
    const cols = [...new Set([...this.names, ...this.types, this.units?.kind, this.units?.type, this.units?.name, this.units?.calibre].filter((c): c is AttributeColumn => !!c))];
    return (a, b) => {
      for (const c of cols) if (cell(c, a) !== cell(c, b)) return false;
      return true;
    };
  }

  /** Whether the data names what its units are at all (`knowsTypes`, or an agent column): the Unit models panel counts them. */
  namesUnits(d: Dataset): boolean {
    if (d !== this.dataset) this.attach(d);
    return this.knowsTypes(d) || this.agentOnly;
  }

  /** Whether the data is a close-quarters table (`tactical.ts`), whose rows are soldiers, drones and gadgets. */
  closeQuarters(d: Dataset): boolean {
    if (d !== this.dataset) this.attach(d);
    return !!this.tactical;
  }

  /** Whether the data names the agents its players wear and nothing else (`AGENT_COLUMN`). */
  namesAgents(d: Dataset): boolean {
    if (d !== this.dataset) this.attach(d);
    return this.agentOnly;
  }

  /** What each person holds in their hands (`heldItems.ts`), for the packs installed now; null where the data says nothing of it. */
  heldItems(d: Dataset): HeldItems | null {
    if (d !== this.dataset) this.attach(d);
    const stamp = modelPackIndexStamp();
    if (this.heldStamp !== stamp) {
      this.heldStamp = stamp;
      this.heldKinds.clear();
      this.held = d.personId ? heldItemsFor(d, packGameOf(this.names.flatMap((a) => a.categories ?? []))) : null;
    }
    return this.held;
  }

  /**
   * The figure a row's person is drawn as with the item they hold (`holdItem.ts`): a model pack's person with free arms
   * holding a pack item (`heldItems.ts`); `kind` itself for any other.
   */
  heldKind(d: Dataset, row: number, kind: string): string {
    if (row < 0 || !d.personId) return kind;
    const item = this.heldItems(d)?.model[d.personId[row]];
    return item ? this.holding(kind, item) : kind;
  }

  /** `kind` holding `item` (`heldFigure`), where it is a pack's person with free arms; `kind` itself else. */
  private holding(kind: string, item: string): string {
    let byItem = this.heldKinds.get(kind);
    if (!byItem) this.heldKinds.set(kind, (byItem = new Map()));
    let k = byItem.get(item);
    if (k === undefined) {
      const rig = packRigOf(kind);
      k = (rig && !rig.armed && CATALOG[kind]?.domain === 'person' ? heldFigure(kind, item) : null) ?? kind;
      byItem.set(item, k);
    }
    return k;
  }

  /**
   * The figure a row's person moved by their game's own clips is drawn as: holding the row's own item (one figure a
   * person and item, `heldFigure`), themselves where the row holds none the pack has (`None`, an item without a model). Until that figure's clips and
   * builds are here (asked for now) the figure with the item they hold most stands in, so a switch never drops them
   * to the built movement for a moment.
   */
  heldKindAt(d: Dataset, row: number, kind: string): string {
    const most = this.heldKind(d, row, kind);
    const item = row >= 0 ? this.heldItems(d)?.at(row) : '';
    const k = item ? this.holding(kind, item) : kind;
    return k === most || personClipsHere(k) ? k : most;
  }

  /** Per row, the row that says what its unit is (`data/saidRows.ts`); null: each its own; undefined: being worked out. */
  private said: Uint32Array | null | undefined = null;

  /** Whether a kind's pack model, or a hero's own movements, are still on their way. */
  private coming(kind: string): boolean {
    return packFigurePending(kind) || (!this.cpuPlace && clipsComing(kind));
  }

  /** When a kind's units began to wait unseen for their model (wall clock, ms). */
  private readonly waitFrom = new Map<string, number>();

  /**
   * Whether a kind's units wait unseen for what is on its way: not for a model that cannot be had, and no longer than
   * `STAND_IN_AFTER_MS`, then its stand-in shows.
   */
  private waits(kind: string): boolean {
    if (!this.interim.has(kind)) return false;
    const why = packFigureFailure(kind);
    if (packModelFailed(kind) || (why && why !== 'retry')) {
      this.waitFrom.set(kind, -Infinity); // its stand-in is seen: a model that comes after all takes its place
      return false;
    }
    let from = this.waitFrom.get(kind);
    if (from === undefined) this.waitFrom.set(kind, (from = performance.now()));
    if (performance.now() - from >= STAND_IN_AFTER_MS) return false;
    markSlicePending(); // another frame, also in a paused scene
    return true;
  }

  /** Whether a kind is drawn as itself at once: made, and its pack model here. */
  private ready(kind: string): boolean {
    return this.madeKinds.has(kind) && !this.coming(kind);
  }

  /** The figure each person was last drawn as. */
  private readonly lastKind = new Map<number, string>();

  /**
   * What a pack's person is drawn as while `kind` (them with another item, or with none) is still on its way: the same
   * body as last drawn, with the item held most, or alone, whichever is here; `kind` where none is. A change of item
   * never makes a person a box or a simple figure for a moment. Asks for `kind`.
   */
  private readyKind(d: Dataset, row: number, own: string, kind: string): string {
    const p = d.personId![row];
    if (!this.ready(kind)) {
      this.templateSoon(kind);
      const last = this.lastKind.get(p);
      if (last && last !== kind && (splitHeld(last)?.person ?? last) === own && this.ready(last)) return last;
      for (const k of [this.heldKind(d, row, own), own]) if (k !== kind && this.ready(k)) return k;
    }
    this.lastKind.set(p, kind);
    return kind;
  }

  /**
   * The item a row's person holds at that row, drawn beside them (`itemFigure.ts`): people with free arms (a pack's,
   * Counter-Strike's agents with joints found in their shape) who are no figures with an item (`heldKind`). '' none.
   */
  private itemBeside(d: Dataset, row: number, kind: string, t: Template): string {
    if (row < 0 || !t.rig || t.rig.armed || splitHeld(kind)) return '';
    return this.heldItems(d)?.at(row) ?? '';
  }

  /** The figure for a row, by its name and type labels; null for none. */
  kindOf(d: Dataset, row: number): string | null {
    if (d !== this.dataset) this.attach(d);
    const tac = this.tactical;
    if (tac) {
      // A close-quarters table: the soldier with their weapon class, stance and side, or a drone.
      // Worked out again when the model packs' index or the unit models choice changes (a Siege operator's own model).
      if (this.packStamp !== modelPackIndexStamp() || this.choiceStamp !== modelChoiceStamp()) {
        this.packStamp = modelPackIndexStamp();
        this.choiceStamp = modelChoiceStamp();
        this.kinds.clear();
      }
      const key = tacticalKey(tac, row);
      let k = this.kinds.get(key);
      if (k === undefined) {
        k = tacticalFigure(tac, row);
        // A Siege operator in their own look where the R6 model pack has them (`heat3d-r6-maps models`), unless the
        // built-in figures are chosen for the game.
        if (k && k.startsWith('op-') && modelChoiceOf(R6_PACK) !== FIGURES_ONLY) k = operatorModel(textAt(tac.operator, row)) ?? k;
        this.kinds.set(key, k);
      }
      return k;
    }
    // A unit a person sent out (a squadron, a torpedo: `unitFigures.ts`): its own figure, not its owner's.
    if (this.units) {
      const u = unitFigureAt(this.units, row, this.unitKinds);
      if (u !== undefined) return u;
    }
    if (!this.names.length && !this.types.length) return null;
    // The model packs' index arrived after the data: kinds worked out without it are worked out again.
    if (this.packStamp !== modelPackIndexStamp() || this.choiceStamp !== modelChoiceStamp()) {
      this.packStamp = modelPackIndexStamp();
      this.choiceStamp = modelChoiceStamp();
      this.kinds.clear();
    this.kindsByIndex.clear();
      this.packGame = packGameOf(this.names.flatMap((a) => a.categories ?? []));
    }
    const cols = this.names.length + this.types.length;
    let quick = -1;
    if (cols <= 2) {
      const a = cell(this.names[0] ?? this.types[0], row);
      const b = cols === 2 ? cell(this.names[1] ?? this.types[this.names.length === 1 ? 0 : 1], row) : 0;
      if (a < 1 << 26 && b < 1 << 26) {
        quick = a * (1 << 26) + b;
        const known = this.kindsByIndex.get(quick);
        if (known !== undefined) return known;
      }
    }
    const raw = this.names.map((a) => a.categories![cell(a, row)] ?? '');
    const names = raw.map((v, i) => (this.heroCols[i] ? heroColumnName(v) : v));
    const types = this.types.map((a) => a.categories![cell(a, row)] ?? '');
    const key = `${names.join('\u0001')}\u0002${types.join('\u0001')}`;
    let k = this.kinds.get(key);
    if (k === undefined && this.agentOnly) {
      // An agent: the game's own model (or the one the unit models choice puts in its place), else none - the
      // soldier with the row's gun stands in (`soldierKind`), never a figure a spelling happens to match.
      const g = this.packGame;
      const own = g ? raw.map((n) => (n ? ownGameModel(g, n) : undefined)).find((x) => x && CATALOG[x]) : undefined;
      const chosen = own ? chooseModel(own, g, raw, (n) => CATALOG[n]) : null;
      k = chosen && chosen.includes('@model:') ? chosen : null;
      this.kinds.set(key, k);
    }
    if (k === undefined) {
      // The recording's own game's model of any of its names, before what another name finds (an Arma 3 vehicle's
      // real counterpart's figure); a unit id two games' packs both have: that game's, whichever pack came first.
      const g = this.packGame;
      // A hero column's value as the data gives it ("Mirana"), not the built-in figure it names: the pack's aliases
      // know the hero by it.
      const asked = this.heroCols.some(Boolean) ? [...raw, ...names] : names;
      const own = g ? (asked.map((n) => ownGameModel(g, n)).find((x) => x && CATALOG[x]) ?? asked.map((n) => ownGameModelNamed(g, n)).find((x) => x && CATALOG[x])) : undefined;
      k = own ?? figureFor(names, types);
      // The unit models chosen for this game (the level panel): its own, the built-in figures, or another game's.
      k = chooseModel(k, g, names, (n) => CATALOG[n]);
      this.kinds.set(key, k);
    }
    if (quick >= 0) this.kindsByIndex.set(quick, k);
    return k;
  }

  /**
   * Every figure the data's rows may be drawn as, at any moment of it: each different set of names, types, guns and
   * stances once, through the same lookups as a frame's rows (`kindOf`, `soldierKind`; `sweptKind` and `posedKind`: a
   * swing wing in each of its sweeps, a person as they are and in the stance the row says). What a session's host
   * shares is worked out from this (`session/neededModels.ts`), so what is shared is what is drawn: a player's agent
   * or operator of a later round too, not only the first row's.
   * Yields every few thousand rows. `add` gets, for each different set, the figure the data names (null: none, the
   * plain soldier stands in), a row of it, and the figures it may be drawn as. `rows`: only these rows.
   */
  *kindsUsed(d: Dataset, add: (own: string | null, row: number, kinds: string[]) => void, rows?: readonly number[]): Generator<void, void, void> {
    if (d !== this.dataset) this.attach(d);
    const tac = this.tactical;
    const cols = tac
      ? [tac.pawn, tac.operator, tac.primaryClass, tac.side, tac.stance, tac.unitType]
      : [...this.names, ...this.types, this.units?.kind, this.units?.type, this.units?.name, this.units?.calibre, this.loadout?.weapon, this.loadout?.side, this.stanceCol];
    const read = [...new Set(cols.filter((c): c is AttributeColumn => !!c))];
    if (!read.length) return;
    const seen = new Set<string | number>();
    // One number for a row's values where they fit in one (almost always): a text per row was most of the time.
    const spans = read.map((c) => (c.categories ? c.categories.length + 1 : 1 << 16));
    const packed = spans.reduce((a, b) => a * b, 1) <= Number.MAX_SAFE_INTEGER;
    // A number column's values, numbered as they come (a torpedo's calibre: a handful).
    const numbers = read.map(() => new Map<number, number>());
    const at = (i: number, row: number): number => {
      const v = read[i].data[row];
      if (read[i].categories) return Math.min(v, spans[i] - 1);
      let n = numbers[i].get(v);
      if (n === undefined) numbers[i].set(v, (n = Math.min(numbers[i].size, spans[i] - 1)));
      return n;
    };
    let last: string | number = '';
    const count = rows ? rows.length : d.count;
    for (let i = 0; i < count; i++) {
      if ((i & 4095) === 4095) yield;
      const row = rows ? rows[i] : i;
      let key: string | number = packed ? 0 : '';
      for (let c = 0; c < read.length; c++) key = packed ? (key as number) * spans[c] + at(c, row) : `${key}${at(c, row)},`;
      if (key === last || seen.has(key)) continue;
      seen.add((last = key));
      if (tac && hiddenRow(tac, row)) continue;
      const own = this.kindOf(d, row);
      if (!own && this.specialOf(d, row)) continue;
      const kind = own ?? this.soldierKind(d, row);
      const kinds: string[] = [];
      const sweeps: (Sweep | null)[] = SWING_MACH.has(kind) ? [null, 'spread', 'mid', 'swept'] : [null];
      for (const s of sweeps) {
        const k = named(kind, s);
        kinds.push(k);
        // The build it lies down or crouches as, where it is not posed by its rig (`posedKind`, once its model is here).
        const st = this.stanceCol && CATALOG[k]?.domain === 'person' ? this.stanceAt(row) : null;
        if (st) kinds.push(posed(k, st, (n) => !!CATALOG[n]));
      }
      add(own, row, kinds);
    }
  }

  /** The row's type labels joined (what `classOfType` reads); its names where the data has no types. */
  typeText(d: Dataset, row: number): string {
    if (d !== this.dataset) this.attach(d);
    const u = this.units ? unitTypeText(this.units, row) : null;
    if (u) return u;
    const cols = this.types.length ? this.types : this.names;
    return cols.map((a) => a.categories![cell(a, row)] ?? '').join('+');
  }

  private readonly specials = new Map<string, string>();

  /** '~projectile' for a bullet or shell, '~explosion' for an explosion (by the type columns), else ''. */
  specialOf(d: Dataset, row: number): string {
    if (d !== this.dataset) this.attach(d);
    if (!this.types.length) return '';
    const key = this.types.map((a) => a.categories![cell(a, row)] ?? '').join('');
    let k = this.specials.get(key);
    if (k === undefined) {
      k = /projectile|bullet|\bshell\b|tracer/i.test(key) ? '~projectile' : /explosion/i.test(key) ? '~explosion' : '';
      this.specials.set(key, k);
    }
    return k;
  }

  /** A column's value at a row: a category's label or the number. */
  private valueAt(a: AttributeColumn, row: number): string | number {
    return a.kind === 'category' ? (a.categories?.[cell(a, row)] ?? '') : cell(a, row);
  }

  /** A person figure in the stance the row says (its own variant, else the plain soldier's); others as they are. */
  private posedKind(row: number, kind: string): string {
    if (!this.stanceCol || row < 0 || CATALOG[kind]?.domain !== 'person') return kind;
    const st = this.stanceAt(row);
    // A person with a rig crouches and lies down by its pose (`personRig.ts`), the way there drawn too.
    if (st && (packRigOf(kind) || this.templateSoon(kind)?.rig)) return kind;
    return st ? posed(kind, st, (n) => !!CATALOG[n]) : kind;
  }

  /**
   * A person's pose now: the lean eased towards the row's, and the pose it is
   * still blending from with how far the blend is (1: done). A jump in time
   * (a seek) or motion turned off (`ui/motion.ts`, also below 30 fps) skips
   * the easing. For figures without a rig; one with a rig is posed by `personWords`.
   */
  private poseNow(person: number, kind: string, lean: number, time: number): { lean: number; prev: string | null; blend: number } {
    const smooth = motionOn();
    let st = this.poses.get(person);
    if (!st) {
      st = { kind, prev: null, since: time, lean, t: time };
      this.poses.set(person, st);
    }
    const dt = time - st.t;
    const jump = !smooth || dt < 0 || dt > 1;
    if (st.kind !== kind) {
      st.prev = jump ? null : st.kind;
      st.kind = kind;
      st.since = time;
    }
    st.lean = jump ? lean : st.lean + (lean - st.lean) * (1 - Math.exp(-dt / LEAN_TAU));
    st.t = time;
    const blend = st.prev ? Math.min(1, Math.max(0, (time - st.since) / POSE_BLEND)) : 1;
    if (blend >= 1) st.prev = null;
    return { lean: st.lean, prev: st.prev, blend };
  }

  templateOf(kind: string): Template | null {
    return this.template(kind);
  }

  private frameDeaths: Deaths | null = null;
  private frameActions: PersonActions | null = null;
  /** The game's own animations the rows name (`recordedAnims.ts`), this frame. */
  private frameAnims: RecordedAnims | null = null;
  private frameClips: ClipActions | null = null;
  private frameTint: TeamTint = 2;
  /** The stance column's labels read once each. */
  private stanceOf: (Stance | null)[] | null = null;

  /** The row's stance, a category's label read once. */
  private stanceAt(row: number): Stance | null {
    if (!this.stanceCol) return null;
    if (this.stanceOf) return this.stanceOf[cell(this.stanceCol, row)] ?? null;
    return stanceFrom(this.valueAt(this.stanceCol, row));
  }
  private framePeople: PersonMotions | null = null;
  /** Everybody stands and glides (`ui/peopleMove.ts` off). */
  private frameStill = false;
  /** The seat the person being drawn sits in (`personRig.ts` `SEAT`, `data/riders.ts`), whatever way they are carried; -1: they do not. */
  private sits: SeatCode | -1 = -1;
  /** Their hands are free: a model built with its weapon in them, without joints in the arms, keeps it. */
  private sitsFree = false;
  /**
   * Who is inside a vehicle on show and not to be seen (`cabin.ts`), by the one whose box the vehicle is: drawn nowhere,
   * their names stand at the vehicle (`ui/replay/ReplayOverlay.tsx`).
   */
  readonly inside = new Map<number, number[]>();
  /** The same the other way: in whose box each of them is. */
  readonly insideOf = new Map<number, number>();
  /** Everybody drawn in a vehicle or inside it: in whose box, and how far from its place they are (world units; an inside one has none of their own). Their label and a following camera are there, not at their own row. */
  readonly aboard = new Map<number, { carrier: number; by: Vec3 }>();
  /** A frame without figures: nobody sits in one. */
  noFigures(): void {
    this.inside.clear();
    this.insideOf.clear();
    this.aboard.clear();
  }
  private frameRiders: Riders | null = null;
  /** The box each person has this frame, where anybody rides. */
  private readonly boxOf = new Map<number, number>();
  private readonly seatIn2: [number, number] = [0, 0];
  private readonly now = personNow();
  /** A row's posture alone, while its person is still being worked out (`personMotion.ts`). */
  private posture: PostureColumns | null | undefined;

  /**
   * Where the person of `row` sits in the vehicle they ride, by the vehicle as it is on show this frame: its own box, or
   * that of the one who drives it where only they have its places (Squad). Null: on foot, or the vehicle is not on show;
   * 'inside': it is closed there (`cabin.ts`) or its figure is still to come, they are not to be seen.
   */
  private seatNow(d: Dataset, row: number, person: Template | null, cubes: Float32Array, rows: Int32Array, o: FigureReplayOptions): { at: Vec3; yaw: number; seat: SeatCode } | 'inside' | null {
    const riders = this.frameRiders;
    if (!riders || row < 0 || !d.personId || o.time === undefined) return null;
    const p = d.personId[row];
    const ride = rideAt(riders, p, o.time, o.session ?? -1);
    if (!ride?.key) return null;
    const { carrier, nth } = seatIn(riders, ride, o.time);
    const box = this.boxOf.get(carrier);
    if (box === undefined || rows[box] < 0) return null;
    const kind = this.kindOf(d, rows[box]);
    if (!kind || CATALOG[kind]?.domain === 'person') return null;
    const t = this.templateSoon(kind);
    const hide = () => {
      const l = this.inside.get(carrier);
      if (l) l.push(p);
      else this.inside.set(carrier, [p]);
      this.insideOf.set(p, carrier);
      this.aboard.set(p, { carrier, by: [0, 0, 0] });
      return 'inside' as const;
    };
    if (!t || (person && !person.rig)) return hide();
    const c = box * CUBE_STRIDE;
    // A vehicle drawn larger than it is to be seen at all: nobody on it could be made out.
    if (o.minPixels && o.pixelSize && o.minPixels * o.pixelSize(cubes[c], cubes[c + 1], cubes[c + 2]) > longest(t) * o.scale) return hide();
    const ex = o.exact && o.exact.length >= (box + 1) * 3 ? o.exact : null;
    const at = ex ? [ex[box * 3], ex[box * 3 + 1], ex[box * 3 + 2]] : [cubes[c], cubes[c + 1], cubes[c + 2]];
    const yaw = cubes[c + 6];
    const fr = poseFrame({ x: at[0], y: at[1], z: at[2], yaw: Math.PI - yaw, pitch: 0, roll: 0 });
    const i = this.boxOf.get(p)!;
    // A file without seats has the places of its riders of another moment than their vehicle's (Arma 3): no seat, only that they are in it.
    const own = ride.moves && riders.seats ? (o.exact && o.exact.length >= (i + 1) * 3 ? [o.exact[i * 3], o.exact[i * 3 + 1], o.exact[i * 3 + 2]] : [cubes[i * CUBE_STRIDE], cubes[i * CUBE_STRIDE + 1], cubes[i * CUBE_STRIDE + 2]]) : null;
    const cls = `${CATALOG[kind]?.cls ?? ''} ${kind}`;
    const place = ridePlace({ o: at, f: fr.f, r: fr.r, min: t.min, max: t.max, scale: o.scale }, own, nth, seatsOf(t, cls), this.seatIn2);
    if (!place) return hide();
    const [ahead, right] = place;
    const out = looksOut(d)?.(row) === true;
    const seat = out ? SEAT.gunner : SEAT[ride.seat || 'any'];
    const up = seatHeight(t, cls, ahead, right, sitHeight(seat, USUAL_LEG_M), out);
    if (up === null) return hide();
    const k = o.scale;
    const by: Vec3 = [(ahead * fr.f[0] + right * fr.r[0]) * k, up * k, (ahead * fr.f[2] + right * fr.r[2]) * k];
    this.aboard.set(p, { carrier, by });
    return { at: [at[0] + by[0], at[1] + by[1], at[2] + by[2]], yaw, seat };
  }

  /** Whether the person of the last `personWords` has just thrown what their row still names. */
  private thrown = false;

  /**
   * A person's gait, pose and stance words now (`personRig.ts`): the stride, the way the legs go, the stance on its way
   * from one to the next, the lean and being in the air as `personMotion.ts` has them at the playhead, the aim from
   * where they look, and what they do - killed (falling over the first 0.7 s, from the stance they were in), planting
   * or defusing, reloading, firing - from the deaths and the event rows. The same at a moment however it was come to.
   * `size`: world units a figure's metre takes at true size.
   */
  private personWords(d: Dataset, row: number, m: FigureMesh, fr: Frame3, size: number, time: number | undefined, aim: Aim | null, beside = false): [number, number, number] {
    const tint = this.frameTint;
    this.thrown = false;
    if (row < 0 || !d.personId || time === undefined) {
      const lean = this.leanCol && row >= 0 ? leanFrom(this.valueAt(this.leanCol, row)) : 0;
      return [0, poseWord(tint, lean, 0, 0, 0), this.stillStance(d, row)];
    }
    const id = d.personId[row];
    const L = Math.max(0.05, Math.floor(-legWord(m)) / 1000);
    const deaths = this.frameDeaths;
    const match = matchOfRow(d, row);
    const since = deaths && deaths.any ? deadSince(deaths, id, time, match) : NaN;
    const dead = Number.isFinite(since);
    let pitch = 0;
    if (aim) {
      aim.at(row, time, aimNow);
      if (Number.isFinite(aimNow.pitch)) pitch = aimNow.pitch;
    }
    let act = 0;
    let prog = 0;
    if (dead) {
      act = ACTION.dead;
      prog = Math.min(1, Math.max(0, (time - since) / FALL_S));
      prog = prog * prog * (3 - 2 * prog);
    } else [act, prog] = actionAt(this.frameActions, id, time, match);
    // Sitting: the hands are for the wheel, the gun or the lap, what they carry is put away where they can let go of it.
    if (this.sits >= 0 && !dead) return [gaitWord(0, 0), poseWord(tint, 0, 0, this.sitsFree ? ACTION.weapon : 0, this.sitsFree ? WEAPON.holstered / 63 : 0), sitWord(this.sits as SeatCode)];
    if (this.frameStill && !dead) return [gaitWord(0, 0), poseWord(tint, 0, pitch, 0, 0), stanceWord(0, false, 0, 0)];
    const own = this.framePeople?.everyRowOf(id) ?? null;
    const items = beside ? this.heldItems(d) : null;
    const arms = items ? null : (this.heldItems(d)?.codes ?? this.weaponCol);
    // A knife or a grenade in one hand: thrown or slashed with; without one there is nothing to swing.
    const single = !!items && (this.weaponCol?.[row] || WEAPON.ready) === WEAPON.ready && items.single(row);
    const swings = act === THROWS || act === SLASHES;
    if (single && !dead) this.thrown = letGo(this.frameActions, id, time, match);
    if (swings) [act, prog] = single ? swingArms(act, prog) : [0, 0];
    else if (single && act === ACTION.fire) act = 0;
    // Hands bound or up while the row says so, where nothing is being done; up they go in half a second.
    if (!dead && !act) {
      [act, prog] = heldArms(this.cuffedCol, this.surrenderCol, row);
      if (act === ACTION.surrender && own) prog = changeAt(d.time!, own, time, HANDS_UP_S, (r) => (this.surrenderCol!(r) > 0 ? 1 : 0)).share;
    }
    // On a ladder both hands are on it, the item put away.
    let climb = 0;
    if (!dead && !act && this.climbCol) {
      const c = own ? changeAt(d.time!, own, time, CLIMB_S, (r) => this.climbCol![this.said?.[r] ?? r]) : { now: this.climbCol[row], share: 1 };
      climb = c.now ? c.share : c.share < 1 ? 1 - c.share : 0;
      if (climb > 0) [act, prog] = climbArms(climb);
    }
    // How the hands hold the weapon (holstered, low or high ready, at the eye, at the hip) while the row says so.
    if (!dead && !act) [act, prog] = arms && own ? armsBetween(changeAt(d.time!, own, time, ARMS_S, (r) => arms[this.said?.[r] ?? r])) : weaponArms(arms, row);
    // An item in the hands and no word of how: carried at the ready, up from below where it is another than before.
    if (items && !dead && !act && items.at(row)) [act, prog] = own ? armsWithNew(this.weaponCol?.[row] || WEAPON.ready, changeAt(d.time!, own, time, SWAP_S, (r) => itemNumber(items.at(r)))) : [ACTION.weapon, WEAPON.ready / 63];
    // A knife or a grenade in one hand, there at once (the way up from below has both hands on it).
    if (single && act === ACTION.weapon) prog = WEAPON.single / 63;
    // A shot from the way it is held.
    if (act === ACTION.fire && !(swings && single)) prog = shotFrom(items ? this.weaponCol?.[row] || WEAPON.ready : arms ? arms[row] : 0, prog);
    // Figures larger than life take longer strides.
    const units = unitsPerMetreOf(d);
    const big = size / Math.max(1e-9, units);
    const track = this.framePeople?.track(id, L * big) ?? null;
    if (!track) return [gaitWord(0, 0), poseWord(tint, 0, pitch, act, prog), this.stillStance(d, row)];
    const n = track.at(dead ? Math.min(time, since) : time, fr.o[0] / units, fr.o[2] / units, this.now);
    // Standing they look round over their feet, then step after (`peopleTrack.ts` `feetSteps`).
    const steps = dead ? null : this.feetOf(d, id, track);
    if (steps) {
      feetAt(steps, time, Math.atan2(fr.f[0], -fr.f[2]), FEET);
      n.legs = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, n.legs + FEET.feet * (1 - Math.min(1, n.level > 1 ? n.level - 1 : 0))));
      if (FEET.turning > 0 && n.speed < STEP_ROUND) {
        n.speed = Math.max(n.speed, STEP_ROUND * Math.sin(Math.PI * FEET.turning) * big);
        n.phase += FEET.turning;
      }
    }
    // On it hands and feet go by the height.
    if (climb > 0) return [gaitWord(0, climbPhase(fr.o[1] / (units * big))), poseWord(tint, n.lean, pitch, act, prog), stanceWord(n.level, n.supine, n.legs * (1 - climb), n.air * (1 - climb))];
    // Falling the legs do not walk.
    return [gaitWord(dead ? 0 : speedQ(n.speed / big), n.phase), poseWord(tint, n.lean, pitch, act, prog), stanceWord(n.level, n.supine, n.legs, dead ? 0 : n.air)];
  }

  /**
   * A figure moved by its own clips (`clipSets.ts`): the mesh and words to draw now; null: its built movement (no
   * clips, not on the GPU yet, or none for this moment). Of the playhead alone, as `personWords`.
   */
  private ownClips(d: Dataset, row: number, kind: string, drawn: Template, like: Template, fr: Frame3, size: number, time: number | undefined): OwnMove | null {
    if (row < 0 || !d.personId || time === undefined || this.sits >= 0) return null;
    const clips = clipsFor(kind, drawn, like);
    if (!clips) return null;
    const id = d.personId[row];
    const units = unitsPerMetreOf(d);
    // Figures larger than life go fewer of their own metres.
    const big = size / Math.max(1e-9, units);
    const match = matchOfRow(d, row);
    const since = this.frameDeaths?.any ? deadSince(this.frameDeaths, id, time, match) : NaN;
    const track = this.framePeople?.track(id, USUAL_LEG_M * big) ?? null;
    const at = Number.isFinite(since) ? Math.min(time, since) : time;
    const every = this.zipCol ? (this.framePeople?.everyRowOf(id) ?? null) : null;
    const zip = every && !this.frameStill ? changeAt(d.time!, every, at, ARMS_S, (r) => (this.zipCol!(r) > 0 ? 1 : 0)) : null;
    const poses = clipPoses(clips.set, {
      time,
      speed: track && !this.frameStill ? track.at(at, fr.o[0] / units, fr.o[2] / units, this.now).speed / big : 0,
      gone: track ? track.goneAt(at) / big : 0,
      low: track && !this.frameStill ? Math.min(1, this.now.level) : 0,
      flat: track && !this.frameStill ? Math.max(0, this.now.level - 1) : 0,
      zip: zip ? (zip.now ? zip.share : zip.before ? 1 - zip.share : 0) : 0,
      dead: since,
      actions: actionsAbout(this.frameClips?.get(id), time, match),
      person: id,
    });
    return poses && ownMove(clips.mesh, clips.base, 0, poses, this.frameTint, clips.set.data);
  }

  /** Where standing people's feet stay while they look round, by person. */
  private readonly feet = new Map<number, { path: PersonTrack; steps: Step[] | null; job: SliceJob<Step[]> | null }>();
  private feetOf(d: Dataset, id: number, path: PersonTrack): Step[] | null {
    let f = this.feet.get(id);
    if (f?.path !== path) {
      const rows = this.framePeople!.rowsOf(id);
      if (!rows) return null;
      this.feet.set(id, (f = { path, steps: null, job: feetSteps(d, path, rows) }));
    }
    if (f.job) {
      const done = sliceLeft() > 0 ? runSlice(f.job) : null;
      if (done) {
        f.steps = done.value;
        f.job = null;
      } else markSlicePending();
    }
    return f.steps;
  }

  /** People moved by their pack's clips: their timelines, for the arm codes they were worked out with. */
  private readonly peopleTracks = new Map<number, PeopleTrack>();
  private readonly peopleJobs = new Map<number, SliceJob<PeopleTrack>>();
  private styles: { arms: ArrayLike<number> | null; columns: StyleColumns } | null = null;
  private readonly person = personState();

  /**
   * A person moved by the clips all people of their pack share (`peoplePose.ts`), posed whole for this moment in the
   * pose texture; null: the built movement (no such clips, not here yet, or no room for one more).
   */
  private ownPerson(d: Dataset, row: number, kind: string, drawn: Template, like: Template, far: boolean, fr: Frame3, size: number, time: number | undefined, aim: Aim | null): OwnMove | null {
    // One who sits is posed by the built rig (`personRig.ts` `SIT`): no pack has a clip of it.
    if (row < 0 || !d.personId || time === undefined || this.sits >= 0) return null;
    const own = personClipsFor(kind, drawn, like);
    if (!own) return null;
    const id = d.personId[row];
    const units = unitsPerMetreOf(d);
    const big = size / Math.max(1e-9, units);
    const path = this.framePeople?.track(id, USUAL_LEG_M * big);
    if (!path) return null;
    // What the rows say of the person is worked out once: not from rows that name nothing.
    if (this.said === undefined) return null;
    // Drawn with each row's own item (`heldKindAt`): the hands empty only where the row holds none.
    const arms = this.heldItems(d)?.rowCodes ?? this.weaponCol;
    if (!this.styles || this.styles.arms !== arms) {
      this.styles = { arms, columns: styleColumns(d, arms, this.framePeople!.columns?.downed ?? null, this.cuffedCol, this.surrenderCol) };
      this.peopleTracks.clear();
      this.peopleJobs.clear();
    }
    let track = this.peopleTracks.get(id);
    if (track?.path !== path) {
      const rows = this.framePeople!.rowsOf(id);
      const every = this.framePeople!.everyRowOf(id);
      if (!rows || !every) return null;
      let job = this.peopleJobs.get(id);
      if (!job || track) this.peopleJobs.set(id, (job = peopleTrackSteps(d, path, rows, this.styles.columns, own.poser.clips, every, this.said)));
      this.peopleTracks.delete(id);
      const done = sliceLeft() > 0 ? runSlice(job) : null;
      if (!done) {
        markSlicePending();
        return null;
      }
      this.peopleJobs.delete(id);
      this.peopleTracks.set(id, (track = done.value));
    }
    const base = poseStore.liveBase();
    const slot = base < 0 ? null : poseStore.live.slot(this.slots, id, own.poser.joints);
    if (!slot) return null;
    // Tiny on screen fifteen poses a second are enough: the moment's own all the same.
    const t = far ? Math.round(time * 15) / 15 : time;
    const x = far ? NaN : fr.o[0] / units;
    const z = far ? NaN : fr.o[2] / units;
    const yaw = Math.atan2(fr.f[0], -fr.f[2]);
    const match = matchOfRow(d, row);
    const dead = this.frameDeaths?.any ? deadSince(this.frameDeaths, id, time, match) : NaN;
    const key = `${this.poserOf(own.poser)}|${t}|${far ? '' : `${x}|${z}|${yaw}|${row}`}|${dead}|${big}|${this.frameStill}`;
    if (slot.key !== key) {
      const s = this.person;
      track!.at(t, x, z, yaw, dead, big, s);
      if (this.frameStill) {
        s.speed = s.level = s.lean = s.feet = s.turning = 0;
        s.hold = s.held = 'ready';
        if (!Number.isFinite(dead)) s.down = NaN;
      }
      s.person = id;
      s.pitch = 0;
      if (aim) {
        aim.at(row, time, aimNow);
        if (Number.isFinite(aimNow.pitch)) s.pitch = aimNow.pitch;
      }
      const [act, prog] = Number.isFinite(dead) ? [0, 0] : actionAt(this.frameActions, id, t, match);
      s.kick = act === ACTION.fire ? 1 - prog : 0;
      // The game's own clip of the animation the row names (a revolver's reload, a magazine check, cuffing), where the
      // pack has it; else a reload as the generic one.
      const rec = this.frameStill || Number.isFinite(dead) ? null : recordedAnimAt(this.frameAnims, id, t, (c) => own.poser.clips.get(c)?.seconds ?? 0, match);
      s.over = rec ? rec.clip : act === ACTION.reload && !this.frameStill ? 'swat/reload' : '';
      s.overAt = rec ? rec.at : prog;
      const away = itemAway(ACTION.weapon, arms ? arms[row] : 0) || (this.cuffedCol?.(row) ?? 0) > 0 || (this.surrenderCol?.(row) ?? 0) > 0;
      if (!own.poser.pose(s, away, poseStore.live.set.data, slot.at * POSE_WORDS)) return null;
      slot.key = key;
      poseStore.live.wrote(slot);
    }
    const move = ownMove(own.mesh, base, slot.at, STILL_POSES, this.frameTint, poseStore.live.set.data);
    if (!far && own.lights && (this.lightOn || this.laserOn) && !itemAway(ACTION.weapon, arms ? arms[row] : 0)) {
      const beams = own.lights.filter((l) => beamOn(l, this.lightOn?.[row] ?? 0, this.laserOn?.[row] ?? 0));
      if (beams.length) move.beams = beams;
    }
    return move;
  }
  /** Whose the places in the live poses are (`forCamera`'s builds share them: one moment, one pose). */
  private readonly slots = {};
  private readonly posers = new WeakMap<PersonPoser, number>();
  private posersMade = 0;
  private poserOf(p: PersonPoser): number {
    let n = this.posers.get(p);
    if (n === undefined) this.posers.set(p, (n = ++this.posersMade));
    return n;
  }

  /** The stance word of what the row itself says. */
  private stillStance(d: Dataset, row: number): number {
    if (this.posture === undefined) this.posture = postureColumns(d);
    const code = stanceCode(this.posture, row) ?? 0;
    return stanceWord(Math.min(2, code), code === 3, 0, 0);
  }

  /**
   * The figures of a dataset's units built ahead of their first draw, one
   * figure a step (each tens of milliseconds): run while the viewer is idle,
   * so a jump to a new moment does not build them all in its first frame.
   * Yields the share done.
   */
  *warm(d: Dataset): Generator<number, void, void> {
    if (d !== this.dataset) this.attach(d);
    const idx = personRows(d);
    if (!idx) return;
    const persons = idx.start.length - 1;
    const seen = new Set<string>();
    for (let p = 0; p < persons; p++) {
      if (idx.start[p + 1] <= idx.start[p]) continue;
      const kind = this.kindOf(d, idx.rows[idx.start[p]]);
      // One moved by their game's own clips: as they are drawn most of the time first, everybody.
      if (kind && holdsByClips(kind)) personClipsHere(this.heldKind(d, idx.rows[idx.start[p]], kind));
      if (!kind || seen.has(kind)) continue;
      seen.add(kind);
      // Asked of the worker that builds figures where there is one (`builtFigure`); else built here.
      if (!this.madeKinds.has(kind) && this.builtSoon(kind, false) === undefined) {
        this.template(kind)?.coarse?.();
        this.madeKinds.set(kind, packFigureSource(kind));
      }
      yield (0.8 * p) / persons;
    }
    // Then with each other item they hold (`heldKindAt`): asked for first, they kept others waiting as simple figures.
    for (let p = 0; p < persons; p++) {
      if (idx.start[p + 1] <= idx.start[p]) continue;
      const kind = this.kindOf(d, idx.rows[idx.start[p]]);
      if (!kind || !holdsByClips(kind)) continue;
      this.askHolding(d, kind, idx.rows.subarray(idx.start[p], idx.start[p + 1]));
      yield 0.8 + (0.2 * p) / persons;
    }
  }

  /** Asks for the clips and builds of `kind` holding each item its `rows` name, and of `kind` alone where one holds none. */
  private askHolding(d: Dataset, kind: string, rows: ArrayLike<number>): void {
    const held = this.heldItems(d);
    if (!held) return;
    const asked = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const item = held.at(rows[i]);
      if (asked.has(item)) continue;
      asked.add(item);
      personClipsHere(item ? this.holding(kind, item) : kind);
    }
  }

  /** The dataset's gear rows as this build has them (`gearUpRows`, asked once a build: it works a slice each time). */
  private gearRows: Uint8Array | null | undefined;
  private gearAsked = false;

  /**
   * Whether a figure with landing gear that folds (a `gear` joint: a model pack's aircraft) has it up at a row, by a
   * helicopter's limits (lower and slower) where it is one.
   */
  private gearUpAt(d: Dataset, t: Template, row: number, heli: boolean): boolean {
    if (row < 0 || !t.joints?.some((j) => j.kind === 'gear')) return false;
    if (!this.gearAsked) {
      this.gearAsked = true;
      this.gearRows = gearUpRows(d);
    }
    return ((this.gearRows?.[row] ?? 0) & (heli ? GEAR_UP_HELI : GEAR_UP_PLANE)) !== 0;
  }

  private template(kind: string): Template | null {
    const e = CATALOG[kind];
    if (!e) return null;
    // A pack model whose data is not here yet builds as the figure it stands in for (and asks for the data): built
    // again once the data is here.
    if (this.interim.has(kind) && !this.coming(kind)) {
      const hidden = this.waits(kind);
      this.interim.delete(kind);
      this.waitFrom.delete(kind);
      const was = this.templates.peek(kind);
      this.templates.drop(kind);
      // `madeKinds` keeps it: a pack model comes with all its builds made, and made here again a slice at a time the
      // unit was a box for a frame just as its model arrived.
      const t = this.templates.get(kind, e.build);
      // Where its stand-in was never shown the model fades in alone (also one that waited for its own movements only).
      if (was && (was !== t || hidden) && motionOn()) this.swaps.set(kind, { was, since: performance.now(), hidden });
      return t;
    } else if (!this.interim.has(kind) && this.coming(kind)) this.interim.add(kind);
    return this.templates.get(kind, e.build);
  }

  /** Kinds whose model just took its stand-in's place: the stand-in, and when (wall clock, ms). */
  private readonly swaps = new Map<string, { was: Template; since: number; hidden?: boolean }>();

  /**
   * The stand-in still drawn over a kind's new model, and both their strengths: the model fades in over the stand-in,
   * then the stand-in out over the model, so nothing behind shows through at any moment. Null outside a change.
   */
  private swapNow(kind: string): { was: Template; model: number; standIn: number; hidden: boolean } | null {
    const s = this.swaps.get(kind);
    if (!s) return null;
    const k = Math.max(0, (performance.now() - s.since) / SWAP_MS);
    if (k >= 1) {
      this.swaps.delete(kind);
      return null;
    }
    markSlicePending(); // another frame, also in a paused scene
    return { was: s.was, model: Math.min(1, 2 * k), standIn: Math.min(1, 2 - 2 * k), hidden: !!s.hidden };
  }

  /** The packs' index `madeKinds` were last held against (`takeNewPacks`). */
  private madeStamp = -1;

  /**
   * A figure pack that came while its figures were on screen already, under the same names (one a session's host
   * shared): they stay drawn as they are until the pack's are here, then change.
   */
  private takeNewPacks(): void {
    if (this.madeStamp === modelPackIndexStamp()) return;
    this.madeStamp = modelPackIndexStamp();
    for (const [kind, from] of this.madeKinds) {
      if (from === packFigureSource(kind)) continue;
      this.madeKinds.set(kind, packFigureSource(kind));
      this.interim.add(kind);
      this.waitFrom.set(kind, -Infinity); // on screen already: it does not vanish for this
      void loadPackFigures([kind]);
    }
  }

  /** Kinds whose template and coarse build are made (`templateSoon`), each with the pack data it is of (`packFigureSource`). */
  private readonly madeKinds = new Map<string, string>();
  /** Kinds being made, a step a frame. */
  private readonly making = new Map<string, SliceJob<void>>();

  /**
   * A kind's template for this frame's draw: at once when made, else made
   * within the frame's share of time (`data/slices.ts`), and null meanwhile
   * (the unit drawn as its box or symbol). A template and its coarse build
   * are each up to tens of milliseconds, and a jump to a new moment brings a
   * dozen kinds on screen at once: made in that frame, they held it for a
   * tenth of a second.
   */
  private templateSoon(kind: string): Template | null {
    if (this.madeKinds.has(kind)) return this.template(kind);
    const b = this.making.has(kind) ? undefined : this.builtSoon(kind);
    if (b !== undefined) return b;
    if (sliceLeft() <= 0) {
      markSlicePending();
      return null;
    }
    let job = this.making.get(kind);
    if (!job) this.making.set(kind, (job = this.makeKind(kind)));
    if (!runSlice(job)) {
      markSlicePending();
      return null;
    }
    this.making.delete(kind);
    return this.template(kind);
  }

  /**
   * A kind's figure built off the page's thread (`builtFigure`), its meshes put on the GPU a slice a frame: the
   * template once it is, null meanwhile; undefined where the page builds it (no worker, or a pack figure whose model
   * is here: that one came built from the pack worker).
   */
  private builtSoon(kind: string, draw = true): Template | null | undefined {
    const pack = packFigureIndexed(kind);
    if (pack && !packFigurePending(kind)) return undefined;
    // A pack model's data asked for now (once; it arrives built from the pack worker), its stand-in built meanwhile:
    // the stand-in alone never asks for it (`CATALOG[kind].build` would, which the page no longer runs for it).
    if (pack && draw) void loadPackFigures([kind]);
    const t = builtFigure(kind, draw);
    if (t === null) {
      if (draw) markSlicePending();
      return null;
    }
    if (!t) return undefined;
    // Its pack model arrived while the stand-in was on its way: the model, as the page has it.
    if (pack && !packFigurePending(kind)) return undefined;
    this.templates.set(kind, t);
    if (pack) this.interim.add(kind);
    this.madeKinds.set(kind, packFigureSource(kind));
    return t;
  }

  private *makeKind(kind: string): SliceJob<void> {
    const t = this.template(kind);
    if (t?.coarse) {
      yield FRESH;
      t.coarse();
    }
    this.madeKinds.set(kind, packFigureSource(kind));
  }

  /** Kinds built before their pack model's data was here. */
  private readonly interim = new Set<string>();

  /**
   * `fn` (a `build` from another camera: a session member's watching as video) with that camera's
   * own held builds (`detailHeld`), so its units change build by their size in its view, not this
   * one's. Its outputs are this build's: copy them before the next.
   */
  forCamera<T>(key: string, fn: () => T): T {
    let held = this.heldBy.get(key);
    if (!held) this.heldBy.set(key, (held = new Map()));
    const own = this.detailHeld;
    this.detailHeld = held;
    try {
      return fn();
    } finally {
      this.detailHeld = own;
    }
  }

  /** Lets go of the held builds of cameras no longer built for (`forCamera`). */
  keepCameras(keys: ReadonlySet<string>): void {
    for (const k of this.heldBy.keys()) if (!keys.has(k)) this.heldBy.delete(k);
  }

  /**
   * Figures for the live cubes (x, y, z, r, g, b, yaw, pitch each, `rows` the
   * row each stands for); what has no figure is left in `rest`.
   */
  build(d: Dataset, cubes: Float32Array, count: number, rows: Int32Array, o: FigureReplayOptions): void {
    this.gearAsked = false;
    this.tris.reset();
    this.batches.reset();
    this.drawnScale.clear();
    this.drawnLength.clear();
    this.placed.length = 0;
    this.peopleCount = 0;
    this.kindsDrawn.length = count;
    if (this.rest.length < cubes.length) this.rest = new Float32Array(cubes.length);
    this.restCount = 0;
    this.glyphs.count = 0;
    if (d !== this.dataset) this.attach(d);
    this.takeNewPacks();
    const aim = o.time !== undefined ? aimSoon(d) : null;
    // Rows per gun (a ship's turrets, `mounts.ts`): each turret turned by its own.
    const mounts = o.time !== undefined && !this.cpuPlace ? mountsSoon(d) : null;
    const far = o.farMode ?? -1;
    // A recorded camera is drawn as a camera with the display aids, not as a figure.
    const cams = cameraTracks(d);
    // Wrecks: drawn charred from the death the data says until the unit is gone (`data/deaths.ts`).
    // Worked out over frames the first time (none drawn as wrecks meanwhile).
    const deaths = o.time !== undefined && d.personId ? deathsSoon(d) : null;
    // What every person's pose words read this frame (`personWords`), looked up once.
    this.frameDeaths = deaths;
    this.frameActions = o.time !== undefined && d.personId ? actionsSoon(d) : null;
    this.frameAnims = o.time !== undefined && d.personId ? recordedAnimsSoon(d) : null;
    this.framePeople = o.time !== undefined ? personMotions(d, o.session ?? -1) : null;
    // Worked out only where a figure has clips to show it with.
    this.frameClips = o.time !== undefined && d.personId && anyClips() ? clipActionsSoon(d, abilityFacts) : null;
    this.frameTint = teamTintLevel();
    this.frameStill = !peopleMove();
    this.frameRiders = o.time !== undefined && d.personId ? ridersSoon(d) : null;
    this.boxOf.clear();
    this.noFigures();
    if (this.frameRiders?.byRider.size) for (let i = 0; i < count; i++) if (rows[i] >= 0) this.boxOf.set(d.personId![rows[i]], i);
    this.said = !this.tactical && d.time && d.personId && this.names.length ? saidRowsSoon(d, this.names) : null;
    for (let i = 0; i < count; i++) {
      const c = i * CUBE_STRIDE;
      const given = rows[i];
      // An event row naming nobody (hit, giving up, arrested) is its person as the row before says, never a box.
      const row = this.said && given >= 0 && this.said[given] !== given && !this.kindOf(d, given) && !this.specialOf(d, given) ? this.said[given] : given;
      if (cams.any && row >= 0 && d.personId && cams.persons[d.personId[row]]) {
        this.kindsDrawn[i] = '';
        continue;
      }
      // A placed gadget is drawn from its own rows below, a mark on the level by the marks: neither is a figure here.
      // A row at the very origin is one written before its thing was anywhere (a player before spawning).
      if (this.tactical && row >= 0 && (hiddenRow(this.tactical, row) || (Math.abs(d.px[row]) < 0.01 && Math.abs(d.pz[row]) < 0.01))) {
        this.kindsDrawn[i] = '';
        continue;
      }
      let kind = row >= 0 ? this.kindOf(d, row) : null;
      // Bullets, shells and explosions are drawn by the weapons layer, as streaks and fireballs.
      const special = !kind && row >= 0 ? this.specialOf(d, row) : '';
      if (special) {
        this.kindsDrawn[i] = special;
        continue;
      }
      const word = far >= 0 && row >= 0 ? this.wordOf(d, row, kind) : 0;
      const dom = (word >>> 16) & 15;
      if (far >= 0 && isEffectDomain(dom) && dom !== Domain.Shell) {
        this.kindsDrawn[i] = '';
        if (o.pixelSize && d.personId) {
          const p = d.personId[row];
          const [t0, t1] = this.lifeOf(d, p);
          const age = (o.time ?? t0) - t0;
          const ps = o.pixelSize(cubes[c], cubes[c + 1], cubes[c + 2]);
          const px = dom === Domain.Chaff ? Math.min(96, Math.max(3, (chaffMetres(age) * o.scale) / ps)) : glyphPx(dom, o.symbolPx ?? 28, far);
          const yaw = cubes[c + 6];
          this.glyph(cubes[c], cubes[c + 1], cubes[c + 2], px, [Math.sin(yaw), 0, -Math.cos(yaw)], decoyAlpha(dom, age, t1 - t0, p, o.time ?? 0), [0, 1, 0], [cubes[c + 3], cubes[c + 4], cubes[c + 5]], word);
        }
        continue;
      }
      // A person the data says nothing more of: the soldier with the gun they hold, where the table names it (Counter-Strike).
      if (!kind && o.unknown === 'soldier') kind = this.soldierKind(d, row);
      if (kind) kind = this.posedKind(row, this.sweptKind(d, row, kind));
      const dead = !!deaths && deaths.any && row >= 0 && deadAt(deaths, d.personId![row], o.time!, matchOfRow(d, row));
      // A pack's person posed with no joints walks (and falls) as the figure its pack names for that (`movingAs`).
      const walker = kind && row >= 0 && d.personId && o.time !== undefined ? movingFigure(kind) : undefined;
      if (walker && CATALOG[walker] && (dead || this.framePeople?.moving(d.personId![row], o.time!)) && this.templateSoon(walker)) kind = walker;
      // A pack's person with the item they hold in their hands (`heldItems.ts`).
      // People moved by their game's own clips hold it in one figure (bound to the hand's joint); the others hold the
      // row's own item as a figure beside them (`itemBeside`), whatever it is at the moment.
      if (kind && row >= 0 && holdsByClips(kind)) kind = this.readyKind(d, row, kind, this.heldKindAt(d, row, kind));
      // A wreck's colour, and the dead bit that crosses out its symbol; an instance carries the colour negated.
      const wreck = dead ? wreckColour([cubes[c + 3], cubes[c + 4], cubes[c + 5]]) : null;
      const shown: [number, number, number] = wreck ? wreck : [cubes[c + 3], cubes[c + 4], cubes[c + 5]];
      const deadBit = dead ? WORD_DEAD : 0;
      const t = kind ? this.templateSoon(kind) : null;
      this.kindsDrawn[i] = t ? kind! : '';
      // Sitting in a vehicle on show: inside it, facing as it does. Asked before their own figure is here: nobody stands
      // in the vehicle as a box or a symbol until then.
      const seat = kind && CATALOG[kind]?.domain === 'person' ? this.seatNow(d, row, t, cubes, rows, o) : null;
      if (seat === 'inside' || (seat && !t)) {
        this.kindsDrawn[i] = '';
        continue;
      }
      if (!t && far === 2 && o.pixelSize && dom !== Domain.Marker) {
        const yaw = cubes[c + 6];
        this.glyph(cubes[c], cubes[c + 1], cubes[c + 2], glyphPx(dom, o.symbolPx ?? 28, far), [Math.sin(yaw), 0, -Math.cos(yaw)], 1, [0, 1, 0], shown, (word | deadBit) >>> 0);
        continue;
      }
      if (!t) {
        this.rest.set(cubes.subarray(c, c + CUBE_STRIDE), this.restCount * CUBE_STRIDE);
        this.restCount++;
        continue;
      }
      let yaw = cubes[c + 6];
      this.sits = seat ? seat.seat : -1;
      this.sitsFree = !!seat && !t.rig!.armed;
      if (seat) yaw = seat.yaw;
      if (!d.yaw && !seat && row >= 0 && d.personId) {
        // No heading in the data: the way the figure last moved.
        const p = d.personId[row];
        const seen = this.lastSeen.get(p);
        const x = cubes[c];
        const z = cubes[c + 2];
        if (!seen) this.lastSeen.set(p, { x, z, yaw: 0 });
        else {
          const dx = x - seen.x;
          const dz = z - seen.z;
          if (dx * dx + dz * dz > 1e-4) {
            seen.yaw = Math.atan2(dx, -dz);
            seen.x = x;
            seen.z = z;
          }
          yaw = seen.yaw;
        }
      }
      // Fading out where it is out of sight (a gap in its samples, or past its last position: `data/gaps.ts`); hidden
      // there, the motion model leaves its box out.
      const gm = o.time !== undefined && row >= 0 && d.personId ? MotionModel.of(d, o.session ?? -1) : null;
      const fade = gm ? gm.fadeAt(gm.trackOfRow(row), o.time!, o.fogOff) : 1;
      if (fade <= 0) continue;
      // How it is drawn by its size on screen (`render/symbols/lod.ts`).
      const ps = o.pixelSize ? o.pixelSize(cubes[c], cubes[c + 1], cubes[c + 2]) : 0;
      const trueLen = ps > 0 ? (longest(t) * o.scale) / ps : Infinity;
      const look = far >= 0 ? farLook(far, dom, trueLen, true, o.symbolThreshold ?? 36, far === 1 ? CPU_DART_PX : 0) : null;
      // True size, or as big as it takes to stay `minPixels` long on screen; weapons always true size.
      let scale = o.scale;
      if (o.minPixels && o.minPixels > 0 && o.pixelSize && !(look && look.trueSize)) {
        const need = (o.minPixels * o.pixelSize(cubes[c], cubes[c + 1], cubes[c + 2])) / longest(t);
        // One in a vehicle never larger than the vehicle they are in.
        if (need > scale && !seat) scale = need;
      }
      if (row >= 0 && d.personId) {
        this.drawnScale.set(d.personId[row], scale / Math.max(1e-9, o.scale));
        this.drawnLength.set(d.personId[row], longest(t));
      }
      if (dom === Domain.Person && row >= 0 && d.personId && o.time !== undefined) {
        const fell = this.framePeople?.fallHeading(d.personId[row], o.time) ?? NaN;
        if (Number.isFinite(fell)) yaw = fell;
      }
      const team: [number, number, number] = wreck ? [-wreck[0], -wreck[1], -wreck[2]] : shown;
      // Ground figures keep level; aircraft and missiles take the pitch, and the roll where the data has one.
      const air = t.anchor === 'centre';
      let fr: Frame3;
      const ex = o.exact && o.exact.length >= (i + 1) * 3 ? o.exact : null;
      const px = seat ? seat.at[0] : ex ? ex[i * 3] : cubes[c];
      const py = seat ? seat.at[1] : ex ? ex[i * 3 + 1] : cubes[c + 1];
      const pz = seat ? seat.at[2] : ex ? ex[i * 3 + 2] : cubes[c + 2];
      if (air && o.poses && o.posed && o.posed[i]) {
        fr = frameOfQuat(o.poses.subarray(i * 4, i * 4 + 4), [px, py, pz]);
      } else {
        const roll = air && this.roll && row >= 0 ? (cell(this.roll, row) * Math.PI) / 180 : 0;
        const sign = air && row >= 0 ? (MotionModel.of(d, o.session ?? -1)?.rollSign ?? 1) : 1;
        fr = poseFrame({
          x: px,
          y: py,
          z: pz,
          yaw: Math.PI - yaw,
          pitch: air ? cubes[c + 7] : 0,
          roll: Number.isFinite(roll) ? sign * roll : 0,
        });
      }
      // Its build by its length on screen (`detail.ts`): a game model's full detail at usual distances, the far build only when tiny.
      const onScreen = o.pixelSize ? (longest(t) * scale) / Math.max(1e-9, o.pixelSize(cubes[c], cubes[c + 1], cubes[c + 2])) : Infinity;
      // Held per unit (`detailLevelHeld`): a unit at a threshold does not flick between builds.
      const who = row >= 0 && d.personId ? d.personId[row] : -1 - i;
      const had = this.detailHeld.get(who);
      const lv = detailLevelHeld(onScreen, had === undefined ? undefined : had & 3, o.fullPx ?? FULL_FROM_PX, t.farFromPx, t.tinyFromPx);
      // The far and tiny builds only of a game model, whose builds all come made from the pack worker: a built figure's
      // far build is made where it is first asked for, tens of milliseconds of a frame for a vehicle (its coarse one is near).
      const level = lv >= 2 && (seat || !kind!.includes('@model:')) ? 1 : lv;
      const fine = !this.cpuPlace && level === 0 && !!t.fine && fineHeld(onScreen, had !== undefined && (had & 4) !== 0, fineFromFor(o.finePx ?? FINE_FROM_PX, t.fineFromPx ?? 0));
      this.detailHeld.set(who, lv | (fine ? 4 : 0));
      // Placed on the CPU (tools), never a full-detail model's finest: hundreds of thousands of triangles a frame.
      const drawn = buildAt(t, level, fine ? Infinity : 0);
      if (drawn.skin && !this.cpuPlace) {
        noteSkinSize(drawn.skin, onScreen);
        noteSkinSize(this.lookOf(drawn.skin, row), onScreen);
      }
      if (look && (look.glyph > 0 || look.dart)) {
        const moving = dom !== Domain.Person && dom !== Domain.Static && dom !== Domain.Unknown;
        const w = (word | (moving && !dead ? WORD_MOVING : 0) | deadBit) >>> 0;
        if (look.dart) this.batches.add(DARTS, relativeFrame(fr, o.origin), Math.max(o.scale, ((o.minPixels ?? 0) * ps) || o.scale), team, fade, 0, -WORD_BASE - w);
        if (look.glyph > 0) this.glyph(fr.o[0], fr.o[1], fr.o[2], glyphPx(dom, o.symbolPx ?? 28, far), fr.f, look.glyph * fade, fr.u, shown, w);
        if (look.figure <= 0) {
          this.placed.push({ box: i, row: given, kind: kind!, fr, scale, min: t.min, max: t.max, shown: false });
          continue;
        }
      }
      const whole = (look ? look.figure : 1) * fade;
      // A game model still on its way is not drawn as its stand-in (a grey box figure nobody should see): the unit
      // shows when its figure is here, fading in (`swapNow`). One whose model never comes is drawn as built.
      if (!this.cpuPlace && this.waits(kind!)) {
        this.placed.push({ box: i, row: given, kind: kind!, fr, scale, min: t.min, max: t.max, shown: false });
        continue;
      }
      const swap = this.cpuPlace ? null : this.swapNow(kind!);
      const alpha = swap ? whole * swap.model : whole;
      let standInDrawn = !swap;
      let limbs: Limbs | undefined;
      const own = this.cpuPlace ? null : (this.ownPerson(d, row, kind!, drawn, level >= 2 ? (t.far?.() ?? t) : t, level >= 2, fr, o.scale, o.time, aim) ?? this.ownClips(d, row, kind!, drawn, level >= 2 ? (t.far?.() ?? t) : t, fr, o.scale, o.time));
      if (this.cpuPlace) placeFrame(this.tris, drawn, fr, scale, shown);
      else if (own) {
        limbs = own.limbs;
        const level0 = relativeFrame(fr, o.origin);
        this.batches.add(own.mesh, { ...level0, u: own.words.up as Vec3 }, scale, team, alpha, own.words.yaw, own.words.pitch, this.lookOf(own.mesh.skin, row));
        if (own.beams && !dead) for (const l of own.beams) this.batches.add(beamMesh(l), { ...level0, u: own.words.up as Vec3 }, scale, team, alpha, own.words.yaw, own.words.pitch);
        if (this.frameTint > 0 && !dead && !seat) this.batches.add(teamRingMesh(this.frameTint === 2 ? 2 : 1), level0, scale, team, whole, 0, NO_PITCH);
      }
      else if ((drawn.rig || hasJoints(drawn)) && CATALOG[kind!]?.domain === 'person') {
        // One with a rig walks, runs, crouches, lies down, aims and acts by its pose words (`personRig.ts`); one without
        // leans its upper body (a roll about the forward axis: elevation +a leans left) and blends into a new stance.
        const m = meshOf(drawn);
        const item = m.person ? this.itemBeside(d, row, kind!, t) : '';
        const words = m.person ? this.personWords(d, row, m, fr, o.scale, o.time, aim, !!item) : null;
        const target = !words && this.leanCol && row >= 0 ? leanFrom(this.valueAt(this.leanCol, row)) : 0;
        const pose = !words && d.personId && row >= 0 && o.time !== undefined ? this.poseNow(d.personId[row], kind!, target, o.time) : { lean: target, prev: null, blend: 1 };
        const roll = -pose.lean * LEAN_MAX;
        // What they hold, by the same words; tiny on screen nobody sees it. The left hand goes to where it is held.
        const it = item && words && level < 2 && !this.thrown ? packItemFigure(item) : null;
        // Its build by its own length on screen, held as the person's is.
        let itemLevel = level;
        if (it) {
          itemLevel = Math.max(level, detailLevelHeld((onScreen * longest(it)) / longest(t), had !== undefined && had & 32 ? (had >> 3) & 3 : undefined, ITEM_FULL_PX, it.farFromPx)) as DetailLevel;
          // Beside the person's own build: 3 bits up, 32 says there is one.
          this.detailHeld.set(who, (this.detailHeld.get(who) ?? 0) | (itemLevel << 3) | 32);
        }
        const inHand = it && itemFigure(t, buildAt(it, itemLevel, fine ? Infinity : 0));
        if (words) words[2] += reachBits(inHand ? reachFor(t, inHand) : item ? 0 : reachFor(drawn, drawn));
        const level0 = relativeFrame(fr, o.origin);
        // The stance word goes in the up axis's x: a person's up is up.
        const rf = words ? { ...level0, u: [words[2], 1, 0] as Vec3 } : level0;
        if (words) limbs = { words };
        const skin = m.person ? this.lookOf(m.skin, row) : undefined;
        this.batches.add(m, rf, scale, team, alpha * pose.blend, words ? words[0] : 0, words ? words[1] : roll, skin);
        if (inHand) this.batches.add(meshOf(inHand), rf, scale, team, alpha * pose.blend, words![0], words![1]);
        if (m.person && !dead && !seat) this.batches.add(teamRingMesh(ringLevel(this.frameTint)), level0, scale, team, whole, 0, NO_PITCH);
        if (swap) {
          standInDrawn = true;
          const wm = meshOf(buildAt(swap.was, level, 0));
          this.batches.add(wm, words && wm.person ? rf : level0, scale, team, whole * swap.standIn * (swap.hidden ? 0 : 1), words && wm.person ? words[0] : 0, words && wm.person ? words[1] : roll);
        }
        const was = pose.prev ? this.template(pose.prev) : null;
        if (was && pose.blend < 1) {
          const wm = meshOf(buildAt(was, level, fine ? Infinity : 0));
          this.batches.add(wm, words && wm.person ? rf : level0, scale, team, alpha * (1 - pose.blend), words && wm.person ? words[0] : 0, words && wm.person ? words[1] : roll);
        }
      } else if (mounts && o.time !== undefined && row >= 0 && d.personId && mounts.has(mounts.whose(row)) && meshOf(drawn).parts && mountKeys(drawn).some((k) => k >= 0)) {
        // Each turret by its own rows (`mounts.ts`): the hull is part 0 of the mesh, turret k part k + 1, each drawn
        // with its own yaw (its rest plus its turn from there) and its guns' elevation; a turret without rows as built.
        // A figure whose turrets name no gun (a built one) turns them all with the first main gun below.
        const m = meshOf(drawn);
        const still = dead ? spinPitch(0) : NO_PITCH;
        const hull = this.gearUpAt(d, drawn, row, dom === Domain.Heli) ? gearUpPitch(still) : still;
        addTurretParts(this.batches, m, drawn, mounts, mounts.whose(row), o.time, relativeFrame(fr, o.origin), scale, team, alpha, hull, this.lookOf(m.skin, row), this.flash);
      } else if (aim && o.time !== undefined && hasJoints(drawn)) {
        // Its turret turned and its gun raised as the data has them now.
        aim.at(row, o.time, aimNow);
        const pitch = Number.isFinite(aimNow.pitch) ? aimNow.pitch : NO_PITCH;
        const m = meshOf(drawn);
        this.batches.add(m, relativeFrame(fr, o.origin), scale, team, alpha, Number.isFinite(aimNow.yaw) ? aimNow.yaw : 0, this.gearUpAt(d, drawn, row, dom === Domain.Heli) ? gearUpPitch(pitch) : pitch, this.lookOf(m.skin, row));
      } else {
        // A wreck's propellers and rotors stand still.
        const still = dead ? spinPitch(0) : NO_PITCH;
        const m = meshOf(drawn);
        const rf = relativeFrame(fr, o.origin);
        const slot = this.gearUpAt(d, drawn, row, dom === Domain.Heli) ? gearUpPitch(still) : still;
        this.batches.add(m, rf, scale, team, alpha, 0, slot, this.lookOf(m.skin, row));
        // A squadron: its other planes about the leader, as many as are up now (`formation.ts`).
        const planes = air && !dead && row >= 0 && d.personId && o.time !== undefined ? (planesAt(d, d.personId[row], o.time, matchOfRow(d, row)) ?? 1) : 1;
        for (let k = 1; k < planes; k++) {
          const w = wingmanOffset(k, longest(t) * scale, rf.f[0], rf.f[2], wingAt);
          const at: Vec3 = [rf.o[0] + w[0], rf.o[1] + w[1], rf.o[2] + w[2]];
          this.batches.add(m, { ...rf, o: at }, scale, team, alpha, 0, slot, this.lookOf(m.skin, row));
        }
      }
      if (swap && !standInDrawn) {
        // As long on screen as the model where units are grown to stay readable, its gun where the model's is.
        const s = scale > o.scale ? Math.max(o.scale, (scale * longest(t)) / longest(swap.was)) : scale;
        const joints = !!aim && o.time !== undefined && hasJoints(swap.was);
        if (joints) aim.at(row, o.time!, aimNow);
        const pitch = joints && Number.isFinite(aimNow.pitch) ? aimNow.pitch : NO_PITCH;
        this.batches.add(meshOf(buildAt(swap.was, level, 0)), relativeFrame(fr, o.origin), s, team, whole * swap.standIn * (swap.hidden ? 0 : 1), joints && Number.isFinite(aimNow.yaw) ? aimNow.yaw : 0, dead ? spinPitch(0) : pitch);
      }
      if (!dead && !this.cpuPlace && CATALOG[kind!]?.domain === 'person') this.notePerson(fr.o, scale, shown, whole);
      this.placed.push({ box: i, row: given, kind: kind!, fr, scale, min: t.min, max: t.max, shown: !this.waits(kind!), limbs });
    }
    // A close-quarters table's placed gadgets, each from its own rows until its round ends.
    if (this.tactical && o.time !== undefined && !this.cpuPlace) {
      drawPlacedGadgets(d, this.batches, {
        time: o.time,
        session: o.session ?? -1,
        scale: o.scale,
        minPixels: o.minPixels,
        pixelSize: o.pixelSize,
        origin: o.origin,
        template: (k) => this.template(k),
      });
    }
    if (!this.cpuPlace) o.extra?.(this.batches);
  }

  /**
   * The figure a ray goes through first, as the index of its box in the last
   * build (-1 for none): the figure's own box, turned and sized as drawn, so a
   * click on a wing picks the aircraft whose wing it is.
   */
  hit(origin: Vec3, dir: Vec3): number {
    // Who is seen on a vehicle: their box, and the vehicle's.
    const on = new Map<number, number>();
    for (const [p, { carrier }] of this.aboard) {
      const me = this.boxOf.get(p);
      const v = this.boxOf.get(carrier);
      if (me !== undefined && v !== undefined && me !== v && !this.insideOf.has(p)) on.set(me, v);
    }
    let best = -1;
    let bestT = Infinity;
    let hits: [number, number][] | null = null;
    for (const p of this.placed) {
      const seated = on.has(p.box);
      const t = entry(seated ? { ...p, ...SEATED } : p, origin, dir);
      if (seated && t < Infinity) (hits ??= []).push([p.box, t]);
      if (t < bestT) {
        bestT = t;
        best = p.box;
      }
    }
    // The box of a pickup reaches over its open bed: whoever sits there and is clicked is meant, not the pickup.
    const v = best;
    bestT = Infinity;
    for (const [box, t] of hits ?? [])
      if (on.get(box) === v && t < bestT) {
        bestT = t;
        best = box;
      }
    return best;
  }

  /** How far along a ray it enters the figure drawn for box `box` (Infinity: it misses). */
  entry(box: number, origin: Vec3, dir: Vec3): number {
    const p = this.placed.find((q) => q.box === box);
    return p ? entry(p, origin, dir) : Infinity;
  }
}

/** What is seen of somebody sitting, above a truck's side: from the waist to the crown, metres over their feet. */
const SEATED: { min: Vec3; max: Vec3 } = { min: [-0.35, 0.6, -0.35], max: [0.35, 1.4, 0.35] };

/** Where a ray enters a placed figure's box, as a distance along it; Infinity when it misses. */
function entry(p: { fr: Frame3; scale: number; min: Vec3; max: Vec3 }, origin: Vec3, dir: Vec3): number {
  const { o, f, u, r } = p.fr;
  // The ray in the figure's frame (x forward, y up, z right), in template metres.
  const dx = origin[0] - o[0];
  const dy = origin[1] - o[1];
  const dz = origin[2] - o[2];
  const lo = [(dx * f[0] + dy * f[1] + dz * f[2]) / p.scale, (dx * u[0] + dy * u[1] + dz * u[2]) / p.scale, (dx * r[0] + dy * r[1] + dz * r[2]) / p.scale];
  const ld = [(dir[0] * f[0] + dir[1] * f[1] + dir[2] * f[2]) / p.scale, (dir[0] * u[0] + dir[1] * u[1] + dir[2] * u[2]) / p.scale, (dir[0] * r[0] + dir[1] * r[1] + dir[2] * r[2]) / p.scale];
  let t0 = 0;
  let t1 = Infinity;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(ld[k]) < 1e-12) {
      if (lo[k] < p.min[k] || lo[k] > p.max[k]) return Infinity;
      continue;
    }
    let a = (p.min[k] - lo[k]) / ld[k];
    let b = (p.max[k] - lo[k]) / ld[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return Infinity;
  }
  // Origin and direction were both divided by the scale, so the ray's parameter is
  // still the world distance along the unit-length ray (times the scale it was
  // the scale squared too far: a click on a figure grown large landed far past it).
  return t0;
}
/** A swing-wing figure's name in a state. */
function named(kind: string, state: Sweep | null): string {
  return state === 'spread' || state === 'swept' ? `${kind}@${state}` : kind;
}

