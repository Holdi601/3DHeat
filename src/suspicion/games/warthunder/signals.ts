/**
 * War Thunder's own signals, beside the generic aim and information ones.
 *
 * Ballistics and game state, against the game's own numbers (the user's
 * install, read by the converter's ranges catalogue). War Thunder works out
 * penetration, reloads and shell flight on its server, so a moment that breaks
 * them is as likely a game bug, a gap in the damage model or in our reading as
 * help: each says "cheat or game bug" and counts for little on its own.
 *
 * - `wt.pen`: a round got through more armour than it can (the first plate along its way in, line of sight): a
 *   kinetic round against its penetration table at that range, a shaped charge (HEAT, HEAT-FS, ATGM) against its
 *   jet's penetration (`wt-heat.json` from the install, the same at any range).
 * - `wt.reach`: a hit from farther than the round flies.
 * - `wt.shell`: a round arriving faster than its own drag allows (the converter's `ammoSpeedError`).
 * - `wt.reload`: the main gun loaded faster than the best crew can.
 * - `wt.traverse`: the turret turned faster than its drive (the turret as the replay sends it).
 *
 * Aim and information:
 *
 * - `wt.lead`: the first round at a crossing target far away hit, where the lead it needed was large (no lead
 *   marker in realistic battles; judged against everyone's first-round hits).
 * - `wt.leadAir`, `wt.leadNaval`: the same for an aircraft's first burst at an aircraft and a ship's first salvo at
 *   a ship (3D lead for aircraft).
 * - `wt.turret`: the gun kept following an enemy behind a hill whom neither the player nor any team-mate could
 *   see or had seen, heard or had marked - the gun, not the camera, which players turn freely to look around.
 */

import type { Kit, MatchInput, Observation, SignalModule } from '../../types';
import { firstPlate } from './armour';
import { flightTime, KINETIC, penetrationAt, type WtShell } from './gamedata';
import { EYE_UP, lifeAt, livesOf, unitAt, WT_MATCH, type WtHit, type WtLife, type WtMatch } from './load';

const DEG = Math.PI / 180;
const GAMES = ['warthunder'];
const GROUND = /^(tank|apc|spaa|truck)$/;
/**
 * Plates judged: rolled and cast steel armour, whose thickness is what it stops (composite, reactive, screens and the
 * modules inside - a breech's "thickness" is its strength - are left out).
 */
const STEEL = /^(RHA|CHA|cast|armor_cast|rha|cha|hhrha|armor_rha|armor_cha)/i;

/** The shells of one burst of hits on one unit: the first hit of a round (a round's hits come within 0.15 s). */
function rounds(wt: WtMatch): WtHit[] {
  const out: WtHit[] = [];
  const last = new Map<string, number>();
  const hits = [...wt.hits].sort((a, b) => a.t - b.t);
  for (const h of hits) {
    const k = `${h.shooterLife}|${h.victimLife}`;
    if (h.t - (last.get(k) ?? -Infinity) > 0.15) out.push(h);
    last.set(k, h.t);
  }
  return out;
}

function shellOf(wt: WtMatch, h: WtHit): WtShell | null {
  if (!wt.data || !h.ammoName) return null;
  return wt.data.shells.get(h.ammoName.toLowerCase()) ?? null;
}

/** The converter is sure of the round (its kill named it, or the slot a kill named). */
const sure = (h: WtHit) => /^(recorded|slot|slot-speed)$/.test(h.ammoSource) && !(h.ammoConfidence < 0.85);
/**
 * The round is the one its kill names. A slot's round is not enough for armour: a vehicle with a cannon and a
 * missile (or a machine gun) has the slot's round put on the others' hits too.
 */
const named = (h: WtHit) => h.ammoSource === 'recorded';

const distOf = (h: WtHit) => Math.hypot(h.at[0] - h.from[0], h.at[1] - h.from[1], h.at[2] - h.from[2]);

