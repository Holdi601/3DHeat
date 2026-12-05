/**
 * What a plan keeps of the round played to it (`Plan.debrief`): which replay,
 * where the plan's 0:00 falls on the replay's clock, and which unit of the
 * replay each figure of the plan is. Plain data, saved with the plan and
 * shared in a session like the rest of it, so everyone compares the same
 * units and the team can open plan and debrief again later.
 */

export type MatchHow = 'unit' | 'group' | 'player' | 'type' | 'place' | 'hand';

export interface PlanDebrief {
  /** The replay's name as it was loaded (its dataset's name). */
  replay: string;
  /** The match of the replay (its session label), when it holds several. */
  session?: string;
  /** Seconds on the replay's clock at the plan's 0:00. */
  offset: number;
  /** Plan figure id to the replay's unit (its person label); '' is "no unit for it". */
  units: Record<string, string>;
  /** How each was matched; 'hand' is the user's own pick. */
  how?: Record<string, MatchHow>;
  /** Metres off the planned route that still count as on it; absent: by the unit's kind. */
  tolerance?: number;
}

const HOWS = new Set<MatchHow>(['unit', 'group', 'player', 'type', 'place', 'hand']);

export function readDebrief(x: unknown): PlanDebrief | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const d = x as Record<string, unknown>;
  if (typeof d.replay !== 'string') return undefined;
  const units: Record<string, string> = {};
  if (d.units && typeof d.units === 'object')
    for (const [k, v] of Object.entries(d.units as Record<string, unknown>)) if (typeof v === 'string' && k.length <= 96) units[k] = v.slice(0, 200);
  const how: Record<string, MatchHow> = {};
  if (d.how && typeof d.how === 'object') for (const [k, v] of Object.entries(d.how as Record<string, unknown>)) if (HOWS.has(v as MatchHow)) how[k] = v as MatchHow;
  const offset = typeof d.offset === 'number' && Number.isFinite(d.offset) ? d.offset : 0;
  return {
    replay: d.replay.slice(0, 300),
    ...(typeof d.session === 'string' && d.session ? { session: d.session.slice(0, 200) } : {}),
    offset,
    units,
    ...(Object.keys(how).length ? { how } : {}),
    ...(typeof d.tolerance === 'number' && d.tolerance > 0 ? { tolerance: d.tolerance } : {}),
  };
}
