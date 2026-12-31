/**
 * A War Thunder battle for the detector, from the converter's table
 * (`heat3d-wt-replay` 0.5.0 and later; older tables lack the hit and
 * ammunition columns, and the checks that need them are left out).
 *
 * Server replays carry every player's camera (`viewYaw`, `viewPitch`: where
 * the player looks and aims) and turret 25 times a second; a client replay
 * only the recording player's. The game's metres are x east, y up, z north,
 * headings compass degrees; the detector's frame is x east, y north, z up,
 * yaw counter-clockwise from east.
 *
 * What the player could know (the information model's inputs): own and
 * team-mates' line of sight over the level's ground (`sight`), being shot at
 * and hit, the shots and engines others could hear (`sounds`), and the
 * game's markers: in arcade every enemy in sight is marked for the team
 * (a `marker` reveal while any team-mate sees them); realistic and simulator
 * battles mark what a scout or a team-mate's spotting shows, which the replay
 * does not record - so in those modes a team-mate's sight counts as told.
 */

import type { GameRules, HitEvent, MatchInput, RevealEvent, SoundEvent, SusPlayer, ViewTrack } from '../../types';
import { matchFiles, readColumns, type Columns } from '../common/columns';
import type { GameEnv } from '../common/env';
import { groundOf, gridsFromGlb, type Ground } from '../common/terrain';
import { wtGameData, type WtGameData, type WtGun } from './gamedata';
import type { ArmourPlate } from './armour';

export const WT_RULES: GameRules = {
  // A tank's gunner sight zoomed out, or the third-person camera: wide.
  fovDeg: 100,
  vfovDeg: 70,
  lagSec: 0.3,
  // A tank seen going behind a hill is where it went for a while: generous.
  memorySec: 12,
  calloutSec: 1.5,
  reactionFloorSec: 0.2,
  // A vehicle's middle and its size as an aim point (track position = the hull's ground point).
  head: { up: 1.8, radius: 1.4 },
  body: { up: 1.2, radius: 2.4 },
  trackIsEye: false,
};

/** Height of a tank's sight above its track point (m). */
export const EYE_UP = 2.3;

/** One life of one unit: its samples in the detector's frame. */
export interface WtLife {
  life: string;
  player: number;
  vehicle: string;
  /** The vehicle's name in the install's English, else its id. */
  vehicleName: string;
  kind: string;
  t: Float64Array;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  /** Hull heading, detector yaw (deg). */
  hull: Float32Array;
  /** Turret relative to the hull as sent (deg, right positive) and as the converter held it to the drive. */
  turretRaw: Float32Array;
  turret: Float32Array;
  gunPitch: Float32Array;
  alive: Uint8Array;
}

/** A projectile that hit (`shot` row), with what the converter knows of it. */
export interface WtHit {
  t: number;
  shooter: number;
  shooterLife: string;
  victim: number;
  victimLife: string;
  victimVehicle: string;
  victimVehicleName: string;
  /** Shooter's position and the hit point, detector frame. */
  from: [number, number, number];
  at: [number, number, number];
  outcome: string;
  ammoName: string;
  ammoType: string;
  ammoSource: string;
  /** `weapon/slot`: the gun's place in the vehicle's weapon list and the rack, from its reloads ('' not known). */
  ammoSlot: string;
  /** The damage-model part struck (the game's name), where the converter names it. */
  part: string;
  ammoConfidence: number;
  ammoSpeedError: number;
  calibre: number;
  shellSpeed: number;
  /** In the victim's figure frame (x forward, y up, z right): the hit point and the way the shot went. */
  local: [number, number, number] | null;
  dir: [number, number, number] | null;
  key: string;
}

export interface WtMatch {
  input: MatchInput;
  difficulty: string;
  gameMode: string;
  lives: WtLife[];
  lifeByName: Map<string, WtLife>;
  hits: WtHit[];
  /** Per life: the times a round was loaded (0xF0BD; also at rearms and crew changes, and one per weapon). */
  loads: Map<string, number[]>;
  /** Per life: the times it fired (`gun_shot`, `fire_start`: any of its guns). */
  fires: Map<string, number[]>;
  /** Per life: its single cannon shots (`gun_shot`; machine guns and autocannon bursts send `fire_start`). */
  gunShots: Map<string, number[]>;
  /** Kills by killer. */
  kills: { t: number; killer: number; victim: number }[];
  data: WtGameData | null;
  ground: Ground | null;
  /** Damage-model plates of the vehicles hit, read while loading (the checks run without waiting). */
  plates: Map<string, { plates: ArmourPlate[]; turret: [number, number, number] | null } | null>;
  /** What the checks could not use, for the report ("no level", "no catalogue"...). */
  missing: string[];
}

