/**
 * Where something went off in a recording, how far it reached (`effectDevices.ts`), how it flew there and who was
 * caught in it: what the replay's effect rings are drawn from (`render/abilityFx.ts`, `ui/replay/EffectOverlay.tsx`).
 *
 * Read from the rows that say so: bursts and impacts, the grenades of a round-based shooter by their own events, a
 * ship's smoke puffs, what aircraft dropped, and weapons that are tracks of their own (their last row). Those of one
 * device, one thrower and one place at one moment are one zone with their number (a burst of pepperballs, a salvo); a
 * device that goes off again and again (a nine-bang) is one zone with a pulse each time.
 *
 * Who was caught is what the recording says of them, never who merely stood inside: a hit naming the device, or a row
 * saying they were blinded, stunned or gassed within its reach in that moment.
 */

import { matchIds } from '../match/together';
import { rowsOf } from '../state/lineage';
import type { Dataset } from '../state/types';
import { catalogInstalls } from '../figures/unitcatalog';
import { dropsOf } from './drops';
import { asKind, DOES, effectDevice, GROUP_OF, kindOfName, saidRadius, type Does, type EffectDevice } from './effectDevices';
import { GAME_IDS } from './gameIds';
import { ANY_MATCH, matchIdsOf } from './matchRows';
import { weaponOfMarker } from './ocapNearMiss';
import { cell, rowReader } from './packed';
import { nextRoundAt } from './rounds';
import { sliced, type SliceJob } from './slices';
import { gameUnitsPerMetreOf, unitsPerMetreOf, wargamingGameOf } from './worldUnits';

export interface Pulse {
  t: number;
  x: number;
  y: number;
  z: number;
}

export interface Caught {
  person: number;
  t: number;
  does: Does[];
}

export interface Zone {
  /** When it first went off and when its picture is over. */
  t: number;
  until: number;
  /** When what it left is gone; the last pulse's time for one that is over at once. */
  ends: number;
  row: number;
  /** Who threw or fired it; -1: the recording does not say. */
  person: number;
  match: number;
  device: EffectDevice;
  /** World units; 0: not known. */
  radius: number;
  inner: number;
  /** How many of them it stands for. */
  count: number;
  /** Each time it went off, the first included; where it is now is the last one gone by. */
  pulses: Pulse[];
  /** Its way there, `[t, x, y, z]` a point; null: not recorded. */
  path: Float64Array | null;
  caught: Caught[];
}

export interface Zones {
  list: Zone[];
  /** The longest one is on show, and the longest flight before one, seconds: how far a search goes back and ahead. */
  longest: number;
  ahead: number;
}

/** What is over at once is shown this long, and whom it caught. */
export const SHOWN_S = 2;
/** Rows that say something went off, whatever the game. */
const BURST = /^(impacts?|explosions?|exploded?|detonat(ion|e|ed)|flak|effect_start)$/i;
/** A round-based shooter's grenades, by an event each; and where one of them ends. */
const THROWN = /^(he|smoke|molotov|incendiary|flash)$/i;
const ENDS = /^(smokegrenade_expired|inferno_expire|smoke_expired|fire_expired)$/i;
const FLIGHT = /^(flight|grenade)$/i;
const MARKER_GONE = /^marker gone/i;
/** What a row says happened to its own unit. */
const STRUCK: readonly [RegExp, Does | null][] = [
  [/^(flashed|blinded)$/i, 'blind'],
  [/^(stunned|stun|dazed|concussed)$/i, 'stun'],
  [/^(gassed|peppered|pepper_?sprayed)$/i, 'gas'],
  [/^(burned|burning)$/i, 'burn'],
  [/^(hurt|hit|player_hurt)$/i, 'damage'],
  [/^(death|killed)$/i, 'kill'],
];
/** Those of one device and thrower this near in time and place are one zone (metres; or half its radius). */
const SAME_S = 1;
const SAME_M = 1.5;
/** A row about somebody is its zone's this long after it, and a guess about reach goes no further than this. */
const LATE_S = 0.6;
/** A unit a missile hit counts as killed by it this long after. */
const DIES_S = 3;
const UNKNOWN_M = 15;
/** Nobody throws or shoots a grenade faster, metres a second; its rows are never further apart, seconds; a flight is no longer. */
const FASTEST = 120;
const GAP_S = 1.5;
const FLIGHT_S = 20;
/** So long, seconds, one known place may be joined to the end by a straight line. */
const STRAIGHT_S = 0.3;
/** Points a drawn way keeps at most. */
const PATH_POINTS = 32;
const STEP_ROWS = 1 << 15;
/** What only says which gun fired, no name of what went off. */
const A_GUN = /^(main|secondary|aa|heavy|light)?[_ ]?(guns?|battery|aircraft|artillery)$/i;

