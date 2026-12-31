/**
 * The units of a replay as people name them: one entry per player or AI
 * unit, however many tracks (lives, respawns) it has, its vehicle by its
 * display name, and whether it is a player, an AI or a weapon in flight.
 *
 * Read from the columns where the data has them, else guessed from what it
 * does have:
 *
 *   player       `player` / `Pilot` / `playerName`: the unit's tracks are joined under it
 *   vehicle      `VehicleName` (a display name) before `Vehicle` / `vehicle` / `Name` (ACMI's type) / `type`
 *   AI           `ai` / `isAI` / `bot` / `isBot` (1, true, yes), `isPlayer` (inverse); else an empty `userId`
 *                or `steamid` where the column is there; else, in a Tacview recording, an object without a pilot
 *   weapon       a War Thunder weapon flight (life `w...`), or a Tacview type naming a weapon
 *
 * Worked out once per dataset.
 */

import { classOfType, isEffectDomain } from '../../figures/symbolClass';
import { OBJECT_PAWN } from '../../figures/tactical';
import { CANON } from '../../data/canonical';
import { MANY_SESSIONS, type AttributeColumn, type Dataset } from '../../state/types';
import { personRows, personRowsSteps } from '../../data/flight';
import { trackName } from './trackName';
import { isOverlay } from '../../match/overlay';
import { cameraTracks } from '../../render/lookAids';
import { catalogItem } from '../../figures/unitcatalog';
import { rowsOf } from '../../state/lineage';
import { onTeamsShown, personsHere, sessionShown } from '../../data/sessionTeams';
import { matchIdsOf } from '../../data/matchRows';
import { sessionRowsNow } from '../../data/sessionIndex';
import { soon } from '../../data/slices';
import { cell, rowReader } from '../../data/packed';
import { rideAt, ridersSoon } from '../../data/riders';

export type UnitKind = 'player' | 'ai' | 'weapon';

export interface Unit {
  /** Stable within the dataset: the player column's value, or `#<person>`. */
  key: string;
  /** As the unit list and the labels say it: the player, or an AI unit by its vehicle. */
  name: string;
  /** The vehicle's display name ('' when the data has none): its first life's. */
  vehicle: string;
  /** Each life's vehicle, beside `persons`: a player who changes vehicle is named by the one they are in (`vehicleOf`). */
  vehicles: string[];
  kind: UnitKind;
  /** A decoy, a shell or debris (`figures/symbolClass.ts`): no label, and out of the lists unless asked for. */
  decoy?: boolean;
  /** Team index into `teamLabels` in the session shown, -1 for none. */
  team: number;
  /** Its tracks (person ids), in the order they first appear. */
  persons: number[];
  /** When each of `persons` starts and ends, seconds. */
  spans: [number, number][];
  /** Of several matches loaded together, its tracks in the one shown and when each starts and ends in it (`tracksShown`). */
  shown?: Pick<Unit, 'persons' | 'spans'>;
  /** Its place in its index's name order (`sortUnits`), where `unitsOf` made it. */
  rank?: number;
  /** The vehicle's class and side as the game's own catalogue lists them (`figures/unitcatalog.ts`), when one does. */
  vehicleClass?: string;
  nation?: string;
}

export interface UnitIndex {
  units: Unit[];
  byKey: Map<string, Unit>;
  /** person -> index into `units`. */
  personUnit: Int32Array;
  /** How AI was told from players: a column of the data, a guess from another, or not at all. */
  aiFrom: 'column' | 'userId' | 'pilot' | 'none';
}

const cache = new WeakMap<Dataset, UnitIndex>();

/** Each unit's team as the dataset has it now: that of the session shown, by its track in it (`data/sessionTeams.ts`). */
function giveTeams(units: readonly Unit[], d: Dataset): void {
  const team = d.personTeam;
  if (!team) return;
  const here = personsHere(d);
  for (const u of units) u.team = team[(here && u.persons.length > 1 ? u.persons.find((p) => here[p]) : undefined) ?? u.persons[0]];
}

