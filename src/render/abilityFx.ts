/**
 * What the heroes' abilities look like in the world at a moment, as instances for `abilityFxShaders.ts`: under the
 * units the ground each covers, at the game's own size, and how far it can be cast; over them its effect - a glow as it
 * is cast, a beam to whom it hit, a trail behind what flies, a burst where it lands, smoke or flames where the ability
 * is that (`match/abilityNature.ts`). Which effect it is follows from what the recording and the game's files say;
 * nothing is drawn where they name no place, and no effect says a size that is not known. What grenades, charges, shells
 * and bombs reach (`data/effectZones.ts`) is drawn the same way: a ring on the ground and a dome over it.
 *
 * Of the playhead alone, so a jump, a pause, slow motion and going back show the same picture at the same moment. The
 * arrays stay from frame to frame.
 */

import { shapeOf, type GroundShape, type Vec3 } from '../match/abilityArea';
import { READ_S, type Shown } from '../match/abilityShown';
import { natureOf, type Nature } from '../match/abilityNature';
import { endOf, firstFrom, objectAt, type AbilityObject, type Doings } from '../match/doings';
import { DOES, GROUP_OF, type EffectGroup, type EffectKind } from '../data/effectDevices';
import { firstZone, pulseAt, SHOWN_S, type Zone, type Zones } from '../data/effectZones';
import { FX_AIR, FX_FLOATS, FX_GROUND, FX_LOOK } from './abilityFxShaders';

export type Rgb = readonly [number, number, number];

/** What the renderers draw (`FrameParams.abilityFx`): `FX_FLOATS` numbers an instance. */
export interface AbilityFxDraw {
  ground: Float32Array;
  groundCount: number;
  air: Float32Array;
  airCount: number;
}

/** What a frame's effects are made from. */
export interface FxView {
  t: number;
  shown: readonly Shown[];
  doings: Doings | null;
  /** World units a metre and one of the game's lengths take. */
  metre: number;
  scale: number;
  eye: Vec3;
  /** Device pixels a CSS pixel. */
  dpr: number;
  /** Where somebody is now; null: not there. */
  now(person: number): Vec3 | null;
  /** How many times a person's size (1.8 m) somebody is drawn now: a large hero's glow is as large as they are. */
  body(person: number): number;
  /** Where a use was aimed; null: the recording names no point. */
  aimed(s: Shown): Vec3 | null;
  /** Where the hero stood when it went off. */
  then(s: Shown): Vec3;
  /** Who a target's name on a row means; -1: nobody known. */
  person(target: string, row: number): number;
  /** Which of the matches loaded together a row is of (`data/matchRows.ts`). */
  match(row: number): number;
  /** An ability's own colour; null: none known. */
  colour(ability: string): Rgb | null;
  side(person: number): Rgb;
  /** What the catalogue says of an ability, for its nature. */
  says(ability: string): { name: string; owner?: string; what?: string } | null;
  /** Whether an object's is drawn (its match, its round). */
  mine(o: AbilityObject): boolean;
  /** Whose cast ranges: nobody's, one person's (`followed`), everybody's. */
  ranges: 'off' | 'followed' | 'all';
  followed: number | null;
  rings: boolean;
  targets: boolean;
  effects: boolean;
  /** What went off with a reach; null: none, or switched off. */
  zones?: Zones | null;
  /** Kinds of them not drawn, and whether one's is (its match, its round). */
  zonesOff?: ReadonlySet<EffectGroup>;
  mineZone?(z: Zone): boolean;
}

