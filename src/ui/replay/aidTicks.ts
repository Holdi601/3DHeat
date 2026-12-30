/**
 * The new layout's "Lines and aids" (DisplayPanel.tsx, DELTA4.md section 2): the everyday lines as ticks beside each
 * other, one "For" for all of them, every other line folded under More. With aircraft in the recording the aircraft
 * lines join the ticks; a line the recording cannot draw stays, grey, and says so.
 */

import type { TacticalAid } from '../../render/tactical';
import type { DisplayAids, Scope } from '../../state/replayStore';

type ScopeAid = 'vectors' | 'pathAhead' | 'engagements' | 'attitudeLines' | 'locks' | 'radar' | 'links';
export type AidTick = { key: ScopeAid | 'lineOfSight'; label: string; title: string; missing: boolean };

/** The choices of "For": the ones the spec names. Aircraft only with aircraft. */
export const AID_FOR: readonly Scope[] = ['selected', 'all', 'air'];

const EVERYDAY: Array<[AidTick['key'], string, string]> = [
  ['vectors', 'docks.aids.vectors', 'replay.aids.vectorsTitle'],
  ['pathAhead', 'replay.aids.pathAhead', 'replay.aids.pathAheadTitle'],
  ['engagements', 'docks.aids.engagements', 'replay.aids.engagementsTitle'],
  ['lineOfSight', 'replay.aids.los', 'replay.aids.losTitle'],
];
const AIRCRAFT: Array<[AidTick['key'], string, string, TacticalAid | null]> = [
  ['attitudeLines', 'replay.aids.attitude', 'replay.aids.attitudeTitle', null],
  ['locks', 'replay.aids.locks', 'replay.aids.locksTitle', 'locks'],
  ['radar', 'replay.aids.radar', 'replay.aids.radarTitle', 'radar'],
  ['links', 'replay.aids.links', 'replay.aids.linksTitle', 'links'],
];

/** The ticks of the part, in the spec's order; `has` is what the recording holds (render/tactical.ts). */
export function aidTicks(air: boolean, has: Record<TacticalAid, boolean>): AidTick[] {
  const out: AidTick[] = EVERYDAY.map(([key, label, title]) => ({ key, label, title, missing: false }));
  if (air) for (const [key, label, title, needs] of AIRCRAFT) out.push({ key, label, title, missing: !!needs && !has[needs] });
  return out;
}

/** What "For" says: the reach of the first ticked line that is on, else the one chosen last. */
export function aidsFor(aids: DisplayAids, ticks: readonly AidTick[], chosen: Scope): Scope {
  for (const x of ticks) if (x.key !== 'lineOfSight' && !x.missing && aids[x.key] !== 'off') return aids[x.key];
  return chosen;
}

/** "For" changed: the lines that are on now reach that far. */
export function forPatch(aids: DisplayAids, ticks: readonly AidTick[], scope: Scope): Partial<DisplayAids> {
  const out: Partial<Record<ScopeAid, Scope>> = {};
  for (const x of ticks) if (x.key !== 'lineOfSight' && aids[x.key] !== 'off') out[x.key] = scope;
  return out;
}