/** What a unit drove as the load knows it, kept while another match's is shown. */
type Ride = Pick<Unit, 'vehicle' | 'vehicles' | 'vehicleClass' | 'nation'>;
const rides = new WeakMap<UnitIndex, { session: number; own: Map<Unit, Ride> }>();

/**
 * Each unit's vehicle as the match on show has it: a player of several battles loaded together drove another in each,
 * and the load knows a person's first only.
 */
function giveVehicles(index: UnitIndex, d: Dataset): void {
  const session = sessionShown(d);
  const had = rides.get(index);
  if (session === (had?.session ?? -1)) return;
  if (had) for (const [u, r] of had.own) Object.assign(u, r);
  rides.delete(index);
  const rows = session >= 0 && matchIdsOf(d).count ? sessionRowsNow(d, session) : null;
  const { display, raw } = vehicleColumns(d);
  if (!rows || !d.personId || !(display || raw)) return;
  const own = new Map<Unit, Ride>();
  const seen = new Uint8Array(index.personUnit.length);
  for (let i = 0; i < rows.length; i++) {
    const p: number = d.personId[rows[i]];
    if (seen[p]) continue;
    seen[p] = 1;
    const u: Unit | undefined = index.units[index.personUnit[p]];
    if (!u) continue;
    const k = trackSlot(u, p);
    const now = vehicleAt(display, raw, rows[i]);
    if (!now.vehicle || now.vehicle === u.vehicles[k]) continue;
    if (!own.has(u)) own.set(u, { vehicle: u.vehicle, vehicles: u.vehicles, vehicleClass: u.vehicleClass, nation: u.nation });
    u.vehicles = u.vehicles.slice();
    u.vehicles[k] = now.vehicle;
    if (k === 0) {
      u.vehicle = now.vehicle;
      u.vehicleClass = now.listed?.class;
      u.nation = now.listed?.nation;
    }
  }
  rides.set(index, { session, own });
}

/** The unit's tracks and their times: in the match shown, of several loaded together (they run on one clock); else all. */
export const tracksShown = (u: Pick<Unit, 'persons' | 'spans' | 'shown'>): Pick<Unit, 'persons' | 'spans'> => u.shown ?? u;

/** Whether the unit is there at `time`. */
export const thereAt = (u: Unit, time: number): boolean => tracksShown(u).spans.some(([a, b]) => a <= time && time <= b);

const narrowed = new WeakMap<UnitIndex, { session: number; units: Unit[] }>();

/** Each unit's tracks in the match on show (`Unit.shown`). */
function giveTracks(index: UnitIndex, d: Dataset): void {
  const session = sessionShown(d);
  const had = narrowed.get(index);
  if (session === (had?.session ?? -1)) return;
  for (const u of had?.units ?? []) delete u.shown;
  narrowed.delete(index);
  const rows = session >= 0 && matchIdsOf(d).count ? sessionRowsNow(d, session) : null;
  const pid = d.personId;
  const time = d.time;
  if (!rows || !pid || !time) return;
  const from = new Map<number, [number, number]>();
  for (let i = 0; i < rows.length; i++) {
    const p = pid[rows[i]];
    const t = time[rows[i]];
    const s = from.get(p);
    if (!s) from.set(p, [t, t]);
    else if (t > s[1]) s[1] = t;
    else if (t < s[0]) s[0] = t;
  }
  const units: Unit[] = [];
  for (const [p, span] of [...from].sort((x, y) => x[1][0] - y[1][0])) {
    const u: Unit | undefined = index.units[index.personUnit[p]];
    if (!u) continue;
    if (!u.shown) {
      u.shown = { persons: [], spans: [] };
      units.push(u);
    }
    u.shown.persons.push(p);
    u.shown.spans.push(span);
  }
  narrowed.set(index, { session, units });
}

onTeamsShown((d) => {
  const index = cache.get(rowsOf(d));
  if (!index) return;
  giveTeams(index.units, d);
  giveVehicles(index, d);
  giveTracks(index, d);
});

function attr(d: Dataset, names: string[]): AttributeColumn | null {
  for (const n of names) {
    const a = d.attrs.find((x) => x.name.trim().toLowerCase() === n.toLowerCase());
    if (a) return a;
  }
  return null;
}