/** A cast range is shown while the ability is cast and this long after, seconds. */
export const RANGE_S = 0.8;
/** One that reaches further than this is the whole map to a viewer: no ring, metres. */
const RANGE_MOST_M = 150;
/** How long who was hit is marked, a burst lasts, a glow fades after the cast, a beam stands, seconds. */
export const HIT_S = 0.45;
const BURST_S = 0.5;
const GLOW_S = 0.35;
const BEAM_S = 0.3;
/** Seconds of its way a flying thing trails, in so many pieces, and how long a sign of the game's stands out as it appears. */
const TAIL_S = 0.3;
const TAIL_PARTS = 4;
const SIGN_S = 0.35;
/** Where a hero's chest is over the ground, metres. */
const CHEST_M = 1.1;
/** How far a glow stands out of the body towards the eye, metres, and how large a body it grows with, in persons. */
const FRONT_M = 0.7;
const BODY_MOST = 5;
/** What burns at once without a length of its own burns this long, seconds. */
const FLAMES_S = 0.9;

/** Each kind's colour, on the ground, in the air and as its name's border (`ui/replay/EffectOverlay.tsx`). */
export const EFFECT_COLOUR: Record<EffectKind, Rgb> = {
  he: [1, 0.48, 0.18], breach: [1, 0.66, 0.2], shell: [1, 0.48, 0.18], bomb: [1, 0.36, 0.16], rocket: [1, 0.55, 0.22], depth: [0.3, 0.62, 1], flash: [1, 0.96, 0.62], stinger: [0.98, 0.78, 0.36],
  gas: [0.72, 0.88, 0.3], pepper: [0.96, 0.62, 0.24], smoke: [0.74, 0.8, 0.88], fire: [1, 0.4, 0.1], emp: [0.36, 0.72, 1],
};
/** A ring grows to its size in this long, seconds; one over at once goes in its last share of its time. */
const COMES_S = 0.18;
const GOES = 0.6;
/** A zone smaller than this share of its distance is a point on the picture: none; one larger than that has a dome. */
const SPECK = 0.0015;
const DOME = 0.035;
/** A dome's ribs, in so many pieces each. */
const RIBS = 2;
const RIB_PARTS = 10;
/** Whom one caught is marked at least this long. */
const CAUGHT_S = 1.6;
/** A way flown is seen this long after its end. */
const WAY_S = 0.8;

/** Instances written one after another into an array that grows and stays. */
class List {
  data = new Float32Array(64 * FX_FLOATS);
  count = 0;
  /** The next instance's numbers, all 0. */
  next(): number {
    const at = this.count++ * FX_FLOATS;
    if (at + FX_FLOATS > this.data.length) {
      const more = new Float32Array(this.data.length * 2);
      more.set(this.data);
      this.data = more;
    }
    this.data.fill(0, at, at + FX_FLOATS);
    return at;
  }
}

const natures = new Map<string, Nature>();

export class AbilityFx {
  private readonly under = new List();
  private readonly over = new List();
  private sorted = new Float32Array(0);
  private far = new Float32Array(0);
  private order: number[] = [];
  private readonly shape: GroundShape = { shape: 'circle', x: 0, y: 0, z: 0, dx: 1, dz: 0, a: 0, b: 0, c: 0 };
  private readonly draw: AbilityFxDraw = { ground: this.under.data, groundCount: 0, air: this.sorted, airCount: 0 };
  private v!: FxView;

  /** This frame's; null: nothing to draw. The same object every frame. */
  build(v: FxView): AbilityFxDraw | null {
    this.v = v;
    this.under.count = this.over.count = 0;
    for (const s of v.shown) this.use(s);
    if (v.effects && v.doings) this.objects(v.doings);
    if (v.zones) this.zones(v.zones);
    if (!this.under.count && !this.over.count) return null;
    this.draw.ground = this.under.data;
    this.draw.groundCount = this.under.count;
    this.draw.air = this.byDistance();
    this.draw.airCount = this.over.count;
    return this.draw;
  }

  private nature(ability: string): Nature {
    let n = natures.get(ability);
    if (n === undefined) {
      const f = this.v.says(ability);
      n = natureOf(ability, f?.name ?? '', f?.owner, f?.what);
      // Without a catalogue yet: asked again.
      if (f) natures.set(ability, n);
    }
    return n;
  }

