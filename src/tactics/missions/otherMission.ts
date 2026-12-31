/**
 * A plan written into another file than the one it came from: another
 * mission, another game's, or a new one. A plan knows its groups by their
 * numbers in its own file (`Plan.mission`), and every mission numbers its
 * groups from 1: in another file the same number is somebody else's group.
 */

import type { PlanMission } from '../missionLink';
import { IMPORTERS, type MissionState } from './index';
import { asNewGroups } from './asNew';

/** A file by its game's reader, whatever it is called (an Arma 3 .pbo by its first bytes). */
function readAs(format: string, bytes: Uint8Array): Promise<MissionState> {
  const pbo = format === 'arma-sqm' && bytes[0] === 0 && bytes[1] === 0x73;
  const imp = IMPORTERS.find((i) => i.id === format);
  if (!imp) throw new Error(`no mission reader ${format}`);
  return imp.read(bytes, pbo ? 'mission.pbo' : 'mission');
}

/** Whether a file holds the mission the plan came from: at least half of the plan's groups are in it under their number, with their name or their lead's type. */
export function holdsPlan(link: PlanMission, file: MissionState): boolean {
  if (!link.groups.length) return true;
  const byRef = new Map(file.groups.filter((g) => g.ref !== undefined).map((g) => [g.ref, g]));
  let same = 0;
  for (const g of link.groups) {
    const f = byRef.get(g.ref);
    // Renamed since, but still the same units; or its lead changed, but still the same name.
    if (f && f.category === g.category && (f.name === g.name || (!!g.units[0] && f.units.some((u) => u.type === g.units[0].type && u.ref === g.units[0].ref)))) same++;
  }
  return same * 2 >= link.groups.length;
}

/**
 * The plan's mission for a file about to be written: as it is for its own
 * file, else with every group a new one (nothing of the other mission is
 * changed or taken out for it). `other`: the file is another mission.
 * `format`: the reader's id the file is written by.
 */
export async function forMissionFile(m: MissionState, link: PlanMission | undefined, format: string, file: Uint8Array | null): Promise<{ m: MissionState; other: boolean }> {
  // Another game's type names mean nothing here: the writer picks its own by the figure.
  if (link && link.format !== format) return { m: asNewGroups(m, true), other: !!file };
  // A Falcon BMS cartridge holds one flight's steerpoints, whichever pilot's it is.
  if (!link || !file || format === 'bms-dtc') return { m, other: false };
  return holdsPlan(link, await readAs(format, file)) ? { m, other: false } : { m: asNewGroups(m), other: true };
}
