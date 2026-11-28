/**
 * Test vector for team sides on the core's loads (`native/vectors/teamsides`): one synthetic Parquet
 * table of matches on one made-up map, with the converters' `mapSide` / `mapSideFrom` columns
 * (docs/map-side.md) in some of them. The web app lines the teams up
 * (`src/data/native/teamSideVectors.test.ts`, which writes `teamsides/expected.json` with
 * `UPDATE_VECTORS=1`), and the native core is held to it
 * (`native/crates/core/tests/teamside_vectors.rs`): the chunks it packs by the page's team map, the
 * `teamRaw` and `mapSide` filter columns and a heat tile pyramid split by the page's side table.
 *
 *   node native/vectors/make-teamside-vectors.mjs
 *
 * World axes: Y up, so the world's z is the file's `z`; north is -z. Parts:
 *
 *   m0  alpha starts north-west, bravo south-east; mapSide by spawn (bravo 1); a third team, gamma (0)
 *   m1  the spawns swapped: alpha south-east; mapSide by spawn (alpha 1)
 *   m2  as m0, but no side columns (null): the viewer's own rule, the map's line over all its matches:
 *       a diagonal is held north, so the south-east team is side 1 (the rule before 716c19d6 said west)
 *   m3  as m0, but sides declared against the spawns (alpha 1)
 *   m4  two rounds, the teams change ends at half time; mapSide by spawn, round by round
 *
 * Everything in it is made up here.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ParquetWriter, fileWriter } from 'hyparquet-writer';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'teamsides');
fs.mkdirSync(out, { recursive: true });

let seed = 7;
const rnd = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const NW = [-400, -400];
const SE = [400, 400];
const UNITS = 4;
const SAMPLES = 12;
/** match, rounds: [alpha's start, alpha's mapSide, bravo's mapSide, mapSideFrom] each. */
const parts = [
  ['m0', [[NW, 2, 1, 'spawn']], true],
  ['m1', [[SE, 1, 2, 'spawn']], false],
  ['m2', [[NW, null, null, null]], false],
  ['m3', [[NW, 1, 2, 'declared']], false],
  ['m4', [[NW, 2, 1, 'spawn'], [SE, 1, 2, 'spawn']], false],
];

const cols = { x: [], y: [], z: [], time: [], player: [], team: [], match: [], round: [], mapSide: [], mapSideFrom: [] };
const row = (x, z, t, player, team, match, round, side, from) => {
  cols.x.push(Math.fround(x));
  cols.y.push(0);
  cols.z.push(Math.fround(z));
  cols.time.push(t);
  cols.player.push(player);
  cols.team.push(team);
  cols.match.push(match);
  cols.round.push(round);
  cols.mapSide.push(side);
  cols.mapSideFrom.push(from);
};
parts.forEach(([m, rounds, third], k) => {
  const session = `synth_ridge_2026-01-0${k + 1}_12-00-00_server`;
  rounds.forEach(([alphaAt, alphaSide, bravoSide, from], r) => {
    const t0 = r * 100;
    for (const [team, start, side] of [['alpha', alphaAt, alphaSide], ['bravo', alphaAt === NW ? SE : NW, bravoSide]])
      for (let u = 0; u < UNITS; u++) {
        const [x0, z0] = [start[0] + (rnd() - 0.5) * 100, start[1] + (rnd() - 0.5) * 100];
        // Out towards the middle and beyond, a little to the side.
        const [vx, vz] = [-Math.sign(start[0]) * (20 + 20 * rnd()), -Math.sign(start[1]) * (20 + 20 * rnd())];
        for (let s = 0; s < SAMPLES; s++) row(x0 + vx * s + 10 * Math.sin(s + u), z0 + vz * s, t0 + s, `${m}-${team}-${u}`, team, session, r + 1, side, from);
      }
    if (third) for (let s = 0; s < SAMPLES; s++) row(0, 600 - 10 * s, t0 + s, `${m}-gamma-0`, 'gamma', session, r + 1, 0, 'unknown');
  });
});

const kinds = {
  x: { type: 'FLOAT' },
  y: { type: 'FLOAT' },
  z: { type: 'FLOAT' },
  time: { type: 'DOUBLE' },
  round: { type: 'INT32' },
  mapSide: { type: 'INT32' },
};
const names = Object.keys(cols);
const w = new ParquetWriter({
  writer: fileWriter(path.join(out, 'sides.parquet')),
  schema: [
    { name: 'root', num_children: names.length },
    ...names.map((n) => ({ name: n, ...(kinds[n] ?? { type: 'BYTE_ARRAY', converted_type: 'UTF8' }), repetition_type: 'OPTIONAL' })),
  ],
  kvMetadata: [],
  statistics: true,
});
const rows = cols.x.length;
const group = 100;
for (let at = 0; at < rows; at += group) w.write({ columnData: names.map((n) => ({ name: n, data: cols[n].slice(at, at + group) })), rowGroupSize: group });
w.finish();
console.log(`teamsides/sides.parquet: ${rows} rows`);