  private use(s: Shown): void {
    const v = this.v;
    const u = s.use;
    const side = v.side(u.person);
    const own = v.colour(u.ability) ?? side;
    const seed = (u.row * 0.618034) % 1;
    const nature = this.nature(u.ability);
    const caster = v.now(u.person);
    const struck = u.target ? v.now(v.person(u.target, u.row)) : null;
    const aimed = v.aimed(s);
    const then = v.then(s);
    const cast = s.phase === 'start';
    // What lasts round a hero goes with them; what is over in a moment stays where it went off.
    const hero = cast || (s.area?.at === 'self' && s.lengthKnown && s.phase !== 'channel') ? (caster ?? then) : then;
    const g = s.area ? shapeOf(s.area, { hero, to: aimed ?? struck, dir: u.dir ?? null, level: u.level, since: Math.max(0, s.since), scale: v.scale }, this.shape) : null;
    const seconds = s.progress > 0 ? s.since / s.progress : 0;
    const held = !cast && (s.phase === 'channel' || (s.lengthKnown && seconds >= READ_S));
    if (g && v.rings) {
      const look = !v.effects ? FX_LOOK.none : nature === 'fire' ? FX_LOOK.fire : nature === 'electric' ? FX_LOOK.electric : held ? FX_LOOK.held : FX_LOOK.plain;
      const stays = s.phase === 'cast' && s.since > READ_S;
      // (The shader takes nearly all of it from one the camera stands in.)
      const fill = cast ? 0 : stays && look !== FX_LOOK.held ? 0.06 : 0.16;
      this.ground(g, own, stays ? 0.55 : 1, fill, cast ? -1 : s.since, look, seed, stays ? 1.5 : 2, s.phase === 'channel' ? 1 : 0, cast ? s.progress : 1);
    }
    if (s.range !== null && s.since <= RANGE_S && s.range * v.scale <= RANGE_MOST_M * v.metre && (v.ranges === 'all' || (v.ranges === 'followed' && u.person === v.followed))) {
      const at = cast ? (caster ?? then) : then;
      const r = this.under.next();
      const d = this.under.data;
      this.place(d, r, at[0], at[1], at[2], FX_GROUND.circle, 1, 1, 0, s.range * v.scale);
      this.tint(d, r, side, 0.9);
      d[r + 10] = -1;
      d[r + 18] = 1.5 * v.dpr;
      d[r + 19] = 2;
    }
    if (v.targets && v.doings) this.hits(s, own, nature, seed);
    if (caster && struck && v.targets && !cast) this.beam(caster, struck, 0, side, 0.9, 1.5, { dash: true });
    if (!v.effects) return;
    const big = Math.min(BODY_MOST, Math.max(1, v.body(u.person)));
    const chest = CHEST_M * v.metre * big;
    const front = FRONT_M * v.metre * big;
    if (caster) {
      if (cast) this.glow(caster, chest, (0.6 + 0.8 * s.progress) * v.metre * big, own, 0.3 + 0.5 * s.progress, s.since, seed, front);
      else if (s.since < GLOW_S) this.glow(caster, chest, (1.4 + 2 * s.since) * v.metre * big, own, 0.8 * (1 - s.since / GLOW_S), s.since, seed, front);
      else if (s.phase === 'channel') this.glow(caster, chest, 1.1 * v.metre * big, own, 0.4, s.since, seed, front);
    }
    if (cast) return;
    // Straight to whom it hit, unless something is recorded flying there.
    if (caster && struck && (s.since < BEAM_S || s.phase === 'channel') && !this.flies(u.person, u.ability, v.match(u.row))) {
      const a = s.phase === 'channel' ? 0.75 : 1 - s.since / BEAM_S;
      this.beam(caster, struck, 0.16 * v.metre, own, a, 2, { lift: chest, white: 0.7, age: s.since, seed, look: nature === 'electric' ? FX_LOOK.electric : FX_LOOK.plain });
    }
    if (g) {
      const round = g.shape === 'circle' || g.shape === 'ring';
      if (nature === 'smoke' && round) this.smoke(g, own, s.since, seconds, seed);
      else if (nature === 'fire') this.flames(g, own, s.since, held ? seconds : FLAMES_S, seed);
      if (round && !held && nature !== 'smoke') this.burst(g.x, g.y + 0.25 * v.metre, g.z, 0.95 * g.a, own, s.since, seed, nature);
    } else if (aimed) this.burst(aimed[0], aimed[1] + 0.4 * v.metre, aimed[2], 0.9 * v.metre, own, s.since, seed, nature);
    // Nothing says where or at whom (VALORANT): a sign at who used it.
    else if (caster && !struck) this.burst(caster[0], caster[1] + chest, caster[2], 1.1 * v.metre * big, own, s.since, seed, nature, front);
  }

