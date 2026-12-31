import type { MissionState } from './index';

/**
 * Every group a new one: no numbers of the file the plan came from, none
 * taken out, and a task on another group names it by its (unique) name.
 * `retype`: also without the first game's type names and countries.
 */
export function asNewGroups(m: MissionState, retype = false): MissionState {
  const taken = new Set<string>();
  const nameOf = new Map<string, string>();
  const names = m.groups.map((g) => {
    let n = g.name;
    for (let i = 2; taken.has(n); i++) n = `${g.name} #${i}`;
    taken.add(n);
    if (g.ref !== undefined) nameOf.set(g.ref, n);
    return n;
  });
  return {
    ...m,
    removed: [],
    groups: m.groups.map((g, i) => ({
      ...g,
      name: names[i],
      ref: undefined,
      ...(retype ? { country: undefined } : {}),
      units: g.units.map((u) => ({ ...u, ref: undefined, ...(retype ? { type: '' } : {}) })),
      route: g.route.map((w) => (w.tasks?.some((t) => t.target && nameOf.has(t.target)) ? { ...w, tasks: w.tasks.map((t) => (t.target && nameOf.has(t.target) ? { ...t, target: nameOf.get(t.target)! } : t)) } : w)),
    })),
  };
}
