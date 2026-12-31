/**
 * Rainbow Six: what the operators do, as uses of the ability layer (`abilityUses.ts`). Names and places only: the
 * gadgets, bursts and panels themselves are drawn by `gadgetLayer.ts`, `blasts.ts` and `levelDamage.ts`.
 *
 * What the table does not hold is not made up: no gadget in the hands, no end of a cloud or a fire, and a place only
 * where the object was found (`placedX/Y/Z`, its last place). A row the converter is not sure of (`inferred`, or two
 * names joined by " / ") stays marked as such.
 */

import type { SliceJob } from '../data/slices';
import type { Dataset } from '../state/types';
import { abilityColumnsHere } from './abilityColumns';
import { toWorld } from './objectives';
import type { Use } from './abilityUses';
import { cell, rowReader } from '../data/packed';

/** The rows of an operator's own doing; the last two stand at the moment they are done. */
const DOES: Record<string, string> = { ability_use: '', gadget_deploy: '', reinforce: 'Reinforce Wall', barricade: 'Barricade' };

const STEP_ROWS = 1 << 15;

/** Whether a table holds such rows at all. */
export function hasSiegeUses(d: Dataset): boolean {
  const names = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name)?.categories;
  return !!names('event')?.some((c) => Object.hasOwn(DOES, c.trim())) && !!names('pawn')?.some((c) => /^operator$/i.test(c.trim()));
}

/** The uses, not in order yet, in steps for work spread over frames (`abilityUsesSteps` sorts them). */
export function* siegeUsesSteps(d: Dataset): SliceJob<Use[]> {
  if (!hasSiegeUses(d)) return [];
  yield* abilityColumnsHere(d);
  const col = (name: string) => d.attrs.find((a) => a.name.trim().toLowerCase() === name);
  const event = col('event');
  const item = col('item');
  const pawn = col('pawn');
  if (!event?.categories || !pawn?.categories || !d.time || !d.personId) return [];
  const does = event.categories.map((c) => (Object.hasOwn(DOES, c.trim()) ? c.trim() : null));
  const word = (a: typeof event | undefined, r: number) => (a?.categories?.[cell(a, r)] ?? '').trim();
  const number = (a: typeof event | undefined, r: number) => (a && a.kind !== 'category' ? cell(a, r) : NaN);
  const [x, y, z] = [col('placedx'), col('placedy'), col('placedz')];
  const inferred = col('inferred');
  const detail = col('detail');
  const out: Use[] = [];
  const ev = rowReader(event);
  for (let r = 0; r < d.count; r++) {
    if (r % STEP_ROWS === STEP_ROWS - 1) yield;
    const e = does[ev(r)];
    // An object's own rows (its track) are not an operator's doing.
    if (!e || !/^operator$/i.test(word(pawn, r))) continue;
    const name = DOES[e] || word(item, r);
    if (!name) continue;
    const p = [number(x, r), number(y, r), number(z, r)] as [number, number, number];
    out.push({
      person: d.personId[r],
      row: r,
      time: d.time[r],
      start: begun(word(detail, r), d.time[r]),
      ability: name,
      kind: 'ability',
      level: 0,
      target: '',
      placeRow: -1,
      ...(p.every(Number.isFinite) ? { at: toWorld(p, d.axes) } : {}),
      ...(number(inferred, r) > 0 || name.includes(' / ') ? { unsure: true } : {}),
    });
  }
  return out;
}

/** When a panel's work began (`detail.from`, on the row's own clock); null where the row does not say. */
function begun(detail: string, done: number): number | null {
  if (!detail.includes('"from"')) return null;
  try {
    const from = Number((JSON.parse(detail) as { from?: unknown }).from);
    return Number.isFinite(from) && from < done && done - from < 30 ? from : null;
  } catch {
    return null;
  }
}
