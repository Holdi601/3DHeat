/**
 * Made-up matches with effects planted in them, or none: what "Find what
 * stands out" must find, and what it must keep quiet about. Two sides of
 * eight, duels all over a 1,000 x 1,000 ground with a dozen busy places. The
 * chance in it is the hard kind: a player keeps to one or two spots for a
 * match and to a favourite weapon for all of them, so events come in bunches.
 *
 * For the tests and `tools/probe-standout.mjs`; never loaded by the viewer.
 */

import { CANON } from '../data/canonical';
import type { Dataset } from '../state/types';
import { rng } from './cqb/model';

export interface Plant {
  /** The bow makes most kills from here, few elsewhere. */
  weaponPlace?: boolean;
  /** Red wins its duels from here. */
  sidePlace?: boolean;
  /** The falcon wins its duels. */
  vehicle?: boolean;
  /** Blue makes most kills from 8 to 10 minutes. */
  sideTime?: boolean;
  /** Fought over in the first two minutes only. */
  placeTime?: boolean;
  /** One player's evening at one window: no finding about the place. */
  camper?: boolean;
}

export const ALL_PLANTS: Plant = { weaponPlace: true, sidePlace: true, vehicle: true, sideTime: true, placeTime: true, camper: true };

/** Where the planted effects sit. */
export const AT = { weapon: [144, 816] as const, side: [816, 144] as const, early: [816, 816] as const, camp: [144, 144] as const };
export const WEAPONS = ['axe', 'bow', 'crossbow', 'dagger', 'sling'];
export const VEHICLES = ['badger', 'falcon', 'heron', 'otter', 'lynx'];
const P = 16;
const LENGTH = 1200;

export interface SynthOptions {
  matches: number;
  seed: number;
  plant?: Plant;
  duels?: number;
  /** Position samples a player a match. */
  samples?: number;
  /** No place is busier than another over the matches: every match has its own. */
  flat?: boolean;
}

