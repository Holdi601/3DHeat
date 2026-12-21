/**
 * Makes the World map's population sample (src/assets/globe/population.bin)
 * from the European Commission's GHS-POP raster (GHSL R2023A, 2025, 30 arc
 * seconds, latitude/longitude; CC BY 4.0, credit and changes stated in
 * docs/world-backdrop-sources.md).
 *
 *   node tools/build-globe-population.mjs <GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.tif>
 *
 * Every cell of the raster is added to one cell of the equal-area grid
 * (order 9, about 13 km), its people counted to the country it lies in; the
 * sums are rounded to whole people so that each country keeps its total.
 */
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { createServer } from 'vite';

const file = process.argv[2];
if (!file) {
  console.error('usage: node tools/build-globe-population.mjs <raster.tif>');
  process.exit(2);
}
const ORDER = 9;
const root = new URL('../', import.meta.url);
const server = await createServer({ configFile: false, root: decodeURIComponent(root.pathname.replace(/^\/(\w:)/, '$1')), server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
try {
  const { openTiff, bytesOf } = await server.ssrLoadModule('/src/globe/raster.ts');
  const { decodeRegions, inflateRaw, RegionIndex, COAST_REACH } = await server.ssrLoadModule('/src/globe/regions.ts');
  const { CellSink } = await server.ssrLoadModule('/src/globe/places.ts');
  const { cellOf } = await server.ssrLoadModule('/src/globe/cells.ts');
  const pack = readFileSync(new URL('src/assets/globe/countries-10m.bin', root));
  const set = decodeRegions(await inflateRaw(pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength)));
  const index = new RegionIndex(set);
  const r = await openTiff(bytesOf(await openAsBlob(file)));
  console.log(r.info.width, 'x', r.info.height, 'nodata', r.info.nodata);
  const sink = new CellSink(ORDER);
  const at = [0, 0];
  let sum = 0;
  let filled = 0;
  const t0 = Date.now();
  await r.read((y, rows, data) => {
    for (let j = 0; j < rows; j++) {
      for (let x = 0; x < r.info.width; x++) {
        const v = data[j * r.info.width + x];
        if (!(v > 0)) continue;
        r.info.place(x, y + j, at);
        sum += v;
        filled++;
        sink.add(cellOf(ORDER, at[0], at[1]), index.at(at[0], at[1], COAST_REACH), v);
      }
    }
  });
  const e = sink.entries();
  console.log(`${filled} raster cells with people, ${Math.round(sum)} people, ${e.cell.length} rows, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  // Whole people: what rounding loses in one row goes to the country's next, so every country keeps its total.
  const carry = new Map();
  const bytes = [];
  const varint = (v) => {
    while (v > 127) {
      bytes.push((v & 127) | 128);
      v = Math.floor(v / 128);
    }
    bytes.push(v);
  };
  // Three streams: key steps, countries (0 none; runs of the same), people.
  const keys = [];
  const who = [];
  const people = [];
  let last = 0;
  let kept = 0;
  for (let i = 0; i < e.cell.length; i++) {
    const c = e.country[i];
    const v = e.sum[i] + (carry.get(c) ?? 0);
    const n = Math.max(0, Math.round(v));
    carry.set(c, v - n);
    if (!n) continue;
    keys.push(e.cell[i] - last);
    last = e.cell[i];
    who.push(c + 1);
    people.push(n);
    kept += n;
  }
  for (const list of [keys, who, people]) for (const v of list) varint(v);
  const head = Buffer.from(
    JSON.stringify({
      v: 1,
      order: ORDER,
      rows: keys.length,
      sourceCells: filled,
      column: 'people',
      ids: set.regions.map((x) => x.id),
      source: 'European Commission, Joint Research Centre: GHS-POP R2023A, estimate for 2025',
    }),
  );
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  const z = deflateRawSync(Buffer.concat([len, head, Buffer.from(bytes)]), { level: 9, memLevel: 9 });
  writeFileSync(new URL('src/assets/globe/population.bin', root), z);
  console.log(`population.bin: ${(z.length / 1024).toFixed(0)} KB, ${keys.length} rows, ${kept} people`);
  const fin = set.regions.findIndex((x) => x.id === 'FIN');
  let f = 0;
  who.forEach((w, i) => (f += w === fin + 1 ? people[i] : 0));
  console.log('Finland', f);
} finally {
  await server.close();
}