/** The WT match data behind a `MatchInput`, for the War Thunder signals. */
export const WT_MATCH = new WeakMap<MatchInput, WtMatch>();

const NUM = [
  'time', 'x', 'y', 'z', 'heading', 'turretYaw', 'turretYawRaw', 'gunPitch', 'viewYaw', 'viewPitch', 'alive', 'targetX', 'targetY', 'targetZ',
  'hitLocalX', 'hitLocalY', 'hitLocalZ', 'hitDirX', 'hitDirY', 'hitDirZ', 'calibre', 'ammoConfidence', 'ammoSpeedError', 'shellSpeed',
  'isPlayer', 'ai',
];
const TEXT = ['event', 'player', 'userId', 'team', 'life', 'kind', 'Vehicle', 'VehicleName', 'otherLife', 'hitOutcome', 'ammoName', 'ammoType', 'ammoSource', 'ammoSlot', 'hitPartName', 'match', 'hitKey', 'gameMode', 'difficulty', 'other'];

/** Compass degrees (clockwise from north) to the detector's yaw (counter-clockwise from east). */
export const yawOfHeading = (h: number) => 90 - h;

/** A table is War Thunder's when its footer says so or it has the converter's columns. */
export function isWtTable(c: Columns): boolean {
  return c.text.has('life') && c.num.has('viewYaw') && c.text.has('Vehicle');
}

/** The game fills battles up with its own players: their account numbers are negative (kept as unsigned 64-bit). */
export const isBotId = (id: string) => /^-\d+$/.test(id) || (/^\d{19,20}$/.test(id) && BigInt(id) >= 2n ** 63n);

