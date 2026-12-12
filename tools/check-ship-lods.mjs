/**
 * Ships at the finest detail their game has (FB12-M8): every ship in a model pack must carry the
 * game's most detailed level as its first build (`tris[0]`), the one the viewer draws up close
 * (`figures/meshfig.ts` buildMeshFigure, `fine` of a full-detail model).
 *
 * - a pack with `gameLods` (the levels the game file had): `tris[0]` within 10 % of the finest of them
 *   (pieces the pack leaves out on purpose, such as damaged-state ones, account for the rest);
 * - a pack with `sourceLods` (which game level each build came from): the first build is level 0.
 *
 * Fails (exit 1) on any ship that is not, and lists them. The packs are local and are not part of the repo.
 *
 *   node tools/check-ship-lods.mjs <model-pack.json> [...]
 */

import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) {
  console.log('give one or more model-pack.json files');
  process.exit(2);
}
let failed = 0;
for (const file of files) {
  const pack = JSON.parse(readFileSync(file, 'utf8'));
  const ships = Object.values(pack.units ?? {}).filter((u) => u.kind === 'ship' || u.domain === 'sea');
  const bad = [];
  for (const s of ships) {
    const first = s.tris?.[0] ?? 0;
    if (Array.isArray(s.gameLods) && s.gameLods.length) {
      const finest = Math.max(...s.gameLods);
      if (first < 0.9 * finest) bad.push(`${s.name}: ${first} of ${finest} triangles`);
    } else if (Array.isArray(s.sourceLods) && s.sourceLods.length) {
      if (s.sourceLods[0] !== 0) bad.push(`${s.name}: first build from game level ${s.sourceLods[0]}`);
    } else bad.push(`${s.name}: no record of the game's levels`);
  }
  const ok = ships.length > 0 && bad.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${pack.game ?? file}: ${ships.length} ships, ${bad.length} not at the game's finest level`);
  for (const b of bad.slice(0, 20)) console.log(`  ${b}`);
}
process.exit(failed ? 1 : 0);