export function synthMatches({ matches, seed, plant = {}, duels = 60, samples = 120, flat = false }: SynthOptions): Dataset {
  const r = rng(seed);
  const n = matches * (P * samples + duels * 2);
  const px = new Float32Array(n);
  const pz = new Float32Array(n);
  const time = new Float32Array(n);
  const life = new Float32Array(n);
  const person = new Uint32Array(n);
  const team = new Uint16Array(n);
  const session = new Uint32Array(n);
  const event = new Uint32Array(n);
  const weapon = new Uint32Array(n);
  const vehicle = new Uint32Array(n);
  const favourite = Array.from({ length: P }, () => Math.floor(r() * WEAPONS.length));
  const busy = Array.from({ length: 12 }, () => [60 + r() * 880, 60 + r() * 880]);
  let i = 0;
  for (let m = 0; m < matches; m++) {
    const t0 = m * 2000;
    const rows: { t: number; x: number; z: number; p: number; e: number; w: number; v: number }[] = [];
    // Each player's two spots of this match, near busy places, and their vehicle.
    const spots = Array.from({ length: P }, () => [0, 1].map(() => {
      const b = flat ? [r() * 1000, r() * 1000] : busy[Math.floor(r() * busy.length)];
      return [b[0] + (r() - 0.5) * 90, b[1] + (r() - 0.5) * 90];
    }));
    const ride = Array.from({ length: P }, () => Math.floor(r() * VEHICLES.length));
    const where = (p: number): [number, number] => {
      const s = r() < 0.7 ? spots[p][r() < 0.5 ? 0 : 1] : [r() * 1000, r() * 1000];
      return [s[0] + (r() - 0.5) * 12, s[1] + (r() - 0.5) * 12];
    };
    for (let p = 0; p < P; p++)
      for (let k = 0; k < samples; k++) {
        const [x, z] = where(p);
        rows.push({ t: ((k + r() * 0.5) / samples) * LENGTH, x, z, p, e: 0, w: 0, v: ride[p] });
      }
    for (let d = 0; d < duels; d++) {
      let t = r() * LENGTH;
      const a = Math.floor(r() * 8);
      const b = 8 + Math.floor(r() * 8);
      let redWins = 0.5;
      const at: Record<number, [number, number]> = { [a]: where(a), [b]: where(b) };
      if (plant.vehicle) redWins += ((ride[a] === 1 ? 1 : 0) - (ride[b] === 1 ? 1 : 0)) * 0.25;
      if (plant.sideTime && t >= 480 && t < 600) redWins = 0.2;
      const near = ([x, z]: readonly [number, number]): [number, number] => [x + (r() - 0.5) * 24, z + (r() - 0.5) * 24];
      const u = r();
      if (plant.sidePlace && u < 0.08) {
        at[a] = near(AT.side);
        redWins = 0.85;
      }
      let early = false;
      if (plant.placeTime && u >= 0.08 && u < 0.16) {
        early = true;
        t = r() < 0.75 ? r() * 120 : r() * LENGTH;
      }
      const red = r() < redWins;
      const killer = red ? a : b;
      const victim = red ? b : a;
      if (early) at[victim] = near(AT.early);
      let w = r() < 0.6 ? favourite[killer] : Math.floor(r() * WEAPONS.length);
      if (plant.weaponPlace && u >= 0.16 && u < 0.26) {
        at[killer] = near(AT.weapon);
        if (r() < 0.7) w = 1;
      }
      let k = killer;
      if (plant.camper && m === 0 && d < 40) {
        k = 3;
        at[k] = near(AT.camp);
        w = 4;
      }
      rows.push({ t, x: at[k][0], z: at[k][1], p: k, e: 1, w, v: ride[k] });
      const dead = k < 8 === victim < 8 ? b : victim;
      rows.push({ t, x: at[dead][0], z: at[dead][1], p: dead, e: 2, w, v: ride[dead] });
    }
    rows.sort((x, y) => x.t - y.t);
    for (const q of rows) {
      px[i] = q.x;
      pz[i] = q.z;
      time[i] = t0 + q.t;
      life[i] = q.e ? 0 : LENGTH / samples;
      person[i] = q.p;
      team[i] = q.p < 8 ? 0 : 1;
      session[i] = m;
      event[i] = q.e;
      weapon[i] = q.e ? q.w + 1 : 0;
      vehicle[i] = q.v;
      i++;
    }
  }
  const cat = (name: string, data: Uint32Array, categories: string[]) => ({ name, kind: 'category', data, min: 0, max: categories.length - 1, categories });
  return {
    id: `synth-${matches}-${seed}`,
    name: 'made-up matches',
    count: n,
    px,
    py: new Float32Array(n),
    pz,
    time,
    epochMs: null,
    lifetime: life,
    maxLifetimeGap: LENGTH / samples,
    personShared: null,
    yaw: null,
    pitch: null,
    personId: person,
    teamId: team,
    personLabels: Array.from({ length: P }, (_, p) => `p${p}`),
    teamLabels: ['red', 'blue'],
    sessionId: session,
    sessionLabels: Array.from({ length: matches }, (_, m) => `m${m}`),
    sessionRows: null,
    sessionStart: Float32Array.from({ length: matches }, (_, m) => m * 2000),
    sessionEnd: Float32Array.from({ length: matches }, (_, m) => m * 2000 + LENGTH),
    personTeam: Uint16Array.from({ length: P }, (_, p) => (p < 8 ? 0 : 1)),
    personSlot: null,
    teamSizes: null,
    attrs: [
      cat(CANON.event, event, ['position', 'kill', 'death']),
      cat('weapon', weapon, ['', ...WEAPONS]),
      cat('vehicle', vehicle, VEHICLES),
    ],
    warnings: [],
    bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1000, maxY: 0, maxZ: 1000 },
    timeRange: [0, (matches - 1) * 2000 + LENGTH],
    timeSorted: true,
  } as unknown as Dataset;
}