const facts = (h: WtHit, extra: Record<string, number | string>) => ({ cause: 'cheat-or-bug', round: h.ammoName, vehicle: h.victimVehicleName || h.victimVehicle, ...extra });

const pen: SignalModule = {
  id: 'wt.pen',
  family: 'ballistics',
  games: GAMES,
  judge: { kind: 'self', tail: 'high', hardLimit: 1.4, power: 0.3, cap: 1.5, minBaseline: 1e9 },
  observe(m: MatchInput): Observation[] {
    const wt = WT_MATCH.get(m);
    if (!wt?.data || !wt.plates.size) return [];
    const out: Observation[] = [];
    for (const h of wt.hits) {
      if (h.outcome !== 'penetration' && h.outcome !== 'kill') continue;
      if (!h.local || !h.dir || !named(h)) continue;
      const s = shellOf(wt, h);
      // A shaped charge's penetration is the same at any range, and it is not turned toward the plate.
      const heatMm = wt.data.heat.get((h.ammoName || '').toLowerCase());
      const shaped = heatMm !== undefined && !(s && KINETIC.test(s.ammoType));
      if (!shaped && (!s || !KINETIC.test(s.ammoType))) continue;
      const model = wt.plates.get(h.victimVehicle);
      if (!model?.plates.length) continue;
      const d = distOf(h);
      const p = shaped ? heatMm! : penetrationAt(s!, d);
      if (!(p > 0)) continue;
      const dl = Math.hypot(...h.dir) || 1;
      const dir: [number, number, number] = [h.dir[0] / dl, h.dir[1] / dl, h.dir[2] / dl];
      // From a little outside the hit point, along the way the round went.
      const back = 3;
      const o: [number, number, number] = [h.local[0] - dir[0] * back, h.local[1] - dir[1] * back, h.local[2] - dir[2] * back];
      const victim = wt.lifeByName.get(h.victimLife);
      const vi = victim ? lifeAt(victim, h.t) : -1;
      const turret = victim && vi >= 0 ? victim.turretRaw[vi] : NaN;
      // The plate the game says the round struck; its angle where the round's way in meets it.
      const struck = h.part ? model.plates.filter((q) => q.name.replace(/_dm$/, '') === h.part.replace(/_dm$/, '')) : [];
      if (!struck.length || !(struck[0].mm !== undefined && struck[0].mm > 0) || !STEEL.test(struck[0].cls ?? '')) continue;
      const yawR = Number.isFinite(turret) ? turret * DEG : 0;
      if (!model.turret && Math.abs(yawR) > 3 * DEG && struck[0].part !== 'hull') continue;
      const plate = firstPlate(struck, o, dir, back + 1.5, yawR, model.turret);
      // Past 75 degrees the game bounces most rounds, and a small error in the angle is a large one in thickness.
      if (!plate || plate.cos < 0.26) continue;
      // Overmatch: a round three times the plate's thickness goes through whatever the angle.
      const cal = s ? s.ballisticCaliber ?? s.caliber ?? h.calibre : h.calibre;
      const need = !shaped && cal && cal >= 3 * plate.mm ? plate.mm : plate.los;
      const ratio = need / p;
      if (!(ratio > 1)) continue;
      out.push({
        signal: 'wt.pen',
        player: h.shooter,
        target: h.victim >= 0 ? h.victim : undefined,
        t0: h.t - 0.5,
        t1: h.t + 0.5,
        value: ratio,
        p: ratio > 2 ? 0.003 : ratio > 1.4 ? 0.02 : 0.2,
        facts: facts(h, { plate: plate.plate, armour: Math.round(need), pen: Math.round(p), range: Math.round(d), angle: Math.round(Math.acos(Math.min(1, plate.cos)) / DEG), shaped: shaped ? 1 : 0 }),
      });
    }
    return out;
  },
};