const text = (d: Dataset, re: RegExp) => {
  const a = d.attrs.find((c) => c.kind === 'category' && c.categories && re.test(c.name.trim()));
  return a ? (r: number) => (a.categories![cell(a, r)] ?? '').trim() : null;
};
const number = (d: Dataset, re: RegExp) => {
  const a = d.attrs.find((c) => c.kind !== 'category' && re.test(c.name.trim()));
  return a ? (r: number) => cell(a, r) : null;
};

/** Units a metre of the game's own lengths: a ship's are the figures'. */
export function effectUnits(d: Dataset): number {
  return wargamingGameOf(d) === 'wows' ? unitsPerMetreOf(d) : gameUnitsPerMetreOf(d);
}

const gameOf = (d: Dataset): string => {
  const g = (d.axes?.game ?? '').toLowerCase();
  return GAME_IDS[g] ?? g;
};

/** Per match shown (and per set of catalogues), the zones: only the last asked for is kept. */
const keys = new WeakMap<object, { scope: number; installs: number; key: object }>();
const cache = new WeakMap<object, Zones>();
const jobs = new WeakMap<object, SliceJob<Zones>>();

/** The zones of the match `scope` (-1: all) in time order, once worked out; null meanwhile. */
export function effectZonesSoon(d: Dataset, scope: number): Zones | null {
  const of = rowsOf(d);
  let k = keys.get(of);
  if (!k || k.scope !== scope || k.installs !== catalogInstalls()) keys.set(of, (k = { scope, installs: catalogInstalls(), key: {} }));
  return sliced(cache, jobs, k.key, () => effectZonesSteps(d, scope)) ?? null;
}

/** What is worked out already, no work done (for the panels, which ask while they draw). */
export function effectZonesKnown(d: Dataset): Zones | null {
  const k = keys.get(rowsOf(d));
  return (k && cache.get(k.key)) ?? null;
}

