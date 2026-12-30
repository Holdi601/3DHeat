/**
 * "Right now" on the clicked unit's card in the new layout (UnitCard.tsx, DELTA4.md section 4): folded, its header
 * says the two main values the recording has at the playhead. People: stance (only while not standing), speed,
 * heading, health; ground vehicles and ships: speed, heading, turret; aircraft: altitude, speed, G-load.
 */

import type { Domain } from './kindFields';

export const HEAD_FIELDS: Record<Domain, readonly string[]> = {
  person: ['stance', 'gs', 'heading', 'health'],
  ground: ['gs', 'heading', 'turretHeading', 'health'],
  sea: ['gs', 'heading', 'course', 'health'],
  air: ['alt', 'tas', 'gs', 'g', 'heading'],
};

/** The first two of the domain's main values that the data has and that say something now. */
export function headValues(domain: Domain, fields: readonly string[], text: (field: string) => string): string[] {
  const out: string[] = [];
  for (const f of HEAD_FIELDS[domain]) {
    if (!fields.includes(f)) continue;
    // Through the air or over the ground: one speed is enough.
    if (f === 'gs' && domain === 'air' && fields.includes('tas')) continue;
    const v = text(f);
    if (v && v !== '—') out.push(v);
    if (out.length === 2) break;
  }
  return out;
}