/** A row's text in a column: a category's label, or a number as text. */
function text(a: AttributeColumn | null, row: number): string {
  if (!a || row < 0) return '';
  if (a.kind === 'category') return a.categories?.[cell(a, row)] ?? '';
  const v = cell(a, row);
  return Number.isFinite(v) ? String(v) : '';
}

/**
 * Whether a column named "player" says who is one rather than what they are called: only ones and zeros, or yes and
 * no (an Arma recording's Player). Read as names, 51,000 units were two people, "0" and "1", with tens of thousands
 * of lives each. A recording of two people called 0 and 1 keeps them.
 */
function saysWhether(a: AttributeColumn | null, d: Dataset): boolean {
  if (!a || d.personLabels.length <= 2) return false;
  if (a.kind !== 'category') return a.min >= 0 && a.max <= 1;
  const said = (a.categories ?? []).filter((c) => c.trim());
  return said.length > 0 && said.every((c) => /^([01](\.0)?|true|false|yes|no|y|n)$/i.test(c.trim()));
}

/** The columns that name a vehicle: as the game shows it, and its id. */
function vehicleColumns(d: Dataset): { display: AttributeColumn | null; raw: AttributeColumn | null } {
  return { display: attr(d, ['VehicleName', 'vehicleName', 'vehicle_name', 'vehicleDisplayName']), raw: attr(d, ['Vehicle', 'vehicle', 'Name', 'unitType']) };
}

/** The vehicle a row names, and what the game's catalogue lists for its id. */
function vehicleAt(display: AttributeColumn | null, raw: AttributeColumn | null, row: number): { vehicle: string; listed: ReturnType<typeof catalogItem> } {
  const id = text(raw, row);
  // The game's catalogue names an id the data gives no display name for (DCS `F-16C_50`).
  const listed = id ? catalogItem(id) : undefined;
  return { vehicle: text(display, row) || listed?.name || prettyVehicle(id), listed };
}

const TRUE = /^(1|1\.0|true|yes|y|ai|bot)$/i;
const FALSE = /^(0|0\.0|false|no|n|player|human)$/i;

/** Country prefixes War Thunder puts on vehicle ids. */
const COUNTRY = /^(germ|us|uk|ussr|jp|it|fr|cn|sw|il|ger|rus|usa|fin|hun|rom|bel|nl|swe|isr)_/i;

/**
 * A vehicle id said a little more like a name when nothing better is known:
 * "germ_pzkpfw_III_ausf_J" -> "pzkpfw III ausf J". Ids that already read as
 * names ("F-16C_50", "T-90A") keep their shape bar underscores.
 */
export function prettyVehicle(id: string): string {
  if (!id) return '';
  // Squad's damage classes: `BP_Kinetic_DamageType`, `SQDamageType_Collision`.
  if (/DamageType/.test(id)) id = id.replace(/^(BP_|SQ)+/, '').replace(/_?DamageType_?/, '') || id;
  // Unreal's own mark on every class (Squad): not part of the name.
  id = id.replace(/^BP_/, '') || id;
  // World of Warships' ship index (`PWSB014-Yavuz-Sultan-Selim`) and World of Tanks' nation and number (`usa:A92_M60`).
  if (/^P[A-Z]{3}\d{3}[-_]/.test(id)) id = id.slice(8).replace(/-(19|20)\d\d$/, '').replace(/-(?=[A-Z])/g, ' ') || id;
  else id = id.replace(/^[a-z]+:([A-Za-z]+\d+[_ ])?/, '') || id;
  return id.replace(COUNTRY, '').replace(/_+/g, ' ').trim() || id;
}

/** A vehicle's name for a sentence, without the game's own number before it: `china:Ch67_BZ_79`, `PUSC014-Dunedin`. */
export function vehicleWords(id: string): string {
  return prettyVehicle(id);
}

/**
 * Indices of `keys` in order, a merge sort in steps: an overlay has hundreds
 * of thousands of units, more than a frame sorts.
 */