const reach: SignalModule = {
  id: 'wt.reach',
  family: 'ballistics',
  games: GAMES,
  judge: { kind: 'self', tail: 'high', hardLimit: 1.03, power: 0.35, cap: 2, minBaseline: 1e9 },
  observe(m) {
    const wt = WT_MATCH.get(m);
    if (!wt?.data) return [];
    const out: Observation[] = [];
    for (const h of rounds(wt)) {
      const s = shellOf(wt, h);
      if (!s?.maxDistance || !sure(h)) continue;
      const d = distOf(h);
      const ratio = d / s.maxDistance;
      if (!(ratio > 1)) continue;
      out.push({ signal: 'wt.reach', player: h.shooter, target: h.victim >= 0 ? h.victim : undefined, t0: h.t - 1, t1: h.t + 0.5, value: ratio, p: ratio > 1.03 ? 0.002 : 0.3, facts: facts(h, { range: Math.round(d), reach: Math.round(s.maxDistance) }) });
    }
    return out;
  },
};

const shell: SignalModule = {
  id: 'wt.shell',
  family: 'ballistics',
  games: GAMES,
  judge: { kind: 'self', tail: 'high', hardLimit: 0.1, power: 0.35, cap: 2, minBaseline: 1e9 },
  observe(m) {
    const wt = WT_MATCH.get(m);
    if (!wt) return [];
    const out: Observation[] = [];
    for (const h of wt.hits) {
      if (!(h.ammoSpeedError > 0.04) || !sure(h)) continue;
      out.push({
        signal: 'wt.shell',
        player: h.shooter,
        target: h.victim >= 0 ? h.victim : undefined,
        t0: h.t - 1,
        t1: h.t + 0.5,
        value: h.ammoSpeedError,
        p: h.ammoSpeedError > 0.2 ? 0.001 : h.ammoSpeedError > 0.1 ? 0.01 : 0.2,
        facts: facts(h, { faster: Math.round(h.ammoSpeedError * 100), speed: Math.round(h.shellSpeed) }),
      });
    }
    return out;
  },
};

/** A life's main gun from the catalogue: one cannon (a second gun would load rounds of its own between). */
function oneGun(wt: WtMatch, vehicle: string): boolean {
  const ws = wt.data?.unitWeapons.get(vehicle.toLowerCase());
  if (!ws) return false;
  return ws.filter((w) => /^(gun|cannon)$/.test(w.cls) && w.shells.length).length === 1;
}

/** Aced loader and the best rack: the fastest reload a crew gets, as a share of the gun's base reload. */
const BEST_CREW = 0.77;

/**
 * The main gun's shots one after another: a cannon's single shots (`gun_shot`; machine guns and autocannons send
 * bursts) of a vehicle with one cannon that is loaded by hand or by a slow autoloader. Two shots closer together
 * than the best crew can load are shots fired faster than the game allows.
 */
const reload: SignalModule = {
  id: 'wt.reload',
  family: 'state',
  games: GAMES,
  judge: { kind: 'self', tail: 'low', hardLimit: 0.92, power: 0.4, cap: 2, minBaseline: 1e9 },
  observe(m) {
    const wt = WT_MATCH.get(m);
    if (!wt?.data) return [];
    const out: Observation[] = [];
    for (const [life, shots] of wt.gunShots) {
      const l = wt.lifeByName.get(life);
      if (!l || !GROUND.test(l.kind) || !oneGun(wt, l.vehicle)) continue;
      const g = wt.data.guns.get(l.vehicle.toLowerCase());
      if (!g?.shotFreq || g.shotFreq > 1) continue;
      const best = (1 / g.shotFreq) * (g.autoLoader ? 1 : BEST_CREW) * Math.min(1, g.reloadMultMin ?? 1);
      for (let j = 1; j < shots.length; j++) {
        const gap = shots[j] - shots[j - 1];
        if (gap < 0.2 || gap > best * 0.9) continue;
        const ratio = gap / best;
        out.push({ signal: 'wt.reload', player: l.player, t0: shots[j - 1] - 0.5, t1: shots[j] + 0.5, value: ratio, p: ratio < 0.8 ? 0.002 : ratio < 0.92 ? 0.02 : 0.3, facts: { cause: 'cheat-or-bug', vehicle: l.vehicleName, reload: Math.round(gap * 10) / 10, best: Math.round(best * 10) / 10 } });
      }
    }
    return out;
  },
};

