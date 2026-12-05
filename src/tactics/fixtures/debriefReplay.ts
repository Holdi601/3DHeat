/**
 * A synthetic replay of the fog mission's round (`fogMission.ts`), as a
 * Tacview recording of it would load: each unit a track with its pilot,
 * group, model and kind, a missile that is no unit, and a death. Made up; no
 * game's data.
 *
 * What happens: Viper 1-1 flies the route, reaches WP 1 on time and WP 2
 * about a minute late; Viper 1-2 follows to WP 1, turns away east and is shot
 * down there; Red CAP 1 flies its patrol and fires the missile.
 */

import { DatasetBuilder, type SourceBlock } from '../../data/builder';
import type { Dataset } from '../../state/types';

interface Sample {
  t: number;
  x: number;
  z: number;
  event?: string;
}

/** A straight flight through `pts` (x, z, at time t), sampled every `dt` seconds. */
function fly(pts: [number, number, number][], dt = 5): Sample[] {
  const out: Sample[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [t0, x0, z0] = pts[i];
    const [t1, x1, z1] = pts[i + 1];
    for (let t = t0; t < t1; t += dt) {
      const k = (t - t0) / (t1 - t0);
      out.push({ t, x: x0 + (x1 - x0) * k, z: z0 + (z1 - z0) * k });
    }
  }
  const [t, x, z] = pts[pts.length - 1];
  out.push({ t, x, z });
  return out;
}

/** The replay's clock at the plan's 0:00. */
export const REPLAY_START = 1000;

/** `parent`: the missile names its launcher (Tacview's `Parent`), as some recorders write it; DCS servers do not. */
export function debriefReplay(parent = false): Dataset {
  const units: { pilot: string; group: string; name: string; type: string; side: string; track: Sample[] }[] = [
    // On time at WP 1 (100 s), a minute late at WP 2 (planned 200 s).
    { pilot: 'Viper 1-1', group: 'Viper 1', name: 'F-16C_50', type: 'Air+FixedWing', side: 'Blue', track: fly([[0, 0, 0], [100, 20000, 0], [260, 20000, 20000], [300, 20000, 24000]]) },
    // With the lead to WP 1, then away east, lost at 180 s.
    { pilot: 'Viper 1-2', group: 'Viper 1', name: 'F-16C_50', type: 'Air+FixedWing', side: 'Blue', track: [...fly([[0, -200, 200], [100, 19800, 200], [180, 30000, 12000]])] },
    { pilot: 'Red CAP 1', group: 'Red CAP', name: 'MiG-29S', type: 'Air+FixedWing', side: 'Red', track: fly([[0, 40000, 20000], [150, 25000, 20000], [300, 25000, 10000]]) },
    { pilot: '', group: '', name: 'R-77', type: 'Weapon+Missile', side: 'Red', track: fly([[160, 26000, 19000], [180, 30000, 12000]], 2) },
  ];
  units[1].track[units[1].track.length - 1].event = 'Destroyed';
  // The missile's end: Tacview's removal line, where it struck.
  const end = units[3].track[units[3].track.length - 1];
  units[3].track.push({ ...end, event: 'Removed' });
  const rows: { t: number; x: number; z: number; p: number; event: string }[] = [];
  units.forEach((u, p) => u.track.forEach((s) => rows.push({ t: REPLAY_START + s.t, x: s.x, z: s.z, p, event: s.event ?? '' })));
  rows.sort((a, b) => a.t - b.t || a.p - b.p);
  const n = rows.length;
  const col = (name: string, of: (r: (typeof rows)[number]) => string) => {
    const values = rows.map(of);
    const labels = [...new Set(values)];
    return { name, kind: 'category' as const, data: Uint32Array.from(values, (v) => labels.indexOf(v)), categories: labels };
  };
  const label = (u: (typeof units)[number], p: number) => `${u.pilot ? `${u.pilot} ` : ''}(${u.name}) #${p + 101}`;
  const sides = ['Blue', 'Red'];
  const block: SourceBlock = {
    rows: n,
    px: Float32Array.from(rows, (r) => r.x),
    py: Float32Array.from(rows, () => 3000),
    pz: Float32Array.from(rows, (r) => r.z),
    time: Float64Array.from(rows, (r) => r.t),
    timeIsAbsolute: false,
    yaw: null,
    pitch: null,
    personIds: Uint32Array.from(rows, (r) => r.p),
    personLabels: units.map(label),
    teamIds: Uint32Array.from(rows, (r) => sides.indexOf(units[r.p].side)),
    teamLabels: sides,
    sessionIds: null,
    sessionLabels: [],
    attrs: [
      col('Type', (r) => units[r.p].type),
      col('Name', (r) => units[r.p].name),
      col('Pilot', (r) => units[r.p].pilot),
      col('Group', (r) => units[r.p].group),
      col('Event', (r) => r.event),
      ...(parent ? [col('Parent', (r) => (r.p === 3 ? '103' : ''))] : []),
    ],
    rejected: 0,
    sourceName: 'synthetic.acmi',
  };
  const b = new DatasetBuilder();
  b.append(block);
  return b.finish('synthetic round');
}