  /** Whether something of this ability of theirs is on its way now. */
  private flies(person: number, ability: string, match: number): boolean {
    const g = this.v.doings;
    if (!g) return false;
    const t = this.v.t;
    for (let i = firstFrom(g.objects, t - g.longest, (o) => o.from); i < g.objects.length && g.objects[i].from <= t; i++) {
      const o = g.objects[i];
      if (o.person === person && o.ability === ability && !o.effect && t < endOf(o) && this.v.match(o.row) === match) return true;
    }
    return false;
  }

  /** Whom it hit, at the moment it did, by the recording's own damage rows: a ring closing in on them, a burst. */
  private hits(s: Shown, own: Rgb, nature: Nature, seed: number): void {
    const v = this.v;
    const u = s.use;
    const hits = v.doings!.hits.get(u.person);
    if (!hits) return;
    for (let i = firstFrom(hits, Math.max(u.time, v.t - HIT_S), (h) => h.time); i < hits.length && hits[i].time <= v.t; i++) {
      if (hits[i].ability !== u.ability || hits[i].match !== v.match(u.row)) continue;
      const whom = v.person(hits[i].target, u.row);
      const at = v.now(whom);
      if (!at) continue;
      const big = Math.min(BODY_MOST, Math.max(1, v.body(whom)));
      const since = v.t - hits[i].time;
      const r = this.under.next();
      const d = this.under.data;
      this.place(d, r, at[0], at[1], at[2], FX_GROUND.circle, 1, 1, 0, (1.4 - 0.7 * Math.min(1, since / HIT_S)) * v.metre * big);
      this.tint(d, r, own, 1);
      d[r + 10] = -1;
      d[r + 18] = 2.5 * v.dpr;
      if (v.effects) this.burst(at[0], at[1] + CHEST_M * v.metre * big, at[2], 0.9 * v.metre * big, own, since, seed, nature, FRONT_M * v.metre * big);
    }
  }