/** Turret drive plus the best crew and the drive modifications (generous). */
const DRIVE_HEADROOM = 1.75;

/**
 * Fastest the turret turned over any two seconds of the life in which the hull stood still in its heading
 * (deg/s), from the replay's own turret. While the hull turns, the game holds the gun on its aim, so the turret on
 * the hull turns with the hull's speed: those seconds say nothing about the drive.
 */
export function fastestTurn(l: WtLife): { rate: number; t: number } {
  let best = { rate: 0, t: NaN };
  let j0 = 0;
  for (let j = 1; j < l.t.length; j++) {
    while (l.t[j] - l.t[j0] > 2.05) j0++;
    if (l.t[j] - l.t[j0] < 1.95 || !l.alive[j]) continue;
    // Sum of the turns along the second (each step wrapped), so a turn through 180 degrees counts as it went.
    let turned = 0;
    let ok = true;
    for (let k = j0 + 1; k <= j; k++) {
      const a = l.hull[k - 1] - l.turretRaw[k - 1], b = l.hull[k] - l.turretRaw[k];
      if (!(a === a && b === b)) {
        ok = false;
        break;
      }
      let d = (b - a) % 360;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      // A jump of the sent value (a correction) is not a turn.
      if (Math.abs(d) > 30) {
        ok = false;
        break;
      }
      turned += d;
    }
    // The hull still (turning under 8 degrees in the two seconds): the turret's turn is its drive's alone, in either frame.
    let hullTurn = (l.hull[j] - l.hull[j0]) % 360;
    if (hullTurn > 180) hullTurn -= 360;
    if (hullTurn < -180) hullTurn += 360;
    if (!ok || Math.abs(hullTurn) > 8) continue;
    const rate = Math.abs(turned) / (l.t[j] - l.t[j0]);
    if (rate > best.rate) best = { rate, t: l.t[j0] };
  }
  return best;
}

const traverse: SignalModule = {
  id: 'wt.traverse',
  family: 'state',
  games: GAMES,
  judge: { kind: 'self', tail: 'high', hardLimit: 1.5, power: 0.25, cap: 1.5, minBaseline: 1e9 },
  observe(m) {
    const wt = WT_MATCH.get(m);
    if (!wt) return [];
    const out: Observation[] = [];
    // Each vehicle's fastest turn by everyone who drove it: the population's own limit where the catalogue has none.
    const fast = wt.lives.filter((l) => GROUND.test(l.kind)).map((l) => ({ l, f: fastestTurn(l) }));
    for (const { l, f } of fast) {
      if (!(f.rate > 0)) continue;
      const g = wt.data?.guns.get(l.vehicle.toLowerCase());
      let limit = g?.speedYaw ? g.speedYaw * DRIVE_HEADROOM : NaN;
      let basis = 'game';
      if (!(limit > 0)) {
        const others = fast.filter((o) => o.l.vehicle === l.vehicle && o.l.player !== l.player).map((o) => o.f.rate);
        if (others.length < 2) continue;
        limit = Math.max(...others) * 1.3;
        basis = 'others';
      }
      const ratio = f.rate / limit;
      if (!(ratio > 1)) continue;
      out.push({ signal: 'wt.traverse', player: l.player, t0: f.t, t1: f.t + 1, value: ratio, p: ratio > 2 ? 0.003 : ratio > 1.5 ? 0.02 : 0.3, facts: { cause: 'cheat-or-bug', vehicle: l.vehicleName, rate: Math.round(f.rate), limit: Math.round(limit), basis } });
    }
    return out;
  },
};

