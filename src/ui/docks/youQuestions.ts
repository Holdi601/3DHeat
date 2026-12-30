/**
 * The quick questions of the "You" row (DESIGN.md R3-2): what a player asks about their own play, each one click to
 * map, filter and a sentence. Built from the commands the assistant uses (`commands/registry.ts`: set_filter,
 * busiest_places, move_camera, find_standouts, show_finding), so every step can be taken back in Ask, and nothing
 * is counted by code of its own. A question without enough in the data says so.
 */

import { runner } from '../../assistant/store';
import { CANON } from '../../data/canonical';
import type { Dataset } from '../../state/types';
import { PLAYER } from '../../commands/host';

export type QuestionId = 'dieMost' | 'killsWhere' | 'timeWhere' | 'missedNear' | 'standsOut';

/** Fewer than this of something, and where most of it is cannot be told. */
export const ENOUGH = 3;

/** The questions the data can be asked: those needing an event kind only where the data has it. */
export function questionsFor(d: Pick<Dataset, 'attrs'>): QuestionId[] {
  const kinds = d.attrs.find((a) => a.name === CANON.event)?.categories ?? [];
  const out: QuestionId[] = [];
  if (kinds.includes('death')) out.push('dieMost');
  if (kinds.includes('kill')) out.push('killsWhere');
  out.push('timeWhere');
  if (kinds.includes('nearmiss')) out.push('missedNear');
  out.push('standsOut');
  return out;
}

export interface Answer {
  /** Message key under `replay.me.a.` and its values. */
  key: string;
  values?: Record<string, string | number>;
}

interface Places {
  total: number;
  places: { x: number; z: number; radius: number; count: number }[];
}

/** The filters the last question set: the next one asks of all your data again, not of what that one left. */
let filtered: number[] = [];

async function step(name: string, args: Record<string, unknown>): Promise<unknown> {
  const o = await runner.run(name, args);
  if (!o.ok) throw o.error;
  if (name === 'set_filter' || name === 'show_finding') filtered.push(o.step.id);
  return o.step.done.result ?? null;
}

/** Where most of something of yours is, and the camera there; too few says so. */
async function most(me: string, of: 'rows' | 'kills' | 'deaths', key: string, filter?: [string, string[]]): Promise<Answer> {
  await step('set_filter', { column: PLAYER, values: [me] });
  if (filter) await step('set_filter', { column: filter[0], values: filter[1] });
  const r = (await step('busiest_places', { of, most: 1 })) as Places | null;
  const top = r?.places[0];
  if (!r || !top || r.total < ENOUGH) return { key: `${key}Few`, values: { n: r?.total ?? 0 } };
  await step('move_camera', { x: top.x, z: top.z, radius: Math.max(top.radius * 2, 1) });
  return { key, values: { n: top.count, of: r.total } };
}

export async function askQuestion(id: QuestionId, me: string): Promise<Answer> {
  for (const s of filtered.reverse()) await runner.undo(s);
  filtered = [];
  switch (id) {
    case 'dieMost':
      return most(me, 'deaths', 'dieMost');
    case 'killsWhere':
      return most(me, 'kills', 'killsWhere');
    case 'timeWhere':
      await step('set_view', { show: 'heat' });
      return most(me, 'rows', 'timeWhere');
    case 'missedNear':
      return most(me, 'rows', 'missedNear', [CANON.event, ['nearmiss']]);
    case 'standsOut': {
      await step('set_filter', { column: PLAYER, values: [me] });
      const list = (await step('find_standouts', {})) as unknown[] | null;
      if (!list?.length) return { key: 'standsOutNone' };
      await step('show_finding', { number: 1 });
      return { key: 'standsOut', values: { n: list.length } };
    }
  }
}
