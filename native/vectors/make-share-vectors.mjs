/**
 * Test vectors for sharing packs body by body (`native/vectors/share`): a made-up car file of three cars and a made-up
 * figure pack of three figures. The session server takes the bodies a session needs out of them (`pieces.rs`; its test
 * writes `share/pieces` with `HEAT3D_WRITE_VECTORS=1` and is held to it), and the page puts them together again
 * (`src/session/packPieces.test.ts`): every body that was shared must come out as it is in the whole pack.
 *
 *   node native/vectors/make-share-vectors.mjs
 *   HEAT3D_WRITE_VECTORS=1 cargo test -p heat3d-session pieces
 *
 * Everything in them is made up here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syntheticCarFile } from '../../tools/synthetic-cars.mjs';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'share');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'cars.h3dcars'), syntheticCarFile(3, 'synthetic', 9000));

/** A box of `l` x `h` x `w` metres, packed as the packer does. */
function box(l, h, w, more = {}) {
  const p = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v) => v * 65535);
  const t = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  const lod = Buffer.from(new Uint16Array([1, 8, 12, ...p, ...t]).buffer).toString('base64');
  return { anchor: 'ground', box: [-l / 2, 0, -w / 2, l / 2, h, w / 2], parts: [{ name: 'hull', pivot: [0, 0, 0] }], lods: [lod, lod, lod], ...more };
}
const pack = {
  version: 1,
  figures: {
    'tiger-i-e': box(6.316, 3, 3.705, { crease: 32.5 }),
    'tiger-i-e@synth one': box(5.1, 2.4, 2.9, { gear: { top: 0.9, inner: 1.1 } }),
    't-72b3': box(6.67, 2.226, 3.46, { bounds: [-3.3, 0, -1.7, 3.3, 2.2, 1.7] }),
  },
  units: { synth_tank_one: 'tiger-i-e@synth one', synth_tank_two: 't-72b3' },
};
fs.writeFileSync(path.join(out, 'figures.json'), JSON.stringify(pack));