/** Where a life was at t (linear between samples), or null outside it. */
function posOf(l: WtLife, t: number): [number, number, number] | null {
  const i = lifeAt(l, t);
  if (i < 0 || i >= l.t.length - 1) return null;
  const f = (t - l.t[i]) / Math.max(1e-6, l.t[i + 1] - l.t[i]);
  if (l.t[i + 1] - l.t[i] > 1) return null;
  return [l.x[i] + (l.x[i + 1] - l.x[i]) * f, l.y[i] + (l.y[i + 1] - l.y[i]) * f, l.z[i] + (l.z[i + 1] - l.z[i]) * f];
}

/** Times a life fired in [t0, t1] (any of its guns). */
function firesIn(wt: WtMatch, life: string, t0: number, t1: number): number {
  const a = wt.fires.get(life) ?? [];
  let n = 0;
  for (const x of a) if (x >= t0 && x <= t1) n++;
  return n;
}

const lead: SignalModule = {
  id: 'wt.lead',
  family: 'aim',
  games: GAMES,
  judge: { kind: 'value', tail: 'high', power: 0.35, cap: 1.5, minBaseline: 40 },
  observe(m) {
    const wt = WT_MATCH.get(m);
    if (!wt || wt.difficulty === 'AB') return [];
    const out: Observation[] = [];
    const hitBefore = new Map<string, number[]>();
    for (const h of wt.hits) {
      const a = hitBefore.get(h.shooterLife);
      if (a) a.push(h.t);
      else hitBefore.set(h.shooterLife, [h.t]);
    }
    for (const h of rounds(wt)) {
      const sl = wt.lifeByName.get(h.shooterLife);
      const vl = wt.lifeByName.get(h.victimLife);
      if (!sl || !vl || !GROUND.test(vl.kind) || !GROUND.test(sl.kind) || sl.kind === 'spaa') continue;
      const d = distOf(h);
      if (!(d > 600)) continue;
      const s = shellOf(wt, h);
      const tof = s ? flightTime(s, d) : d / 900;
      if (!(tof > 0) || tof > 6) continue;
      const tf = h.t - tof;
      const a = posOf(vl, tf);
      const b = posOf(vl, h.t);
      const shooter = posOf(sl, tf);
      if (!a || !b || !shooter) continue;
      const v = [(b[0] - a[0]) / tof, (b[1] - a[1]) / tof];
      const ux = a[0] - shooter[0], uy = a[1] - shooter[1];
      const ul = Math.hypot(ux, uy) || 1;
      // Speed across the line of fire.
      const across = Math.abs(v[0] * (-uy / ul) + v[1] * (ux / ul));
      if (!(across > 3)) continue;
      // The first round at it: the life fired nothing and hit nothing in the 15 s before (its own shot is within a
      // moment of tf), and the round is a cannon's.
      if (!sure(h) || !((s?.caliber ?? 0) >= 37)) continue;
      const prior = firesIn(wt, h.shooterLife, tf - 15, tf - 0.4) + (hitBefore.get(h.shooterLife)?.some((x) => x > tf - 15 && x < tf - 0.2) ? 1 : 0);
      if (prior > 0) continue;
      const mrad = ((across * tof) / d) * 1000;
      out.push({ signal: 'wt.lead', player: h.shooter, target: h.victim >= 0 ? h.victim : undefined, t0: tf - 1, t1: h.t + 0.5, value: mrad, facts: { range: Math.round(d), speed: Math.round(across * 3.6), lead: Math.round(mrad * 10) / 10, flight: Math.round(tof * 100) / 100 } });
    }
    return out;
  },
};

/**
 * The same for aircraft at aircraft and ships at ships: the first hit of a burst (nothing fired by the life in the
 * seconds before), at range, on a target crossing the line of fire; the lead it needed, in thousandths of the
 * distance (3D for aircraft). Judged per kind against everyone's first hits of that kind. Weak: the game's own
 * sights and fire control help legitimately, a good pilot leads by eye; it counts only where it stands out often.
 */
