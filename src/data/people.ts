import type { Dataset } from '../state/types';

/** Rows that speak of people (an agent, a headshot) and of no vehicle: what is lost is a life, not a vehicle. */
export function ofPeople(ds: Dataset): boolean {
  const has = (re: RegExp) => ds.attrs.some((a) => re.test(a.name.trim()) && (!a.categories || a.categories.filter((c) => c.trim()).length >= 2));
  return has(/^(agent|operator|headshot|hitgroup|armor)$/i) && !has(/^(vehicle.?(short.?)?name|vehicle|ship|aircraft|tank)$/i);
}