function* sortSteps(keys: string[]): Generator<void, Int32Array, void> {
  const n = keys.length;
  let a = new Int32Array(n);
  let b = new Int32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  const RUN = 512;
  const cmp = (x: number, y: number) => (keys[x] < keys[y] ? -1 : keys[x] > keys[y] ? 1 : x - y);
  for (let i = 0; i < n; i += RUN) {
    a.subarray(i, Math.min(n, i + RUN)).sort(cmp);
    yield;
  }
  let work = 0;
  for (let w = RUN; w < n; w *= 2) {
    for (let lo = 0; lo < n; lo += 2 * w) {
      const mid = Math.min(n, lo + w);
      const hi = Math.min(n, lo + 2 * w);
      let i = lo;
      let j = mid;
      let k = lo;
      // Within a merge too: the last ones merge every unit at once, a tenth of a second of one step.
      while (i < mid && j < hi) {
        b[k++] = cmp(a[i], a[j]) <= 0 ? a[i++] : a[j++];
        if (++work > 1 << 15) {
          work = 0;
          yield;
        }
      }
      while (i < mid) b[k++] = a[i++];
      while (j < hi) b[k++] = a[j++];
    }
    [a, b] = [b, a];
  }
  return a;
}

/** A place on the map or the mission's own rows (an Arma recording's Type), nobody's unit. */
const PLACE_TYPE = /^(marker|mission|waypoint)$/i;
const WEAPON_TYPE = /(weapon|missile|rocket|bomb|shell|projectile|torpedo|bullet|grenade|decoy|flare|chaff)/i;

export function unitsOf(d: Dataset): UnitIndex {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const g = unitsSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/**
 * For the frame: the unit index once worked out, null while it is (a slice a frame, `data/slices.ts` `soon`, one
 * job for every asker). The Match tab opened as 17 matches came in worked it out whole in one frame: 50 ms.
 */
export function unitsSoon(d: Dataset): UnitIndex | null {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const r = soon(unitsSteps, rowsOf(d));
  return r instanceof Promise ? null : r.value;
}

/** The unit index if it has been worked out already, else null; never works it out. */
export function unitsReady(d: Dataset): UnitIndex | null {
  return cache.get(rowsOf(d)) ?? null;
}

/** Milliseconds `prepareUnits` works before it lets a frame through. */
const PREPARE_SLICE_MS = 5;
/** The same once a frame, beside the other work that follows a new dataset (uploads, scans). */
const PREPARE_FRAME_SLICE_MS = 2;

/**
 * The unit index worked out a few milliseconds at a time, frames drawn in
 * between, before the dataset is handed to the viewer: tens of milliseconds
 * for a recording of thousands of units, which the first render would
 * otherwise spend in one frame. The loaders await it ("indexing").
 *
 * `perFrame`: one slice a frame, each just after a frame is drawn, the first
 * too, for work behind a dataset already on screen; back-to-back slices can
 * run into the next frame.
 */
export async function prepareUnits(d: Dataset, perFrame = false): Promise<void> {
  if (cache.has(rowsOf(d))) return;
  const g = unitsSteps(d);
  const pace = perFrame && typeof requestAnimationFrame === 'function';
  for (;;) {
    if (pace) await afterFrame();
    if (cache.has(rowsOf(d))) return;
    const end = performance.now() + (pace ? PREPARE_FRAME_SLICE_MS : PREPARE_SLICE_MS);
    for (;;) {
      if (g.next().done) return;
      if (performance.now() >= end) break;
    }
    if (!pace) await new Promise((r) => setTimeout(r, 0));
  }
}

/** Just after the next frame is drawn; a hidden page, which draws none, a tenth of a second on. */
function afterFrame(): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, 100);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(done, 0);
    });
  });
}

/** The kinds of rows that are things in the world, not anybody (`kind`). */
const THING_KIND = /^(object|mission|world|environment)$/i;