function leadOf(id: string, shooterKind: RegExp, victimKind: RegExp, minRange: number, maxFlight: number, quiet: number, minAcross: number, fallbackSpeed: number): SignalModule {
  return {
    id,
    family: 'aim',
    games: GAMES,
    judge: { kind: 'value', tail: 'high', power: 0.3, cap: 1.5, minBaseline: 40 },
    observe(m) {
      const wt = WT_MATCH.get(m);
      if (!wt || wt.difficulty === 'AB') return [];
      const out: Observation[] = [];
      const hitTimes = new Map<string, number[]>();
      for (const h of wt.hits) {
        const a = hitTimes.get(h.shooterLife);
        if (a) a.push(h.t);
        else hitTimes.set(h.shooterLife, [h.t]);
      }
      for (const h of rounds(wt)) {
        const sl = wt.lifeByName.get(h.shooterLife);
        const vl = wt.lifeByName.get(h.victimLife);
        if (!sl || !vl || !shooterKind.test(sl.kind) || !victimKind.test(vl.kind)) continue;
        const d = distOf(h);
        if (!(d > minRange)) continue;
        const s = shellOf(wt, h);
        let tof = s ? flightTime(s, d) : NaN;
        if (!(tof > 0)) tof = d / fallbackSpeed;
        if (tof > maxFlight) continue;
        const tf = h.t - tof;
        const a = posOf(vl, tf);
        const b = posOf(vl, h.t);
        const shooter = posOf(sl, tf);
        if (!a || !b || !shooter) continue;
        const v = [(b[0] - a[0]) / tof, (b[1] - a[1]) / tof, (b[2] - a[2]) / tof];
        const u = [a[0] - shooter[0], a[1] - shooter[1], a[2] - shooter[2]];
        const ul = Math.hypot(u[0], u[1], u[2]) || 1;
        const along = (v[0] * u[0] + v[1] * u[1] + v[2] * u[2]) / ul;
        const across = Math.sqrt(Math.max(0, v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - along ** 2));
        if (!(across > minAcross)) continue;
        // The first of a burst: the life fired nothing and hit nothing in the seconds before.
        const prior = firesIn(wt, h.shooterLife, tf - quiet, tf - 0.3) + ((hitTimes.get(h.shooterLife) ?? []).some((x) => x > tf - quiet && x < h.t - 0.2) ? 1 : 0);
        if (prior > 0) continue;
        const mrad = ((across * tof) / d) * 1000;
        out.push({ signal: id, player: h.shooter, target: h.victim >= 0 ? h.victim : undefined, t0: tf - 2, t1: h.t + 1, value: mrad, facts: { range: Math.round(d), speed: Math.round(across * 3.6), lead: Math.round(mrad * 10) / 10, flight: Math.round(tof * 100) / 100 } });
      }
      return out;
    },
  };
}

const leadAir = leadOf('wt.leadAir', /^(aircraft|helicopter)$/, /^(aircraft|helicopter)$/, 300, 3, 4, 40, 850);
const leadNaval = leadOf('wt.leadNaval', /^(ship|boat)$/, /^(ship|boat)$/, 1500, 30, 15, 4, 800);

/** Gun (turret + elevation) direction of a life at sample i, the detector's yaw and pitch (deg). */
function gunDir(l: WtLife, i: number): [number, number] | null {
  const tr = l.turret[i];
  if (!(tr === tr)) return null;
  return [l.hull[i] - tr, l.gunPitch[i] === l.gunPitch[i] ? l.gunPitch[i] : 0];
}

/** The gun points at a target within this (deg) or its size, whichever is more. */
const ON_GUN = 1.2;
/** Runs shorter than this are not measured (s). */
const MIN_RUN = 1;
const STEP = 0.5;
/** A unit this close to where its life began is at its spawn (m). */
const SPAWN_NEAR = 200;

