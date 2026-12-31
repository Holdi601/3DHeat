import { CANON } from './canonical';
import { rowReader } from './packed';
import type { Dataset } from '../state/types';

/** Rows that speak of people (an agent, a headshot) and of no vehicle: what is lost is a life, not a vehicle. */
export function ofPeople(ds: Dataset): boolean {
  const has = (re: RegExp) => ds.attrs.some((a) => re.test(a.name.trim()) && (!a.categories || a.categories.filter((c) => c.trim()).length >= 2));
  return has(/^(agent|operator|headshot|hitgroup|armor)$/i) && !has(/^(vehicle.?(short.?)?name|vehicle|ship|aircraft|tank)$/i);
}

const NAMED_VEHICLE = /^(vehicle.?(short.?)?name|vehicle|ship|aircraft|tank|other.?vehicle|shooter.?vehicle)$/i;
/** Heroes, agents, operators: one a player, whatever the game draws them as. */
const HEROES = /^(hero|champion|agent|operator|legend)$/i;

/** Whether what fights and falls here is people (or heroes): "died", not "lost a vehicle". */
export function aboutPeople(ds: Dataset): boolean {
  if (ofPeople(ds)) return true;
  const mixed = fallenOnFoot(ds);
  if (mixed !== null) return mixed;
  const named = (re: RegExp) => ds.attrs.some((a) => re.test(a.name.trim()) && !!a.categories && a.categories.filter((c) => c.trim()).length >= 2);
  if (named(NAMED_VEHICLE)) return false;
  if (named(HEROES)) return true;
  const cls = ds.attrs.find((a) => a.name === CANON.vehicleClass && a.categories);
  const kinds = (cls?.categories ?? []).filter((c) => c && c !== 'other' && c !== 'unknown');
  return kinds.length > 0 && kinds.every((c) => c === 'infantry');
}

/** Soldiers and vehicles in one battle (Arma, Squad): whether most of those that fell were on foot; null where the rows do not say. */
function fallenOnFoot(ds: Dataset): boolean | null {
  const ev = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const cls = ds.attrs.find((a) => a.name === CANON.vehicleClass && a.categories);
  const [death, foot] = [ev?.categories!.indexOf('death') ?? -1, cls?.categories!.indexOf('infantry') ?? -1];
  if (!ev || !cls || death < 0 || foot < 0) return null;
  const [kindOf, classOf] = [rowReader(ev), rowReader(cls)];
  let [of, n] = [0, 0];
  for (let r = 0; r < ds.count; r++) {
    if (kindOf(r) !== death) continue;
    const c = cls.categories![classOf(r)];
    if (!c || c === 'other' || c === 'unknown') continue;
    n++;
    if (c === 'infantry') of++;
  }
  return n ? of > n / 2 : null;
}