export function* unitsSteps(d: Dataset): Generator<void, UnitIndex, void> {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const persons = d.personLabels.length;
  const idx = yield* personRowsSteps(d);
  const named = attr(d, ['player']);
  const whether = saysWhether(named, d) ? named : null;
  const player = (whether ? null : named) ?? attr(d, ['Pilot', 'playerName', 'player_name']);
  const { display, raw: vehicleRaw } = vehicleColumns(d);
  const typeCol = attr(d, ['type', 'Type']);
  const kindCol = attr(d, ['kind']);
  // A drone or a gadget a player sent out (`figures/tactical.ts`) is a unit of its own, as a weapon's flight is.
  const pawnCol = attr(d, ['pawn']);
  // A squadron or a torpedo a ship sent out (`data/unitTracks.ts`): its rows carry its owner's name, yet it is a
  // unit of its own - a squadron as an AI unit, a torpedo as a weapon's flight.
  const sentCol = attr(d, ['unitKind']);
  const life = attr(d, ['life']);
  const aiCol = attr(d, ['ai', 'isAI', 'is_ai', 'bot', 'isBot', 'is_bot']);
  const playerFlag = attr(d, ['isPlayer', 'is_player', 'human']) ?? whether;
  const userId = attr(d, ['userId', 'user_id', 'steamid', 'steamId']);
  const acmi = !!attr(d, ['Pilot']) && !!attr(d, ['Coalition', 'EventObjects']);
  // The load's own answer where it gave one (`data/canonical.ts`): it saw the columns too many-valued to keep.
  const canon = attr(d, [CANON.actor]);
  const cams = cameraTracks(d);
  const aiFrom: UnitIndex['aiFrom'] = aiCol || playerFlag ? 'column' : userId ? 'userId' : acmi || canon ? 'pilot' : 'none';

  const units: Unit[] = [];
  const byKey = new Map<string, Unit>();
  const personUnit = new Int32Array(persons).fill(-1);
  // Each unit's index, not searched for: hundreds of thousands of units in a large overlay.
  const unitIndex = new Map<Unit, number>();
  // In the figure overlay each player in each round is a thing of its own.
  const overlay = isOverlay(d);
  // What a type and kind are, worked out once each: an overlay has millions of tracks but few types.
  const effects = new Map<string, boolean>();
  for (let p = 0; p < persons; p++) {
    if ((p & 1023) === 1023) yield;
    let first = -1;
    let last = -1;
    if (idx && idx.start[p + 1] > idx.start[p]) {
      // A row of the track that is a position, not an event naming someone else.
      first = idx.rows[idx.start[p]];
      last = idx.rows[idx.start[p + 1] - 1];
    }
    const lifeText = text(life, first);
    const type = text(typeCol, first);
    const kind = text(kindCol, first);
    const tk = `${type}+${kind}`;
    let effect = effects.get(tk);
    if (effect === undefined) effects.set(tk, (effect = isEffectDomain(classOfType(tk)?.domain ?? -1)));
    const sent = text(sentCol, first).trim().toLowerCase();
    const weapon = (!!sent && sent !== 'aircraft') || effect || (!!pawnCol && OBJECT_PAWN.test(text(pawnCol, first))) || /^w[0-9a-f]/i.test(lifeText) || (acmi && WEAPON_TYPE.test(type)) || (!!kindCol && /^(weapon|projectile|missile|rocket|bomb|shell|torpedo)$/i.test(kind));
    const who = text(player, first).trim();
    const { vehicle, listed } = vehicleAt(display, vehicleRaw, first);
    let ai: boolean;
    const flag = text(aiCol, first);
    const pf = text(playerFlag, first);
    const said = text(canon, first);
    if (sent || PLACE_TYPE.test(type.trim())) ai = true;
    else if (said) ai = said === 'ai';
    else if (aiCol && TRUE.test(flag)) ai = true;
    else if (aiCol && FALSE.test(flag)) ai = false;
    else if (playerFlag && TRUE.test(pf)) ai = false;
    else if (playerFlag && FALSE.test(pf)) ai = true;
    else if (userId) ai = !text(userId, first).trim() || text(userId, first) === '0';
    else if (acmi) ai = !who;
    else ai = false;
    // Weapons are their own: one entry per flight, named by launcher and weapon.
    // A recorded camera is a unit of its own, not another life of the player it belongs to.
    const camera = cams.persons[p] === 1;
    // Rows of things - doors, the score, evidence (kind object or mission) - or of nobody at all are no unit:
    // they made an unnamed entry in the list (Ready or Not, and other converters' world rows).
    if (!weapon && !camera && !sent && (THING_KIND.test(kind.trim()) || (!who && !vehicle && !type.trim() && !(d.personLabels[p] ?? '').trim()))) continue;
    const key = !weapon && !camera && !sent && who && !overlay ? who : `#${p}`;
    const t0 = d.time && first >= 0 ? d.time[first] : 0;
    const t1 = d.time && last >= 0 ? d.time[last] : 0;
    let u = byKey.get(key);
    if (u) {
      if (!u.vehicle && vehicle) u.vehicle = vehicle;
      u.persons.push(p);
      u.vehicles.push(vehicle);
      u.spans.push([t0, t1]);
    } else {
      let name: string;
      if (camera) name = d.personLabels[p]?.replace(/\s*#\w+$/, '') || trackName(d, p, first);
      else if (weapon || sent) name = trackName(d, p, first);
      else if (ai) {
        // An AI unit by its vehicle, and which one where there are several ("#83").
        const num = /#\s*([0-9]+)$/.exec(who)?.[1];
        name = vehicle ? (num ? `${vehicle} #${num}` : vehicle) : who || trackName(d, p, first);
      } else name = who || trackName(d, p, first);
      // Which round or match, in the overlay: the label's last part.
      if (overlay) {
        const group = /·\s*([^·]+)$/.exec(d.personLabels[p] ?? '')?.[1]?.trim();
        if (group && !name.endsWith(group)) name = `${name} · ${group}`;
      }
      u = {
        key,
        name,
        vehicle,
        kind: weapon ? 'weapon' : ai ? 'ai' : 'player',
        ...(effect ? { decoy: true } : {}),
        team: d.personTeam ? d.personTeam[p] : -1,
        // Made at their size, not grown by a push: a push's spare room, three arrays a unit,
        // was most of a million-unit overlay's heap.
        persons: [p],
        spans: [[t0, t1]],
        vehicles: [vehicle],
        ...(listed?.class ? { vehicleClass: listed.class } : {}),
        ...(listed?.nation ? { nation: listed.nation } : {}),
      };
      byKey.set(key, u);
      unitIndex.set(u, units.length);
      units.push(u);
    }
    personUnit[p] = unitIndex.get(u)!;
  }
  // Each unit's tracks in time order, so the "current life" is the last one started.
  let n = 0;
  for (const u of units) {
    if ((++n & 4095) === 0) yield;
    if (u.persons.length === 1) {
      if (u.vehicles[0]) u.vehicle = u.vehicles[0];
      continue;
    }
    const order = u.persons.map((_, i) => i).sort((a, b) => u.spans[a][0] - u.spans[b][0]);
    u.persons = order.map((i) => u.persons[i]);
    u.spans = order.map((i) => u.spans[i]);
    u.vehicles = order.map((i) => u.vehicles[i]);
    if (u.vehicles[0]) u.vehicle = u.vehicles[0];
  }
  // Each unit's place in name order, worked out once: lists sort by it, with no sort key kept per unit.
  const keys: string[] = new Array(units.length);
  for (let i = 0; i < units.length; i++) {
    if ((i & 1023) === 1023) yield;
    keys[i] = sortKey(units[i]);
  }
  const order = yield* sortSteps(keys);
  for (let r = 0; r < order.length; r++) units[order[r]].rank = r;
  // Again as it is done: another session may have been picked meanwhile.
  giveTeams(units, d);
  const out: UnitIndex = { units, byKey, personUnit, aiFrom };
  cache.set(rowsOf(d), out);
  giveVehicles(out, d);
  giveTracks(out, d);
  return out;
}

/** Units of more tracks than this have their places kept (`trackSlot`): fewer are found faster by looking. */
const SLOTS_FROM = 16;
const slotCache = new WeakMap<Unit, { persons: number[]; at: Map<number, number> }>();

/** Which of the unit's tracks `person` is (index into `persons`, `spans`, `vehicles`), -1 for none: asked for every unit a frame. */
export function trackSlot(u: Unit, person: number): number {
  if (u.persons.length <= SLOTS_FROM) return u.persons.indexOf(person);
  let c = slotCache.get(u);
  if (!c || c.persons !== u.persons || c.at.size !== u.persons.length) slotCache.set(u, (c = { persons: u.persons, at: new Map(u.persons.map((p, i) => [p, i])) }));
  return c.at.get(person) ?? -1;
}

/** When the unit's track `person` starts, seconds (0 for one it does not have). */
export function trackStart(u: Unit, person: number): number {
  const s = u.shown;
  const i = s ? s.persons.indexOf(person) : -1;
  return (i >= 0 ? s!.spans[i] : u.spans[trackSlot(u, person)])?.[0] ?? 0;
}

/** The vehicle of one of the unit's tracks: the life's own, else the unit's first. */
export function vehicleOf(u: Unit, person: number): string {
  const i = trackSlot(u, person);
  return (i >= 0 && u.vehicles[i]) || u.vehicle;
}

/**
 * What a unit is in at `t`, for its card, lists and labels: the vehicle they ride where the file has no track for it
 * (Squad: the pilot of a helicopter read as the tank they drove later), nothing while such a one walks, else the track's.
 */
export function vehicleNow(d: Dataset, u: Unit, person: number, t: number): string {
  const riders = ridersSoon(d);
  const session = sessionShown(d);
  if (!riders?.byRider.get(person)?.some((r) => r.vehicle < 0 && r.key && (session < 0 || r.session === session))) return vehicleOf(u, person);
  return vehicleWords(rideAt(riders, person, t, session)?.name ?? '');
}

/** The unit's track at `time` (in the match shown, `tracksShown`): the life that spans it, else the last that started before it, else the first. */
export function personAt(u: Pick<Unit, 'persons' | 'spans' | 'shown'>, time: number): number {
  // Spans are in start order: the last that has started is the newest.
  const { persons, spans } = tracksShown(u);
  let best = -1;
  let spanning = -1;
  for (let i = 0; i < persons.length; i++) {
    const [a, b] = spans[i];
    if (a > time) break;
    best = i;
    if (time <= b) spanning = i;
  }
  return persons[spanning >= 0 ? spanning : best >= 0 ? best : 0];
}

/** Units sorted for a list: by name, as the language sorts, numbers by value. */
export function sortUnits(units: Unit[]): Unit[] {
  if (units.every((u) => u.rank !== undefined)) {
    // Each in its place by rank: sorting a large overlay's units took a frame of its own.
    let top = 0;
    for (const u of units) if (u.rank! > top) top = u.rank!;
    const at = new Int32Array(top + 1).fill(-1);
    let clash = false;
    for (let i = 0; i < units.length; i++) {
      if (at[units[i].rank!] >= 0) clash = true;
      at[units[i].rank!] = i;
    }
    // Ranks of two indexes meet: sorted as before.
    if (clash) return units.slice().sort((a, b) => a.rank! - b.rank!);
    const out: Unit[] = [];
    for (let r = 0; r <= top; r++) if (at[r] >= 0) out.push(units[at[r]]);
    return out;
  }
  // A plain string key per unit instead of a locale compare per comparison: a collator over a
  // million units of a large overlay took seconds.
  const keyed = units.map((u) => [sortKey(u), u] as const);
  keyed.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return keyed.map((k) => k[1]);
}

/** A unit's name for sorting: case and accents ignored, numbers in number order ("Unit 9" before "Unit 10"). */
export function sortKey(u: Unit): string {
  return u.name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\d+/g, (d) => d.replace(/^0+(?=\d)/, '').padStart(12, '0'));
}