const turret: SignalModule = {
  id: 'wt.turret',
  family: 'info',
  games: GAMES,
  // 7 s: on 538 clean player-battles the longest run that followed a moving enemy was 3.6 s (a still one, halved, 6).
  judge: { kind: 'value', tail: 'high', hardLimit: 7, power: 0.6, cap: 3, minBaseline: 30 },
  observe(m: MatchInput, kit: Kit) {
    const wt = WT_MATCH.get(m);
    if (!wt || !m.sight) return [];
    const out: Observation[] = [];
    const ps = m.players;
    for (const l of wt.lives) {
      if (!GROUND.test(l.kind)) continue;
      const o = l.player;
      // Per enemy: the run of samples with the gun on them while hidden and unknown.
      const runs = new Map<number, { t0: number; t1: number; n: number; turned: number; last: number }>();
      const close = (e: number) => {
        const r = runs.get(e);
        runs.delete(e);
        // Runs of a second or more are measured (the baseline needs the short ones too); the value is how long the
        // gun followed, a run that never turned (an enemy standing still, a ridge it may come over) half, at most 6.
        if (!r || r.t1 - r.t0 < MIN_RUN) return;
        const secs = r.t1 - r.t0;
        out.push({ signal: 'wt.turret', player: o, target: e, t0: r.t0, t1: r.t1 + STEP, value: r.turned >= 3 ? secs : Math.min(6, secs / 2), facts: { seconds: Math.round(secs * 10) / 10, turned: Math.round(r.turned) } });
      };
      let next = -Infinity;
      for (let i = 0; i < l.t.length; i++) {
        const t = l.t[i];
        if (t < next || !l.alive[i]) continue;
        next = t + STEP;
        const g = gunDir(l, i);
        if (!g) continue;
        const eye: [number, number, number] = [l.x[i], l.y[i], l.z[i] + EYE_UP];
        for (let e = 0; e < ps.length; e++) {
          if (ps[e].team === ps[o].team) continue;
          const u = unitAt(wt, e, t);
          if (!u) {
            close(e);
            continue;
          }
          const tx = u.life.x[u.i], ty = u.life.y[u.i], tz = u.life.z[u.i] + 1.2;
          // Where the enemy spawns everyone knows: a unit still near where its life began is not hidden knowledge.
          if (Math.hypot(tx - u.life.x[0], ty - u.life.y[0]) < SPAWN_NEAR) {
            close(e);
            continue;
          }
          const dx = tx - eye[0], dy = ty - eye[1], dz = tz - eye[2];
          const dd = Math.hypot(dx, dy);
          if (dd < 60 || dd > 3000) {
            close(e);
            continue;
          }
          const yaw = Math.atan2(dy, dx) / DEG;
          const pitch = Math.atan2(dz, dd) / DEG;
          let dyaw = (g[0] - yaw) % 360;
          if (dyaw > 180) dyaw -= 360;
          if (dyaw < -180) dyaw += 360;
          const size = Math.atan(3 / dd) / DEG;
          const on = Math.abs(dyaw) < Math.max(ON_GUN, size) && Math.abs(g[1] - pitch) < 6;
          if (!on) {
            close(e);
            continue;
          }
          const sight = kit.info.inSight(o, e, t);
          const known = sight !== false || !!kit.info.knows(o, e, t);
          if (known) {
            close(e);
            continue;
          }
          const r = runs.get(e);
          if (!r) runs.set(e, { t0: t, t1: t, n: 1, turned: 0, last: yaw });
          else {
            let dy2 = (yaw - r.last) % 360;
            if (dy2 > 180) dy2 -= 360;
            if (dy2 < -180) dy2 += 360;
            r.turned += Math.abs(dy2);
            r.last = yaw;
            r.t1 = t;
            r.n++;
          }
        }
      }
      for (const e of [...runs.keys()]) close(e);
    }
    return out;
  },
};

export const WT_SIGNALS: SignalModule[] = [pen, reach, shell, reload, traverse, lead, leadAir, leadNaval, turret];

/** For the tests and the tool: the lives of a player (re-exported). */
export { livesOf };