/** `effectZonesSoon` worked out at once (tests, tools). */
export function effectZones(d: Dataset, scope = -1): Zones {
  const g = effectZonesSteps(d, scope);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Whether the data has any row that could be one: what the switch asks before the zones are worked out. */
export function hasEffectZones(d: Dataset): boolean {
  let hit = held.get(d);
  if (hit === undefined) held.set(d, (hit = holds(d)));
  return hit;
}
const held = new WeakMap<Dataset, boolean>();

function holds(d: Dataset): boolean {
  const ev = d.attrs.find((a) => a.kind === 'category' && /^events?$/i.test(a.name.trim()))?.categories;
  if (!d.time) return false;
  // Impacts alone are bullets, unless the rows say of what calibre, or name something that goes off (Squad's rockets).
  const shells = d.attrs.some((a) => /^calib(re|er)$/i.test(a.name.trim()) || (/^weapon$/i.test(a.name.trim()) && !!a.categories?.some((c) => kindOfName(c))));
  return !!ev?.some((c) => (BURST.test(c.trim()) && (shells || !/^impacts?$/i.test(c.trim()))) || THROWN.test(c.trim()) || MARKER_GONE.test(c.trim())) || weaponTypes(d) !== null || !!dropsOf(d);
}

const enum Flies { no, ground, guided }
/**
 * Which values of the column `Type` are weapons of their own (Tacview's "Weapon+Bomb"). A bomb or a rocket bursts where
 * its track ends; a missile only where its row says it hit: one that missed ends its track anywhere.
 */
function weaponTypes(d: Dataset): { at: (r: number) => number; is: Flies[] } | null {
  const a = d.attrs.find((c) => c.kind === 'category' && /^type$/i.test(c.name.trim()));
  const is = a?.categories?.map((c) => (!/weapon/i.test(c) ? Flies.no : /bomb|rocket/i.test(c) ? Flies.ground : /missile/i.test(c) ? Flies.guided : Flies.no));
  return a && is?.some(Boolean) ? { at: rowReader(a), is } : null;
}

export function* effectZonesSteps(d: Dataset, scope: number): SliceJob<Zones> {
  const out: Zones = { list: [], longest: SHOWN_S, ahead: 0 };
  const time = d.time;
  if (!time) return out;
  const game = gameOf(d);
  const units = effectUnits(d);
  const event = d.attrs.find((a) => a.kind === 'category' && a.categories && /^events?$/i.test(a.name.trim()));
  const labels = (event?.categories ?? []).map((c) => c.trim());
  const ev = event ? rowReader(event) : () => -1;
  const has = (re: RegExp) => labels.some((l) => re.test(l));
  const thrown = has(/^molotov$|^flash$|^he$/i);
  const flown = has(/^flight$/i);
  // A shooter's grenade rows by the grenade's own number; else by who threw it.
  const byEntity = thrown ? number(d, /^entity$/i) : null;
  const detail = text(d, /^detail$/i);
  const names = [/^weapon(name)?$/i, /^gadget$/i, /^object$/i, /^source$/i, /^(prefab|pr)$/i, /^ammo.?name$/i, /^item$/i].map((re) => text(d, re)).filter((f) => f !== null);
  const weapon = names.length ? text(d, /^weapon$/i) : null;
  const item = text(d, /^item$/i);
  const ammoType = text(d, /^ammo.?type$/i);
  const ammoGame = text(d, /^ammo.?game$/i);
  const effect = text(d, /^effect$/i);
  const markerText = text(d, /^text$/i);
  const markerShape = has(MARKER_GONE);
  const calibre = number(d, /^calib(re|er)$/i);
  const said = number(d, /^(blast|explosion|burst).?radius$/i);
  const puffs = number(d, /^smoke.?id$/i) || wargamingGameOf(d) === 'wows' ? { r: number(d, /^value$/i), s: number(d, /^seconds$/i) } : null;
  const blindness = thrown ? number(d, /^flash$/i) : null;
  const matchAt = matchIdsOf(d).at;
  // `scope` is the replay's own number of a match (`match/together.ts`): where rounds are sessions, a round's.
  const scopeAt = scope >= 0 ? matchIds(d)?.ids : undefined;
  const person = (r: number) => (d.personId && d.personLabels[d.personId[r]]?.trim() ? d.personId[r] : -1);

  const enum Is { nothing, burst, thrown, flight, ends, struck, marker }
  const does: (Does | null)[] = labels.map(() => null);
  const is = labels.map((l, i): Is => {
    if (BURST.test(l)) return Is.burst;
    if (THROWN.test(l) && (thrown || puffs)) return Is.thrown;
    if (FLIGHT.test(l)) return Is.flight;
    if (ENDS.test(l)) return Is.ends;
    if (MARKER_GONE.test(l)) return Is.marker;
    const s = STRUCK.find(([re]) => re.test(l));
    if (s) does[i] = s[1];
    return s ? Is.struck : Is.nothing;
  });
  const weapons = weaponTypes(d);
  if (!is.some((k) => k === Is.burst || k === Is.thrown || k === Is.marker) && !weapons) return out;

  const memo = new Map<string, EffectDevice | null>();
  const deviceOf = (words: string[], ammo: string, mm: number, label: string): EffectDevice | null => {
    const key = `${words.join('|')}|${ammo}|${mm}|${label}`;
    let e = memo.get(key);
    if (e === undefined) memo.set(key, (e = effectDevice(game, words, ammo, mm, label)));
    return e;
  };
  const deviceAt = (r: number, label: string): EffectDevice | null => {
    const mm = calibre ? calibre(r) : NaN;
    const words = names.map((f) => f(r)).filter((w) => w && !A_GUN.test(w));
    const j = detail?.(r) ?? '';
    if (/^effect_start$/i.test(label)) {
      // Rainbow Six: the thing itself (`gadget` is what its player brought along) and what it did, in the recording's own
      // word. The radius there is the hole it tears in the level, not how far it reaches.
      const kind = /"effect"\s*:\s*"([^"]+)"/.exec(j)?.[1] ?? '';
      const e = deviceOf([item?.(r) ?? '', kind].filter(Boolean), '', 0, '');
      return e && kind ? asKind(e, kind) : e;
    }
    const word = effect?.(r) ?? '';
    // War Thunder: of a gun's shell that burst it does not say whether it was filled to the brim or a solid one with a pinch.
    if (/^(shell|autocannon|artillery_ranging)$/.test(word)) return null;
    const ammo = [/^(heat|artillery)$/.test(word) ? word : '', ammoGame?.(r) ?? '', ammoType?.(r) ?? ''].find((w) => w && !/^(shell|bomb|rocket)$/i.test(w)) ?? '';
    const kind = [word, ammoType?.(r) ?? ''].find((w) => /^(shell|artillery|bomb|rocket|depth_charge)$/i.test(w)) ?? '';
    const e = deviceOf([...words, kind.replace('_', ' ')].filter(Boolean), ammo, mm > 0 ? mm : /^flak$/i.test(label) ? 88 : word === 'artillery' ? 122 : 0, /^(flak|he|smoke|molotov|incendiary|flash)$/i.test(label) ? label : '');
    return e && said ? saidRadius(e, said(r)) : e;
  };

  // ---- What the rows say -------------------------------------------------------------------------------------------
  interface Raw extends Pulse { row: number; person: number; match: number; device: EffectDevice; entity: number; until?: number; struck?: number }
  const raws: Raw[] = [];
  const flights = new Map<string, number[]>();
  const over: number[] = [];
  const struck: { t: number; row: number; person: number; does: Does | null; weapon: string }[] = [];
  // Whom a row names: the unit a shell hit (War Thunder; `targetHow` says where that is only the nearest one), a missile's.
  const other = has(/^impacts?$/i) ? text(d, /^other$/i) : null;
  const how = other && text(d, /^target.?how$/i);
  let unitIds: Map<string, number> | null = null;
  const unitOf = (r: number, by: ((r: number) => string) | null): number => {
    const label = by?.(r);
    if (!label) return -1;
    unitIds ??= new Map(d.personLabels.map((l, i) => [l.trim(), i]));
    return unitIds.get(label) ?? -1;
  };
  const wasBlind = blindness ? new Float32Array(d.personLabels.length) : null;
  const tracks = new Map<number, { first: number; last: number; guided: boolean; hit: number }>();
  const add = (r: number, device: EffectDevice | null, more?: Partial<Raw>) => {
    if (device) raws.push({ t: time[r], x: d.px[r], y: d.py[r], z: d.pz[r], row: r, person: person(r), match: matchAt(r), device, entity: byEntity?.(r) ?? NaN, ...more });
  };
  const push = (m: Map<string, number[]>, key: string, r: number) => {
    const l = m.get(key);
    if (l) l.push(r);
    else m.set(key, [r]);
  };
  for (let r = 0; r < d.count; r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    const id = ev(r);
    const what = is[id] ?? Is.nothing;
    if (what === Is.nothing && !wasBlind && !weapons && !markerShape) continue;
    if (scopeAt && scopeAt(r) !== scope) continue;
    if (weapons && d.personId && weapons.is[weapons.at(r)]) {
      const k = tracks.get(d.personId[r]);
      const hit = /^hit$/i.test(labels[id] ?? '') ? r : -1;
      if (k) {
        k.last = r;
        if (k.hit < 0) k.hit = hit;
      } else tracks.set(d.personId[r], { first: r, last: r, guided: weapons.is[weapons.at(r)] === Flies.guided, hit });
      continue;
    }
    if (wasBlind && d.personId) {
      // Whom a flash blinded: its own rows name the thrower only, a player's say how long they are blind for.
      const p = d.personId[r];
      const now = blindness!(r);
      if (Number.isFinite(now)) {
        if (now > wasBlind[p] + 0.01) struck.push({ t: time[r], row: r, person: p, does: 'blind', weapon: '' });
        wasBlind[p] = now;
      }
    }
    if (what === Is.nothing) continue;
    const label = labels[id];
    if (what === Is.burst) add(r, deviceAt(r, label), other && /^impacts?$/i.test(label) && /^(hit)?$/i.test(how?.(r) ?? '') ? { struck: unitOf(r, other) } : undefined);
    else if (what === Is.thrown) {
      if (puffs) {
        const radius = puffs.r?.(r) ?? 0;
        if (radius > 0) add(r, saidRadius(effectDevice(game, ['Smoke'], '', 0, 'smoke')!, radius / units, puffs.s?.(r) ?? 0));
      } else add(r, deviceAt(r, label));
    } else if (what === Is.flight) {
      push(flights, `${matchAt(r)}|${person(r)}`, r);
      if (byEntity) push(flights, `${matchAt(r)}|#${byEntity(r)}`, r);
    }
    else if (what === Is.ends) over.push(r);
    else if (what === Is.struck) struck.push({ t: time[r], row: r, person: person(r), does: does[id], weapon: weapon?.(r) ?? '' });
    else if (what === Is.marker) {
      const device = deviceOf([weaponOfMarker(markerText?.(r) ?? '')], '', 0, '');
      // A mark somebody put on the map is no grenade: only what the game's files list.
      if (device?.source === 'game') add(r, device, { person: -1 });
    }
  }
  const shooter = tracks.size ? text(d, /^(shooter|launcher)$/i) : null;
  const target = tracks.size ? text(d, /^target$/i) : null;
  for (const [p, k] of tracks) {
    const name = [d.personLabels[p] ?? '', ...['name', 'pilot'].map((n) => text(d, new RegExp(`^${n}$`, 'i'))?.(k.first) ?? '')].filter(Boolean).reverse();
    if (k.guided && k.hit < 0) continue;
    const device = deviceOf(k.guided ? [...name, 'missile'] : name, '', 0, '');
    if (device) add(k.guided ? k.hit : k.last, device, { person: unitOf(k.hit < 0 ? k.first : k.hit, shooter), struck: k.hit < 0 ? -1 : unitOf(k.hit, target) });
  }
  for (const k of dropsOf(d) ?? []) {
    if (scopeAt && scopeAt(k.row) !== scope) continue;
    const kind = k.group === 'depth_charge' ? 'depth charge' : k.group;
    if (kind !== 'torpedo') add(k.row, deviceOf([kind], ammoGame?.(k.row) ?? '', k.calibre > 0 ? k.calibre : 0, ''), { t: k.t + k.fall });
  }
  if (!raws.length) return out;
  yield;
  raws.sort((a, b) => a.t - b.t);

  // ---- One zone for those that are one ------------------------------------------------------------------------------
  const open = new Map<string, Zone[]>();
  let step = 0;
  for (const q of raws) {
    if (++step % 512 === 0) yield;
    const e = q.device;
    const radius = e.radius * units;
    const near = Math.max(SAME_M * units, radius / 2);
    const key = `${q.match}|${q.person}|${e.kind}|${e.name}|${e.mm}|${e.radius}`;
    let mine = open.get(key);
    if (!mine) open.set(key, (mine = []));
    const again = e.times > 1;
    const lasts = Math.max(SAME_S, again ? 3 : 0);
    mine = mine.filter((z) => q.t - z.ends <= lasts || q.t - z.pulses[z.pulses.length - 1].t <= lasts);
    open.set(key, mine);
    const z = mine.find((o) => {
      const p = o.pulses[o.pulses.length - 1];
      return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= (again ? Math.max(near, radius, 4 * units) : near) && (again || q.t - p.t <= SAME_S);
    });
    if (z) {
      z.pulses.push({ t: q.t, x: q.x, y: q.y, z: q.z });
      z.count = again ? Math.ceil(z.pulses.length / e.times) : z.pulses.length;
      if (e.seconds) z.ends = Math.max(z.ends, q.t + e.seconds);
      else z.ends = q.t;
      nameStruck(z, q);
    } else {
      const gone = e.seconds > 0 ? endOf(q) : undefined;
      const round = d.sessionId && thrown ? nextRoundAt(d, d.sessionId[q.row], q.t) : Infinity;
      const made: Zone = {
        t: q.t, until: 0, ends: Math.min(gone !== undefined ? time[gone] : q.t + e.seconds, round), row: q.row, person: q.person, match: q.match, device: e, radius, inner: e.inner * units, count: 1,
        pulses: [{ t: q.t, x: q.x, y: q.y, z: q.z }], path: pathTo(q, flights, tracks), caught: [],
      };
      nameStruck(made, q);
      mine.push(made);
      out.list.push(made);
    }
  }

  // ---- Whom it caught -----------------------------------------------------------------------------------------------
  yield;
  struck.sort((a, b) => a.t - b.t);
  for (const z of out.list) {
    if (++step % 256 === 0) yield;
    const group = GROUP_OF[z.device.kind];
    const reach = z.radius > 0 ? z.radius : UNKNOWN_M * units;
    const last = Math.max(z.ends, z.pulses[z.pulses.length - 1].t) + LATE_S;
    let lo = 0;
    for (let hi = struck.length; lo < hi; ) {
      const mid = (lo + hi) >> 1;
      if (struck[mid].t < z.t - 0.05) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < struck.length && struck[i].t <= last; i++) {
      const s = struck[i];
      if (s.person < 0 || (z.match !== ANY_MATCH && matchAt(s.row) !== z.match)) continue;
      const named = s.weapon ? deviceOf([s.weapon], '', 0, '') : null;
      const self = !!named && !!named.name && named.name === z.device.name && named.kind === z.device.kind;
      // A weapon that is something else entirely; and a wound nobody says the cause of is not this one's.
      if (s.weapon ? !self && GROUP_OF[named?.kind ?? kindOfName(s.weapon) ?? 'he'] !== group : s.does === 'damage' || s.does === 'kill') continue;
      if (s.weapon && !self && !named && !kindOfName(s.weapon)) continue;
      if (!s.weapon && !z.device.does.includes(s.does!)) continue;
      const gap = Math.min(...z.pulses.map((p) => Math.hypot(p.x - d.px[s.row], p.y - d.py[s.row], p.z - d.pz[s.row])));
      // Somebody's place is their feet's, a little further than the blast's edge on them.
      if (gap > reach + (self ? 3 : 1) * units) continue;
      // Flash and gas "hits" carry next to no damage: what they do is what the device does.
      const word = s.does === 'damage' && !z.device.does.includes('damage') ? z.device.does[0] : s.does!;
      if (word === 'hide') continue;
      const c = z.caught.find((k) => k.person === s.person);
      if (!c) z.caught.push({ person: s.person, t: s.t, does: [word] });
      else if (!c.does.includes(word)) c.does.push(word);
    }
    for (const c of z.caught) c.does.sort((a, b) => DOES.indexOf(a) - DOES.indexOf(b));
    z.until = Math.max(z.ends, z.pulses[z.pulses.length - 1].t + SHOWN_S);
    out.longest = Math.max(out.longest, z.until - z.t);
    if (z.path) out.ahead = Math.max(out.ahead, z.t - z.path[0]);
  }
  return out;

  /** Whom the row itself names as hit; dead of it when they died right after. */
  function nameStruck(z: Zone, q: Raw): void {
    const who = q.struck ?? -1;
    if (who < 0 || who === z.person || z.caught.some((c) => c.person === who)) return;
    const dead = struck.some((s) => s.person === who && s.does === 'kill' && s.t >= q.t - 0.5 && s.t <= q.t + DIES_S);
    z.caught.push({ person: who, t: q.t, does: dead ? ['damage', 'kill'] : ['damage'] });
  }

  /** The row that says what `q` left is gone: at its own place, within twice its usual time. */
  function endOf(q: Raw): number | undefined {
    let lo = 0;
    for (let hi = over.length; lo < hi; ) {
      const mid = (lo + hi) >> 1;
      if (time![over[mid]] <= q.t) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < over.length && time![over[lo]] <= q.t + 2 * q.device.seconds; lo++) {
      const r = over[lo];
      if (matchAt(r) === q.match && Math.hypot(d.px[r] - q.x, d.py[r] - q.y, d.pz[r] - q.z) < 0.5 * units) return r;
    }
    return undefined;
  }

  /** The way what went off at `q` came, back from there: the rows of its flight that one moving thing can have made. */
  function pathTo(q: Raw, all: Map<string, number[]>, own: Map<number, { first: number; last: number }>): Float64Array | null {
    let rows: number[] = [];
    const track = d.personId ? own.get(d.personId[q.row]) : undefined;
    if (track || (markerShape && d.personId && MARKER_GONE.test(labels[ev(q.row)] ?? ''))) {
      const p = d.personId![q.row];
      for (let r = q.row - 1; r >= (track?.first ?? 0) && time![r] >= q.t - FLIGHT_S; r--) if (d.personId![r] === p) rows.push(r);
      rows.reverse();
    } else {
      // By the grenade's own number; a fire's is not its bottle's (Counter-Strike), so by who threw one of its kind.
      if (byEntity) rows = back(q, all.get(`${q.match}|#${q.entity}`), true);
      if (!rows.length) rows = back(q, all.get(`${q.match}|${q.person}`), false);
    }
    rows = rows.filter((r, i) => i === 0 || time![r] > time![rows[i - 1]]);
    // Only where it left the hand is known (Ready or Not's thrown flashbang): a straight line to the bang would be made up.
    if (!track && rows.length === 1 && q.t - time![rows[0]] > STRAIGHT_S) return null;
    if (!rows.length || Math.hypot(d.px[rows[0]] - q.x, d.py[rows[0]] - q.y, d.pz[rows[0]] - q.z) < 0.5 * units) return null;
    const every = Math.max(1, Math.ceil(rows.length / (PATH_POINTS - 1)));
    const kept = rows.filter((_, i) => i % every === 0);
    return Float64Array.from([...kept.flatMap((r) => [time![r], d.px[r], d.py[r], d.pz[r]]), q.t, q.x, q.y, q.z]);
  }
  /** Of the rows of `list` before `q`, in time order: those one thing that ended there can have made. `sure`: they are its own. */
  function back(q: Raw, list: number[] | undefined, sure: boolean): number[] {
    if (!list) return [];
    const rows: number[] = [];
    let hi = list.length;
    for (let lo = 0; lo < hi; ) {
      const mid = (lo + hi) >> 1;
      if (time![list[mid]] <= q.t) lo = mid + 1;
      else hi = mid;
    }
    let [t, x, y, z] = [q.t, q.x, q.y, q.z];
    const word = objectName(q.row);
    for (let i = hi - 1; i >= 0; i--) {
      const r = list[i];
      const dt = t - time![r];
      if (dt > GAP_S || q.t - time![r] > FLIGHT_S) break;
      if (!sure) {
        const w = objectName(r);
        if (w !== word && kindOfName(w) !== q.device.kind) continue;
      }
      if (Math.hypot(d.px[r] - x, d.py[r] - y, d.pz[r] - z) > (FASTEST * dt + 1) * units) continue;
      rows.push(r);
      [t, x, y, z] = [time![r], d.px[r], d.py[r], d.pz[r]];
      // It left the hand here.
      if (flown && /^grenade$/i.test(labels[ev(r)])) break;
    }
    return rows.reverse();
  }

  function objectName(r: number): string {
    for (const f of names) {
      const w = f(r);
      if (w) return w;
    }
    return '';
  }
}

/** Where a zone is at `t`: at the last time it went off. */
export function pulseAt(z: Zone, t: number): Pulse {
  let p = z.pulses[0];
  for (const q of z.pulses) if (q.t <= t) p = q;
  return p;
}

/** The first zone that may be on show at `t` or on its way there. */
export function firstZone(z: Zones, t: number): number {
  let lo = 0;
  for (let hi = z.list.length; lo < hi; ) {
    const mid = (lo + hi) >> 1;
    if (z.list[mid].t < t - z.longest) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
