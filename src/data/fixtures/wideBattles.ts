/**
 * Made-up battles as wide as a converted War Thunder folder (names of the public column list, values invented): most
 * rows are positions with the motion columns set, a few are events that carry the hit, shell and damage columns. For
 * what a load holds in memory, where the columns' shape decides and not the values.
 */
import type { BlockAttr, SourceBlock } from '../builder';

const MOTION = 'dirX dirY dirZ heading pitch roll speed alive moved xRaw yRaw zRaw headingRaw pitchRaw rollRaw rpm vx vy vz throttle turretYaw gunPitch viewYaw viewPitch zoom cameraMode uid'.split(' ');
const FLIGHT = 'elevator aileron rudder ias vario fuel manifoldPressure gear oilTemperature headTemperature afterburner engineCondition opticX opticY opticZ lockX lockY lockZ sightX sightY sightZ'.split(' ');
const EVENT =
  'targetX targetY targetZ hitLocalX hitLocalY hitLocalZ hitDirX hitDirY hitDirZ hitPart hitFlag hitFlags calibre fireKind fireLocalX fireLocalY fireLocalZ ammoConfidence ammoSpeedError shellSpeed shellValue shellPointX shellPointY shellPointZ shellDirX shellDirY shellDirZ shellLocalX shellLocalY shellLocalZ shellLocalDirX shellLocalDirY shellLocalDirZ afterHitFlags afterHitValue afterHitCount crewDamaged ammoDamaged hitPartNumber cost_fired_sl cost_lost_sl earn_sl earn_rp aimHeading aimPitch aimDistance turretYawRaw gunPitchRaw'.split(' ');
/** Text columns: how many labels a battle has of each; per unit, per battle, or on event rows. */
const UNIT_TEXT: Record<string, number> = { track: 60, life: 60, kind: 4, type: 8, Vehicle: 40, VehicleName: 40, VehicleShortName: 40, VehicleNameKey: 40, ai: 2, isPlayer: 2 };
const BATTLE_TEXT = 'match mission difficulty gameMode currency econ_basis'.split(' ');
const EVENT_TEXT: Record<string, number> = {
  other: 60, weapon: 30, weaponName: 30, otherVehicle: 40, otherLife: 60, hitOutcome: 5, hitShell: 30, ammoType: 8, ammoName: 30, ammoSlot: 4, fireId: 200, ammoSource: 3, hitPartName: 50, hitKey: 200, afterHitMessage: 6,
  damagedPartIds: 90, damagedParts: 90, damagedGroups: 12, damagedFlags: 9, firePart: 12, fireNode: 40, partName: 50, partGroup: 12, destroyedParts: 40, damagedFrom: 40, ammoBelt: 12, rewardType: 12, roundEndReason: 2,
};

/** One battle of `rows` rows: `units` units sampled in turn; every `eventEvery`th row an event. */
export function wideBattle(match: number, rows: number, units = 60, eventEvery = 40): SourceBlock {
  const f = () => new Float32Array(rows);
  const nan = () => new Float32Array(rows).fill(NaN);
  const px = f(), py = f(), pz = f(), yaw = f(), pitch = f();
  const time = new Float64Array(rows);
  const personIds = new Uint32Array(rows), teamIds = new Uint32Array(rows), sessionIds = new Uint32Array(rows);
  const event = new Uint32Array(rows);
  const isEvent = (r: number) => r % eventEvery === eventEvery - 1;
  for (let r = 0; r < rows; r++) {
    const u = r % units, k = Math.floor(r / units), t = k * 0.1;
    // On a wide circle, swerving: not the even straight steps of a client's guesses, which the motion model drops.
    px[r] = Math.cos(t * 0.01 + u) * 900 + Math.sin(t * 2 + u) * 4;
    py[r] = u % 3 ? 5 : 800;
    pz[r] = Math.sin(t * 0.01 + u) * 900;
    yaw[r] = (t * 0.6 + u) % 6.28;
    time[r] = match * 10_000 + t;
    personIds[r] = u;
    teamIds[r] = u % 2;
    event[r] = isEvent(r) ? 1 + ((r / eventEvery) | 0) % 7 : 0;
  }
  const attrs: BlockAttr[] = [];
  const number = (name: string, on: (r: number) => boolean, k: number) => {
    const data = nan();
    for (let r = 0; r < rows; r++) if (on(r)) data[r] = name === 'alive' ? 1 : ((r * (k + 3)) % 977) / 7;
    attrs.push({ name, kind: 'number', data });
  };
  const text = (name: string, labels: string[], id: (r: number) => number) => {
    const data = new Uint32Array(rows);
    for (let r = 0; r < rows; r++) data[r] = id(r);
    attrs.push({ name, kind: 'category', data, categories: labels });
  };
  text('event', ['position', 'shot', 'hit', 'kill', 'damage', 'explosion', 'fire_on', 'fire_off'], (r) => event[r]);
  for (const [name, n] of Object.entries(UNIT_TEXT)) text(name, Array.from({ length: n }, (_, i) => (name === 'track' || name === 'life' ? `${name} ${match}-${i}` : name === 'kind' ? ['tank', 'aircraft', 'tank', 'helicopter'][i] : `${name} ${i}`)), (r) => (r % units) % n);
  for (const name of BATTLE_TEXT) text(name, [name === 'match' ? `match ${match}` : name], () => 0);
  for (const [name, n] of Object.entries(EVENT_TEXT)) text(name, ['', ...Array.from({ length: n }, (_, i) => `${name} ${i}`)], (r) => (isEvent(r) ? 1 + (r % n) : 0));
  MOTION.forEach((name, k) => number(name, (r) => !isEvent(r), k));
  FLIGHT.forEach((name, k) => number(name, (r) => !isEvent(r) && r % units % 3 === 0, k));
  EVENT.forEach((name, k) => number(name, isEvent, k));
  return {
    rows, px, py, pz, time, timeIsAbsolute: false, yaw, pitch, personIds, personLabels: Array.from({ length: units }, (_, i) => `player ${i}`),
    teamIds, teamLabels: ['A', 'B'], sessionIds, sessionLabels: [`battle ${match}`], attrs, rejected: 0, sourceName: `battle-${match}.parquet`,
  };
}
