/**
 * Every local model pack read by the viewer's own reader (kept local, never committed): each unit's file is made into
 * its figure as the page does it, so a pack whose layout the reader does not know (Siege's operators once: no `hull`,
 * all 76 refused, and the page drew stand-ins) is found here and not on screen. Per pack: how many files are read,
 * how many fail and why, units whose file is missing, and parts the reader leaves out though the file has them.
 *
 *   PACK_READ=<levels>/model-packs PACK_READ_OUT=read.json npx vitest run --maxWorkers=1 src/figures/packRead.test.ts
 *
 * `PACK_READ_ONLY=r6siege,cs2` reads those packs alone. Without `PACK_READ` only the synthetic files are read, one per
 * layout the extractors write.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { buildMeshFigure } from './meshfig';
import { figureFromModelGlb } from './modelpack';
import { packEntryServable, type PackFileEntry } from './packIndexFiles';
import { glbJson } from './packParts';
import { syntheticGlb, type BoxPart } from './syntheticGlb';

/** A unit's file through the reader: null when all of it is drawn, else what is wrong. */
export function readProblem(bytes: Uint8Array): string | null {
  let names: Set<string>;
  try {
    const f = figureFromModelGlb(bytes);
    if (!buildMeshFigure(f).triangles) return 'no triangles';
    names = new Set((f.parts ?? []).map((p) => (p as { name?: string }).name ?? ''));
  } catch (e) {
    return (e as Error).message;
  }
  const g = glbJson(bytes);
  const left = new Set<string>();
  for (const lod of (g?.nodes ?? []).filter((n) => /^lod\d$/.test(n.name ?? '')))
    for (const c of lod.children ?? []) {
      const n = g!.nodes![c];
      if (n?.mesh !== undefined && !names.has(n.name ?? '')) left.add((n.name ?? '?').replace(/\d+/g, 'N'));
    }
  return left.size ? `parts left out: ${[...left].sort().join(', ')}` : null;
}

const at = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, extras?: object): BoxPart => ({ lo: [x0, y0, z0], hi: [x1, y1, z1], ...(extras ? { extras } : {}) });
const LAYOUTS: Record<string, Record<string, BoxPart>> = {
  'ground vehicle': {
    hull: at(-3, 0.4, -1.5, 3, 1.6, 1.5),
    gear: at(-3, 0, -1.6, 3, 0.6, 1.6),
    turret: at(-1, 1.6, -1, 1, 2.3, 1, { joint: 'yaw', pivot: [0.2, 1.6, 0] }),
    gun: at(1, 1.9, -0.1, 4.5, 2.1, 0.1, { joint: 'pitch', pivot: [1, 2, 0], parent: 'turret' }),
    aerial: at(-1, 2.3, 0, -0.9, 4, 0.1),
  },
  ship: {
    hull: at(-60, 0, -8, 60, 12, 8),
    'turret.1': at(30, 12, -4, 38, 15, 4, { joint: 'yaw', pivot: [34, 12, 0], weapon: 'main', gunId: 0 }),
    'gun.1': at(38, 13, -1, 46, 14, 1, { joint: 'pitch', pivot: [38, 13.5, 0], parent: 'turret.1' }),
    'turret.2': at(-38, 12, -4, -30, 15, 4, { joint: 'yaw', pivot: [-34, 12, 0], rest: 3.14159 }),
  },
  aircraft: {
    hull: at(-5, -1, -6, 5, 2, 6),
    gear: at(-1, -2, -1, 1, -1, 1, { retract: true, pivot: [0, -1, 0] }),
    rotor: at(5, -1, -1, 5.2, 1, 1, { pivot: [5, 0, 0], axis: [1, 0, 0] }),
  },
  helicopter: {
    hull: at(-6, 0, -1, 4, 3, 1),
    'rotor.1': at(-5, 3.4, -5, 5, 3.5, 5, { pivot: [0, 3.4, 0], axis: [0, 1, 0] }),
    'rotor.2': at(-6.5, 2, 0.9, -5.5, 3, 1, { pivot: [-6, 2.5, 1], axis: [0, 0, 1] }),
  },
  'agent, soldier or hero (one mesh)': { hull: at(-0.3, 0, -0.5, 0.3, 1.8, 0.5) },
  'operator (body, head, headgear)': {
    body: at(-0.3, 0, -0.5, 0.3, 1.55, 0.5),
    head: at(-0.1, 1.5, -0.1, 0.1, 1.75, 0.1),
    headgear: at(-0.2, 1.7, -0.2, 0.2, 1.85, 0.2),
  },
};

describe('every layout the extractors write is read whole', () => {
  it.each(Object.entries(LAYOUTS))('%s', (_, parts) => {
    expect(readProblem(syntheticGlb(parts))).toBeNull();
  });

  it('says why a file is refused and which parts are left out', () => {
    expect(readProblem(syntheticGlb({ limb: at(0, 0, 0, 1, 1, 1) }))).toBe('no geometry');
    expect(readProblem(syntheticGlb({ hull: at(0, 0, 0, 1, 1, 1), 'wheel.12': at(0, 0, 0, 1, 1, 1) }))).toBe('parts left out: wheel.N');
    expect(readProblem(new Uint8Array(4))).toBeTruthy();
  });
});

const ROOT = process.env.PACK_READ ?? '';
describe.skipIf(!ROOT)('the local packs', () => {
  it('every unit is read', { timeout: 6 * 3600_000 }, () => {
    const only = (process.env.PACK_READ_ONLY ?? '').split(',').filter(Boolean);
    const report: Record<string, { units: number; read: number; noFile: string[]; problems: Record<string, string[]> }> = {};
    const save = () => process.env.PACK_READ_OUT && writeFileSync(process.env.PACK_READ_OUT, JSON.stringify(report, null, 1));
    for (const game of readdirSync(ROOT).sort()) {
      const dir = `${ROOT}/${game}`;
      if (!existsSync(`${dir}/model-pack.json`) || (only.length && !only.includes(game))) continue;
      const pack = JSON.parse(readFileSync(`${dir}/model-pack.json`, 'utf8')) as { units: Record<string, PackFileEntry> };
      const r = (report[game] = { units: 0, read: 0, noFile: [] as string[], problems: {} as Record<string, string[]> });
      for (const [id, e] of Object.entries(pack.units)) {
        r.units++;
        if (!packEntryServable(e) || !existsSync(`${dir}/${e.file}`)) {
          r.noFile.push(id);
          continue;
        }
        const problem = readProblem(new Uint8Array(readFileSync(`${dir}/${e.file}`)));
        if (problem) (r.problems[problem] ??= []).push(id);
        else r.read++;
      }
      save();
    }
    const bad = Object.entries(report).flatMap(([g, r]) => Object.entries(r.problems).map(([p, ids]) => `${g}: ${p}: ${ids.length} (${ids.slice(0, 5).join(', ')})`));
    expect(bad).toEqual([]);
  });
});