  /** What an ability threw or left in the world, where the recording has it. */
  private objects(g: Doings): void {
    const v = this.v;
    const t = v.t;
    for (let i = firstFrom(g.objects, t - g.longest - BURST_S, (o) => o.from); i < g.objects.length && g.objects[i].from <= t; i++) {
      const o = g.objects[i];
      const end = endOf(o);
      if (t >= end + BURST_S || !v.mine(o)) continue;
      const attack = o.ability === 'attack';
      const own = (attack ? null : v.colour(o.ability)) ?? v.side(o.person);
      const seed = (o.row * 0.618034) % 1;
      if (t >= end) {
        // Where what flew came to its recorded end.
        if (o.effect || attack || !Number.isFinite(o.to)) continue;
        const p = objectAt(o, end);
        this.burst(p[0], p[1], p[2], 1.1 * v.metre, own, t - end, seed, this.nature(o.ability));
        continue;
      }
      const at = objectAt(o, t);
      if (o.effect) {
        // A sign of the game's: a beam that sinks as it settles.
        const fresh = 1 - Math.min(1, Math.max(0, (t - o.from) / SIGN_S));
        this.beam(at, [at[0], at[1] + (0.5 + 1.8 * fresh) * v.metre, at[2]], 0.06 * v.metre, own, fresh > 0 ? 1 : 0.75, 3, { age: t - o.from, seed });
        if (fresh > 0) this.glow(at, 0.3 * v.metre, 0.8 * v.metre, own, 0.7 * fresh, t - o.from, seed);
        continue;
      }
      const back = objectAt(o, Math.max(o.from, t - TAIL_S));
      if (Math.hypot(at[0] - back[0], at[1] - back[1], at[2] - back[2]) < 0.05 * v.metre) {
        // One that lies still (a trap, a turret) stands up a little, so it is seen at all.
        this.beam(at, [at[0], at[1] + 0.6 * v.metre, at[2]], 0.05 * v.metre, own, 0.75, 3, { age: t - o.from, seed });
        if (!attack) this.glow(at, 0.3 * v.metre, 0.6 * v.metre, own, 0.35, t - o.from, seed);
        continue;
      }
      if (attack) {
        this.beam(objectAt(o, Math.max(o.from, t - 0.12)), at, 0.05 * v.metre, own, 1, 2.5, { taper: true, white: 0.4 });
        continue;
      }
      const look = this.nature(o.ability) === 'electric' ? FX_LOOK.electric : FX_LOOK.plain;
      let from = back;
      for (let k = 1; k <= TAIL_PARTS; k++) {
        const to = k === TAIL_PARTS ? at : objectAt(o, Math.max(o.from, t - TAIL_S * (1 - k / TAIL_PARTS)));
        this.beam(from, to, 0.05 * v.metre * k, own, k / TAIL_PARTS, 1 + k, { taper: k === 1, white: 0.15 * k, age: t - o.from, seed, look });
        from = to;
      }
      this.glow(at, 0, 0.55 * v.metre, own, 1, t - o.from, seed);
    }
  }

  /** What went off with a reach, and what is on its way to. */
  private zones(g: Zones): void {
    const v = this.v;
    for (let i = firstZone(g, v.t); i < g.list.length && g.list[i].t <= v.t + g.ahead; i++) {
      const z = g.list[i];
      if (v.t >= Math.max(z.until, z.t + CAUGHT_S) || v.zonesOff?.has(GROUP_OF[z.device.kind]) || v.mineZone?.(z) === false) continue;
      if (z.path && v.t < z.t + WAY_S && v.t >= z.path[0]) this.way(z);
      if (v.t >= z.t) this.zone(z);
    }
  }