const uidCache = new WeakMap<Dataset, Map<number, Unit>>();

/** Units by the game's unit id (a `uid` column), for events that name their other party only by it ("uid 106"). */
export function unitByUid(d: Dataset): Map<number, Unit> {
  const hit = uidCache.get(rowsOf(d));
  if (hit) return hit;
  const out = new Map<number, Unit>();
  const col = attr(d, ['uid']);
  const idx = personRows(d);
  if (col && col.kind === 'number' && idx) {
    const { units, personUnit } = unitsOf(d);
    const data = rowReader(col);
    for (let p = 0; p + 1 < idx.start.length; p++) {
      if (idx.start[p + 1] === idx.start[p] || personUnit[p] < 0) continue;
      const v = data(idx.rows[idx.start[p]]);
      const u = units[personUnit[p]];
      if (Number.isFinite(v) && u.kind !== 'weapon' && !out.has(v)) out.set(v, u);
    }
  }
  uidCache.set(rowsOf(d), out);
  return out;
}

/**
 * A party an event names, by its unit's name where it is named by id only;
 * `known` names the ids that have no track (a bunker, a gun), from the match summary.
 */
export function partyName(d: Dataset, text: string, known?: Map<number, string>): string {
  const m = /^uid\s+(\d+)$/i.exec(text.trim());
  if (!m) return text;
  const uid = Number(m[1]);
  return unitByUid(d).get(uid)?.name ?? (known?.get(uid) ? `${known.get(uid)} #${uid}` : text);
}