/** Builds the match from its columns (the part the tests drive). */
export function wtMatchOf(c: Columns, name: string, data: WtGameData | null, ground: Ground | null, missing: string[]): WtMatch {
  const n = c.n;
  const T = c.num.get('time')!;
  const X = c.num.get('x')!, Y = c.num.get('y')!, Z = c.num.get('z')!;
  const col = (k: string) => c.num.get(k) ?? new Float64Array(n).fill(NaN);
  const heading = col('heading'), tYaw = col('turretYaw'), tRaw = col('turretYawRaw'), gPitch = col('gunPitch');
  const vYaw = col('viewYaw'), vPitch = col('viewPitch'), alive = col('alive'), isPlayer = col('isPlayer');
  const tx = col('targetX'), ty = col('targetY'), tz = col('targetZ');
  const hlx = col('hitLocalX'), hly = col('hitLocalY'), hlz = col('hitLocalZ'), hdx = col('hitDirX'), hdy = col('hitDirY'), hdz = col('hitDirZ');
  const calibre = col('calibre'), conf = col('ammoConfidence'), spErr = col('ammoSpeedError'), shSpeed = col('shellSpeed');
  const tx_ = (k: string) => c.text.get(k) ?? { codes: new Int32Array(n), labels: [''] };
  const ev = tx_('event'), player = tx_('player'), userId = tx_('userId'), team = tx_('team'), life = tx_('life'), kind = tx_('kind');
  const vehicle = tx_('Vehicle'), vehicleName = tx_('VehicleName'), otherLife = tx_('otherLife'), outcome = tx_('hitOutcome'), ammoName = tx_('ammoName'), ammoType = tx_('ammoType');
  const ammoSource = tx_('ammoSource'), ammoSlot = tx_('ammoSlot'), partName = tx_('hitPartName'), hitKey = tx_('hitKey'), mode = tx_('gameMode'), diff = tx_('difficulty');
  const L = (t: typeof ev, i: number) => t.labels[t.codes[i]];
  const POS = ev.labels.indexOf('position');

  // Players: every unit a player account drives (AI units are left out: no one to judge, and no one who aims).
  const players: SusPlayer[] = [];
  const playerOf = new Map<string, number>();
  const teamIds = new Map<string, number>();
  const lifePlayer = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (isPlayer[i] !== 1) continue;
    const lf = L(life, i);
    if (!lf || lifePlayer.has(lf)) continue;
    const k = kind.labels[kind.codes[i]];
    if (!/^(tank|apc|spaa|truck|aircraft|helicopter|ship|boat)$/.test(k)) continue;
    const name = L(player, i);
    const key = L(userId, i) || name;
    let p = playerOf.get(key);
    if (p === undefined) {
      const tm = L(team, i);
      if (!teamIds.has(tm)) teamIds.set(tm, teamIds.size);
      p = players.length;
      players.push({ key: `wt:${key}`, name, team: teamIds.get(tm)!, side: tm, ...(isBotId(L(userId, i)) ? { bot: true } : {}) });
      playerOf.set(key, p);
    }
    lifePlayer.set(lf, p);
  }

  // Lives: position rows by life, time order.
  const rowsOf = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (ev.codes[i] !== POS) continue;
    const lf = L(life, i);
    if (!lifePlayer.has(lf)) continue;
    let a = rowsOf.get(lf);
    if (!a) rowsOf.set(lf, (a = []));
    a.push(i);
  }
  const lives: WtLife[] = [];
  const lifeByName = new Map<string, WtLife>();
  for (const [lf, rows] of rowsOf) {
    rows.sort((a, b) => T[a] - T[b]);
    const m = rows.length;
    const l: WtLife = {
      life: lf,
      player: lifePlayer.get(lf)!,
      vehicle: L(vehicle, rows[0]),
      vehicleName: L(vehicleName, rows[0]) || L(vehicle, rows[0]),
      kind: L(kind, rows[0]),
      t: new Float64Array(m),
      x: new Float32Array(m),
      y: new Float32Array(m),
      z: new Float32Array(m),
      hull: new Float32Array(m),
      turretRaw: new Float32Array(m),
      turret: new Float32Array(m),
      gunPitch: new Float32Array(m),
      alive: new Uint8Array(m),
    };
    rows.forEach((r, j) => {
      l.t[j] = T[r];
      l.x[j] = X[r];
      l.y[j] = Z[r];
      l.z[j] = Y[r];
      l.hull[j] = yawOfHeading(heading[r]);
      l.turretRaw[j] = tRaw[r];
      l.turret[j] = tYaw[r];
      l.gunPitch[j] = gPitch[r];
      l.alive[j] = alive[r] === 0 ? 0 : 1;
    });
    lives.push(l);
    lifeByName.set(lf, l);
  }

  // View tracks: a player's lives one after another, alive samples with a view only.
  const tracks: ViewTrack[] = [];
  const perPlayer = new Map<number, number[]>();
  for (const [lf, rows] of rowsOf) {
    const p = lifePlayer.get(lf)!;
    let a = perPlayer.get(p);
    if (!a) perPlayer.set(p, (a = []));
    for (const r of rows) if (alive[r] !== 0 && vYaw[r] === vYaw[r]) a.push(r);
  }
  for (const [p, rows] of perPlayer) {
    rows.sort((a, b) => T[a] - T[b]);
    // One sample per instant (two lives never overlap; a duplicate time keeps the first).
    const keep = rows.filter((r, j) => j === 0 || T[r] > T[rows[j - 1]]);
    const m = keep.length;
    if (m < 2) continue;
    // Aircraft and helicopters are airborne: the ground speed limit is not theirs.
    const tr: ViewTrack = { player: p, rate: 25, t: new Float64Array(m), pos: new Float32Array(m * 3), yaw: new Float32Array(m), pitch: new Float32Array(m), airborne: new Uint8Array(m) };
    keep.forEach((r, j) => {
      tr.t[j] = T[r];
      tr.pos[j * 3] = X[r];
      tr.pos[j * 3 + 1] = Z[r];
      tr.pos[j * 3 + 2] = Y[r] + EYE_UP;
      tr.yaw[j] = yawOfHeading(vYaw[r]);
      tr.pitch[j] = vPitch[r];
      tr.airborne![j] = /^(aircraft|helicopter)$/.test(L(kind, r)) ? 1 : 0;
    });
    tracks.push(tr);
  }

  // Hits, kills, loads, the shots others hear.
  const hits: WtHit[] = [];
  const hitEvents: HitEvent[] = [];
  const kills: WtMatch['kills'] = [];
  const loads = new Map<string, number[]>();
  const fires = new Map<string, number[]>();
  const gunShots = new Map<string, number[]>();
  const sounds: SoundEvent[] = [];
  const SHOT = ev.labels.indexOf('shot');
  const KILL = ev.labels.indexOf('kill');
  const LOAD = ev.labels.indexOf('bullet_rearm');
  const GUN_SHOT = ev.labels.indexOf('gun_shot');
  const FIRE = new Set(['gun_shot', 'fire_start', 'launch'].map((k) => ev.labels.indexOf(k)).filter((k) => k >= 0));
  const otherName = c.text.get('other');
  const byName = new Map<string, number>();
  for (const [k, p] of playerOf) byName.set(players[p].name, p), byName.set(k, p);
  const lastShot = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const e = ev.codes[i];
    if (e === SHOT) {
      const sl = L(life, i), vl = L(otherLife, i);
      const s = lifePlayer.get(sl);
      if (s === undefined) continue;
      const v = lifePlayer.get(vl) ?? -1;
      const fin = (a: Float64Array) => a[i] === a[i];
      const local = fin(hlx) && fin(hly) && fin(hlz) && (hlx[i] || hly[i] || hlz[i]) ? ([hlx[i], hly[i], hlz[i]] as [number, number, number]) : null;
      const dir = fin(hdx) && fin(hdy) && fin(hdz) && (hdx[i] || hdy[i] || hdz[i]) ? ([hdx[i], hdy[i], hdz[i]] as [number, number, number]) : null;
      const h: WtHit = {
        t: T[i],
        shooter: s,
        shooterLife: sl,
        victim: v,
        victimLife: vl,
        victimVehicle: '',
        victimVehicleName: '',
        from: [X[i], Z[i], Y[i]],
        at: [tx[i], tz[i], ty[i]],
        outcome: L(outcome, i),
        ammoName: L(ammoName, i),
        ammoType: L(ammoType, i),
        ammoSource: L(ammoSource, i),
        ammoSlot: L(ammoSlot, i),
        part: L(partName, i),
        ammoConfidence: conf[i],
        ammoSpeedError: spErr[i],
        calibre: calibre[i],
        shellSpeed: shSpeed[i],
        local,
        dir,
        key: L(hitKey, i),
      };
      hits.push(h);
      if (v >= 0 && v !== s) {
        const d = Math.hypot(h.at[0] - h.from[0], h.at[1] - h.from[1], h.at[2] - h.from[2]);
        hitEvents.push({ t: h.t, attacker: s, victim: v, kill: h.outcome === 'kill', distance: d === d ? d : undefined });
      }
      // A shot is heard: one sound a shooter and second (a burst of hits is one shot).
      if (!(T[i] - (lastShot.get(sl) ?? -Infinity) < 1)) {
        sounds.push({ t: T[i], player: s, pos: [X[i], Z[i], Y[i] + 2], kind: 'shot', radius: 1500 });
        lastShot.set(sl, T[i]);
      }
    } else if (e === KILL) {
      const k = lifePlayer.get(L(life, i));
      const vName = otherName ? otherName.labels[otherName.codes[i]] : '';
      if (k !== undefined) kills.push({ t: T[i], killer: k, victim: byName.get(vName) ?? -1 });
    } else if (e === LOAD) {
      const lf = L(life, i);
      let a = loads.get(lf);
      if (!a) loads.set(lf, (a = []));
      a.push(T[i]);
    } else if (FIRE.has(e)) {
      const lf = L(life, i);
      let a = fires.get(lf);
      if (!a) fires.set(lf, (a = []));
      a.push(T[i]);
      if (e === GUN_SHOT) {
        let g = gunShots.get(lf);
        if (!g) gunShots.set(lf, (g = []));
        g.push(T[i]);
      }
      const p = lifePlayer.get(lf);
      if (p !== undefined) sounds.push({ t: T[i], player: p, pos: [X[i], Z[i], Y[i] + 2], kind: 'shot', radius: 1500 });
    }
  }
  for (const h of hits) {
    const v = lifeByName.get(h.victimLife);
    h.victimVehicle = v?.vehicle ?? '';
    h.victimVehicleName = v?.vehicleName ?? '';
  }
  for (const a of loads.values()) a.sort((x, y) => x - y);
  for (const a of fires.values()) a.sort((x, y) => x - y);
  for (const a of gunShots.values()) a.sort((x, y) => x - y);

  // Engines: a running vehicle is heard close by (a sound every 2 s per life while it moves).
  for (const l of lives) {
    let last = -Infinity;
    for (let j = 1; j < l.t.length; j++) {
      if (!l.alive[j] || l.t[j] - last < 2) continue;
      const dt = l.t[j] - l.t[j - 1];
      const v = dt > 0 ? Math.hypot(l.x[j] - l.x[j - 1], l.y[j] - l.y[j - 1]) / dt : 0;
      if (v < 1) continue;
      sounds.push({ t: l.t[j], player: l.player, pos: [l.x[j], l.y[j], l.z[j] + 1], kind: 'engine', radius: 150 });
      last = l.t[j];
    }
  }
  sounds.sort((a, b) => a.t - b.t);

  const difficulty = L(diff, 0);
  const gameMode = L(mode, 0);
  const reveals: RevealEvent[] = [];
  const input: MatchInput = {
    game: 'warthunder',
    match: name,
    map: '',
    source: name,
    players,
    tracks,
    yUp: true,
    weapons: [],
    shots: [],
    hits: hitEvents,
    sounds,
    reveals,
    sight: null,
    rules: { ...WT_RULES, calloutSec: difficulty === 'AB' ? 0.5 : WT_RULES.calloutSec, maxGroundSpeed: 40 },
  };
  const wt: WtMatch = {
    input,
    difficulty,
    gameMode,
    lives,
    lifeByName,
    hits,
    loads,
    fires,
    gunShots,
    kills,
    data,
    ground,
    plates: new Map(),
    missing,
  };
  if (ground) input.sight = wtSight(wt, ground);
  if (ground && difficulty === 'AB') reveals.push(...arcadeMarkers(wt, ground));
  WT_MATCH.set(input, wt);
  return wt;
}