  private zone(z: Zone): void {
    const v = this.v;
    const c = EFFECT_COLOUR[z.device.kind];
    const p = pulseAt(z, v.t);
    const seed = (z.row * 0.618034) % 1;
    const since = v.t - p.t;
    const lasts = z.ends > z.t + SHOWN_S;
    const goes = lasts ? Math.min(1, Math.max(0, z.until - v.t)) : 1 - Math.max(0, since / SHOWN_S - GOES) / (1 - GOES);
    if (z.radius > 0 && goes > 0) {
      const far = Math.hypot(p.x - v.eye[0], p.y - v.eye[1], p.z - v.eye[2]);
      const near = Math.max(0, far - z.radius);
      if (z.radius > SPECK * near) {
        const comes = Math.min(1, since / COMES_S);
        const r = z.radius * (0.35 + 0.65 * comes * (2 - comes));
        const g = this.shape;
        Object.assign(g, { shape: 'circle', x: p.x, y: p.y, z: p.z, dx: 1, dz: 0, a: r, b: 0, c: 0 });
        // One worked out from the calibre is dashed: about so far, not the game's own number.
        const dash = z.device.source === 'estimate' ? 1 : 0;
        const pulse = lasts ? -1 : since;
        this.ground(g, c, 0.95 * goes, 0.1 * goes, pulse, FX_LOOK.plain, seed, 2, dash, 1);
        if (z.inner > 0) {
          g.a = Math.min(r, z.inner);
          this.ground(g, c, 0.8 * goes, 0.2 * goes, -1, FX_LOOK.plain, seed, 1.5, dash, 1);
        }
        // From inside it there is no dome to see, only its ribs across the picture.
        if (z.radius > DOME * near && far > 1.02 * z.radius) this.dome(p, r, c, (lasts ? 0.3 : 0.5) * goes);
        if (z.device.kind === 'gas') {
          Object.assign(g, { a: r });
          this.smoke(g, c, v.t - z.t, z.ends - z.t, seed);
        }
      }
    }
    // Everybody it caught, by the recording's own word: a ring round them, one more for each thing it did to them.
    for (const k of z.caught) {
      const age = v.t - k.t;
      if (age < 0 || age >= Math.max(CAUGHT_S, z.until - k.t)) continue;
      const at = v.now(k.person);
      if (!at) continue;
      const big = Math.min(BODY_MOST, Math.max(1, v.body(k.person))) * v.metre;
      const left = Math.min(1, (Math.max(CAUGHT_S, z.until - k.t) - age) / 0.4);
      for (let n = 0; n < Math.min(DOES.length, k.does.length); n++) {
        const r = this.under.next();
        const d = this.under.data;
        this.place(d, r, at[0], at[1], at[2], FX_GROUND.circle, 1, 1, 0, (0.55 + 0.16 * n + 0.6 * Math.max(0, 1 - age / 0.3)) * big);
        this.tint(d, r, c, left);
        d[r + 10] = -1;
        d[r + 11] = n ? 0 : 0.25 * left;
        d[r + 18] = 2.5 * v.dpr;
      }
      if (age < 0.35) this.glow(at, CHEST_M * big, 0.8 * big, c, 0.7 * (1 - age / 0.35), age, seed, FRONT_M * big);
    }
  }

  /** The reach over the ground: two ribs from rim to rim. */
  private dome(p: { x: number; y: number; z: number }, r: number, c: Rgb, alpha: number): void {
    for (let k = 0; k < RIBS; k++) {
      const dx = Math.cos((k * Math.PI) / RIBS + Math.PI / 4);
      const dz = Math.sin((k * Math.PI) / RIBS + Math.PI / 4);
      let from: Vec3 = [p.x + dx * r, p.y, p.z + dz * r];
      for (let i = 1; i <= RIB_PARTS; i++) {
        const a = (i / RIB_PARTS) * Math.PI;
        const to: Vec3 = [p.x + dx * r * Math.cos(a), p.y + r * Math.sin(a), p.z + dz * r * Math.cos(a)];
        this.beam(from, to, 0, c, alpha, 1.5, {});
        from = to;
      }
    }
  }