const playCache = new WeakMap<Dataset, Map<string, Set<string>>>();

/**
 * The units in the matches being played: those with rows in the session
 * played, and of the matches a categories filter on `matchColumn` allows.
 * Null when every unit is.
 */
export function unitsInPlay(d: Dataset, session: number, match: { column: string; allowed: number[] } | null): Set<string> | null {
  const g = unitsInPlaySteps(d, session, match);
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** `unitsInPlay` in steps of about a millisecond, for work spread over frames (`data/slices.ts`). */
export function* unitsInPlaySteps(d: Dataset, session: number, match: { column: string; allowed: number[] } | null): Generator<void, Set<string> | null, void> {
  if (session < 0 && !match) return null;
  const key = `${session}|${match ? `${match.column}:${match.allowed.join(',')}` : ''}`;
  let cache = playCache.get(rowsOf(d));
  if (!cache) playCache.set(rowsOf(d), (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const { units, personUnit } = unitsOf(d);
  const out = new Set<string>();
  // Each person's session from the load (`personSession`): a look-up a person. Read off the rows, 43 War Thunder
  // battles' 18 million were read again while the Match tab played (1.7 of 4 s of its thread, 2026-12-22).
  const ps = d.personSession;
  if (ps && !match && session >= 0) {
    let many = false;
    for (let p = 0; p < personUnit.length; p++) {
      const u = units[personUnit[p]];
      if (!u) continue;
      if (ps[p] === session) out.add(u.key);
      else if (ps[p] === MANY_SESSIONS) many = true;
    }
    // A player of many of the battles loaded: its sessions from the load too (pairs person, session).
    const pairs = d.personManySessions;
    if (many && pairs) {
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const u = pairs[i + 1] === session ? units[personUnit[pairs[i]]] : undefined;
        if (u) out.add(u.key);
      }
      many = false;
    }
    if (!many) {
      cache.set(key, out);
      return out;
    }
    out.clear();
  }
  const idx = yield* personRowsSteps(d);
  const col = match ? d.attrs.find((a) => a.name === match.column) : undefined;
  const allowed = match ? new Set(match.allowed) : null;
  if (idx) {
    let done = 0;
    for (let p = 0; p < personUnit.length; p++) {
      const u = units[personUnit[p]];
      if (!u || out.has(u.key)) continue;
      const a = idx.start[p];
      const b = idx.start[p + 1];
      if ((done += b - a) > 1 << 13) {
        done = 0;
        yield;
      }
      for (let k: number = a; k < b; k++) {
        // A long track all in other matches: each row a read far from the last (65k of them were a 3-5 ms step).
        if (((k - a) & 0x1fff) === 0x1fff) yield;
        const r = idx.rows[k];
        if (session >= 0 && d.sessionId && d.sessionId[r] !== session) continue;
        if (allowed && col && !allowed.has(cell(col, r))) continue;
        out.add(u.key);
        break;
      }
    }
  }
  cache.set(key, out);
  return out;
}