/** A life's sample index at or before t (-1 before its first). */
export function lifeAt(l: WtLife, t: number): number {
  const a = l.t;
  if (!a.length || t < a[0]) return -1;
  let lo = 0, hi = a.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (a[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where a player's unit was at t (any of its lives; within 0.5 s of a sample), detector frame, or null. */
export function unitAt(wt: WtMatch, player: number, t: number): { life: WtLife; i: number } | null {
  for (const l of livesOf(wt, player)) {
    if (t < l.t[0] - 0.5 || t > l.t[l.t.length - 1] + 0.5) continue;
    const i = lifeAt(l, t);
    const j = i < 0 ? 0 : i;
    if (Math.abs(l.t[j] - t) <= 0.5 && l.alive[j]) return { life: l, i: j };
  }
  return null;
}

const livesByPlayer = new WeakMap<WtMatch, Map<number, WtLife[]>>();
export function livesOf(wt: WtMatch, player: number): WtLife[] {
  let m = livesByPlayer.get(wt);
  if (!m) {
    m = new Map();
    for (const l of wt.lives) {
      const a = m.get(l.player) ?? [];
      a.push(l);
      m.set(l.player, a);
    }
    livesByPlayer.set(wt, m);
  }
  return m.get(player) ?? [];
}

/** Sight bucket (s): line of sight is worked out once per pair and quarter second. */
const SIGHT_STEP = 0.5;

/**
 * Line of sight over the level's ground, from the observer's sight to the top of the target's vehicle or its middle
 * (either visible counts). Worked out per pair and half second and kept.
 */
export function wtSight(wt: WtMatch, ground: Ground): MatchInput['sight'] {
  const memo = new Map<number, Int8Array>();
  const tracks = new Map<number, ViewTrack>();
  for (const tr of wt.input.tracks) tracks.set(tr.player, tr);
  let tEnd = 0;
  for (const l of wt.lives) tEnd = Math.max(tEnd, l.t[l.t.length - 1]);
  const steps = Math.ceil(tEnd / SIGHT_STEP) + 2;
  const clearAt = (observer: number, target: number, t: number, eye: [number, number, number] | null): boolean | null => {
    const b = Math.floor(t / SIGHT_STEP);
    const k = observer * 4096 + target;
    let a = memo.get(k);
    if (!a) memo.set(k, (a = new Int8Array(steps).fill(-1)));
    if (b >= 0 && b < steps && a[b] >= 0) return a[b] === 1;
    const o = eye ?? (() => {
      const u = unitAt(wt, observer, t);
      return u ? ([u.life.x[u.i], u.life.y[u.i], u.life.z[u.i] + EYE_UP] as [number, number, number]) : null;
    })();
    const tg = unitAt(wt, target, t);
    if (!o || !tg) return null;
    const gx = tg.life.x[tg.i], gy = tg.life.y[tg.i], gz = tg.life.z[tg.i];
    const top = !ground.blocks(o[0], o[1], o[2], gx, gy, gz + 2.4, 1);
    const clear = top || !ground.blocks(o[0], o[1], o[2], gx, gy, gz + 1.2, 1);
    if (b >= 0 && b < steps) a[b] = clear ? 1 : 0;
    return clear;
  };
  const sight = {
    clear(observer: number, i: number, target: number) {
      const tr = tracks.get(observer);
      if (!tr) return null;
      return clearAt(observer, target, tr.t[i], [tr.pos[i * 3], tr.pos[i * 3 + 1], tr.pos[i * 3 + 2]]);
    },
    clearAt,
  };
  return sight;
}

/** Arcade battles mark every enemy any team-mate sees, for the whole team: one reveal per stretch of being seen. */
function arcadeMarkers(wt: WtMatch, ground: Ground): RevealEvent[] {
  const out: RevealEvent[] = [];
  const s = wt.input.sight as ReturnType<typeof wtSight> & { clearAt: (o: number, t: number, at: number, e: null) => boolean | null };
  const ps = wt.input.players;
  let tEnd = 0;
  for (const l of wt.lives) tEnd = Math.max(tEnd, l.t[l.t.length - 1]);
  void ground;
  for (let target = 0; target < ps.length; target++) {
    let open = -1;
    for (let t = 0; t <= tEnd; t += 1) {
      let seen = false;
      for (let o = 0; o < ps.length && !seen; o++) if (ps[o].team !== ps[target].team && s.clearAt(o, target, t, null)) seen = true;
      if (seen && open < 0) open = t;
      if (!seen && open >= 0) {
        for (let tm = 0; tm < 2; tm++) if (tm !== ps[target].team) out.push({ t0: open, t1: t + 3, target, team: tm, kind: 'marker' });
        open = -1;
      }
    }
  }
  return out;
}

/** Reads a War Thunder match: the table, the level's ground and the catalogue where the environment has them. */
export async function loadWt(files: File[], env?: GameEnv): Promise<MatchInput> {
  const mf = await matchFiles(files);
  if (!mf) throw new Error('no War Thunder table');
  const c = await readColumns(mf.table, NUM, TEXT);
  if (!isWtTable(c)) throw new Error('not a War Thunder table');
  const missing: string[] = [];
  const map = String((mf.manifest?.map as string | undefined) ?? (mf.doc?.map as string | undefined) ?? '');
  let ground: Ground | null = null;
  if (env?.level && map) {
    const src = await env.level('warthunder', map).catch(() => null);
    const grids = src ? await gridsFromGlb(src, true).catch(() => []) : [];
    if (grids.length) ground = groundOf(grids);
  }
  if (!ground) missing.push('level');
  const raw = env?.ranges ? await env.ranges('warthunder').catch(() => null) : null;
  const guns = env?.data ? ((await env.data('warthunder', 'wt-guns.json').catch(() => null)) as Record<string, WtGun> | null) : null;
  const heat = env?.data ? ((await env.data('warthunder', 'wt-heat.json').catch(() => null)) as Record<string, { mm: number; type?: string }> | null) : null;
  const data = raw ? wtGameData(raw, guns ?? undefined, heat ?? undefined) : null;
  if (!data) missing.push('catalogue');
  if (data && !data.guns.size) missing.push('gun data');
  const wt = wtMatchOf(c, mf.name, data, ground, missing);
  wt.input.map = map;
  if (env?.plates) {
    // The plates of every vehicle a kinetic round went into (the penetration check's), read once each.
    const want = new Set<string>();
    for (const h of wt.hits) if ((h.outcome === 'penetration' || h.outcome === 'kill') && h.victimVehicle) want.add(h.victimVehicle);
    await Promise.all([...want].map(async (v) => wt.plates.set(v, await env.plates!('warthunder', v).catch(() => null))));
  } else missing.push('model pack');
  return wt.input;
}