  /** The way it flew, as recorded: gone by solid, still to come dashed, and the thing itself. */
  private way(z: Zone): void {
    const v = this.v;
    const w = z.path!;
    const c = EFFECT_COLOUR[z.device.kind];
    const left = v.t > z.t ? 1 - (v.t - z.t) / WAY_S : 1;
    let from: Vec3 = [w[1], w[2], w[3]];
    for (let i = 4; i < w.length; i += 4) {
      const to: Vec3 = [w[i + 1], w[i + 2], w[i + 3]];
      const [a, b] = [w[i - 4], w[i]];
      if (b <= v.t) this.beam(from, to, 0.03 * v.metre, c, 0.8 * left, 2, {});
      else if (a >= v.t) this.beam(from, to, 0, c, 0.35, 1.5, { dash: true });
      else {
        const f = (v.t - a) / (b - a);
        const at: Vec3 = [from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1]), from[2] + f * (to[2] - from[2])];
        this.beam(from, at, 0.03 * v.metre, c, 0.8, 2, {});
        this.beam(at, to, 0, c, 0.35, 1.5, { dash: true });
        this.glow(at, 0, 0.3 * v.metre, c, 1, v.t - w[0], 0);
      }
      from = to;
    }
  }

  private place(d: Float32Array, i: number, x: number, y: number, z: number, kind: number, dx: number, dy: number, dz: number, a: number): void {
    d[i] = x;
    d[i + 1] = y;
    d[i + 2] = z;
    d[i + 3] = kind;
    d[i + 4] = dx;
    d[i + 5] = dy;
    d[i + 6] = dz;
    d[i + 7] = Math.max(a, 1e-6);
  }

  private tint(d: Float32Array, i: number, c: Rgb, a: number): void {
    d[i + 12] = c[0];
    d[i + 13] = c[1];
    d[i + 14] = c[2];
    d[i + 15] = a;
  }

  private ground(g: GroundShape, c: Rgb, edge: number, fill: number, age: number, look: number, seed: number, px: number, dash: number, part: number): void {
    const i = this.under.next();
    const d = this.under.data;
    this.place(d, i, g.x, g.y, g.z, FX_GROUND[g.shape], g.dx, part, g.dz, g.a);
    this.tint(d, i, c, edge);
    d[i + 8] = g.b;
    d[i + 9] = g.c;
    d[i + 10] = age;
    d[i + 11] = fill;
    d[i + 16] = look;
    d[i + 17] = seed;
    d[i + 18] = px * this.v.dpr;
    d[i + 19] = dash;
  }

  private air(kind: number, x: number, y: number, z: number, a: number, c: Rgb, alpha: number, age: number, seed: number, look: number): number {
    const i = this.over.next();
    const d = this.over.data;
    this.place(d, i, x, y, z, kind, 0, 0, 0, a);
    this.tint(d, i, c, Math.min(1, alpha));
    d[i + 10] = age;
    d[i + 16] = look;
    d[i + 17] = seed;
    return i;
  }

  /** `front`: how far out of the body it is at, towards the eye. */
  private glow(at: Vec3, lift: number, r: number, c: Rgb, alpha: number, age: number, seed: number, front = 0): void {
    const i = this.air(FX_AIR.glow, at[0], at[1] + lift, at[2], r, c, alpha, age, seed, FX_LOOK.plain);
    this.over.data[i + 8] = front;
  }

  private burst(x: number, y: number, z: number, r: number, c: Rgb, since: number, seed: number, nature: Nature, front = 0): void {
    if (since < 0 || since >= BURST_S) return;
    const flash = nature === 'flash';
    const i = this.air(FX_AIR.burst, x, y, z, r, flash ? WHITE : c, flash ? 1 : 0.85, since, seed, nature === 'fire' ? FX_LOOK.fire : FX_LOOK.plain);
    this.over.data[i + 8] = front;
    this.over.data[i + 9] = flash ? 0.7 * BURST_S : BURST_S;
  }

  /** `px`: never thinner on screen. `lift`: both ends so much higher. */
  private beam(from: Vec3, to: Vec3, width: number, c: Rgb, alpha: number, px: number, more: { dash?: boolean; taper?: boolean; white?: number; age?: number; seed?: number; look?: number; lift?: number }): void {
    const lift = more.lift ?? 0;
    const i = this.air(FX_AIR.beam, from[0], from[1] + lift, from[2], width, c, alpha, more.age ?? 0, more.seed ?? 0, more.dash ? FX_LOOK.none : (more.look ?? FX_LOOK.plain));
    const d = this.over.data;
    d[i + 4] = to[0];
    d[i + 5] = to[1] + lift;
    d[i + 6] = to[2];
    // The ribbon's light falls off to its rims: about half of it is seen.
    d[i + 8] = px * this.v.dpr;
    d[i + 9] = more.taper ? 1 : 0;
    d[i + 11] = more.white ?? 0;
    d[i + 18] = more.dash ? 0.9 : 0.5;
    d[i + 19] = more.dash ? 1 : 0;
  }

  /** A cloud as large as the area: one ball, or several over a wide one, thin enough to see who stands in it. */
  private smoke(g: GroundShape, c: Rgb, since: number, seconds: number, seed: number): void {
    const comes = Math.min(1, since / 0.4);
    const goes = Math.min(1, Math.max(0, seconds - since) / 0.5);
    const grey: Rgb = [0.45 + 0.4 * c[0], 0.45 + 0.4 * c[1], 0.45 + 0.4 * c[2]];
    const wide = g.a > 5 * this.v.metre;
    const n = wide ? 9 : 1;
    const r = (wide ? 0.42 : 1) * g.a * (0.55 + 0.45 * comes);
    for (let k = 0; k < n; k++) {
      // The middle one, then a ring of them: together as wide as the area.
      const a = (k * 2 * Math.PI) / 8 + seed * 6;
      const out = k ? 0.58 * g.a : 0;
      this.air(FX_AIR.smoke, g.x + Math.cos(a) * out, g.y + 0.3 * r, g.z + Math.sin(a) * out, r, grey, (wide ? 0.32 : 0.5) * comes * goes, since, (seed + k * 0.37) % 1, FX_LOOK.smoke);
    }
  }

  /** Flames standing on the ground it covers, their places the same at every look. */
  private flames(g: GroundShape, c: Rgb, since: number, seconds: number, seed: number): void {
    if (since >= seconds) return;
    const m = this.v.metre;
    const goes = Math.min(1, since / 0.15) * Math.min(1, (seconds - since) / 0.35);
    const n = Math.min(24, Math.max(4, Math.round(g.a / m) * 2));
    for (let k = 0; k < n; k++) {
      const p = (seed + k * 0.754878) % 1;
      const q = (seed * 3 + k * 0.569840) % 1;
      let along: number;
      let across: number;
      if (g.shape === 'line') {
        along = p * g.a;
        across = (2 * q - 1) * 0.85 * (g.b + (g.c - g.b) * p);
      } else {
        const r = 0.92 * g.a * Math.sqrt(p);
        const a = g.shape === 'cone' ? (2 * q - 1) * 0.92 * g.b : q * 2 * Math.PI;
        along = Math.cos(a) * r;
        across = Math.sin(a) * r;
      }
      const tall = (0.7 + 0.9 * ((p * 7 + q) % 1)) * m;
      const i = this.air(FX_AIR.flame, g.x + g.dx * along - g.dz * across, g.y, g.z + g.dz * along + g.dx * across, 0.42 * tall, c, 0.85 * goes, since, (p + q) % 1, FX_LOOK.fire);
      this.over.data[i + 8] = tall;
    }
  }

  /** The furthest first: smoke in front of a glow lies over it. */
  private byDistance(): Float32Array {
    const { data, count } = this.over;
    if (count < 2) return data;
    if (this.sorted.length < data.length) {
      this.sorted = new Float32Array(data.length);
      this.far = new Float32Array(data.length / FX_FLOATS);
    }
    const [ex, ey, ez] = this.v.eye;
    const { far, order } = this;
    order.length = count;
    for (let i = 0; i < count; i++) {
      const at = i * FX_FLOATS;
      far[i] = (data[at] - ex) ** 2 + (data[at + 1] - ey) ** 2 + (data[at + 2] - ez) ** 2;
      order[i] = i;
    }
    order.sort((a, b) => far[b] - far[a] || a - b);
    for (let i = 0; i < count; i++) this.sorted.set(data.subarray(order[i] * FX_FLOATS, (order[i] + 1) * FX_FLOATS), i * FX_FLOATS);
    return this.sorted;
  }
}

const WHITE: Rgb = [1, 0.98, 0.92];
