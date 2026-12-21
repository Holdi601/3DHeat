/**
 * Packs the shapes the World map draws countries from (src/assets/globe/*.bin,
 * read by src/globe/regions.ts), out of Natural Earth's GeoJSON (public
 * domain, https://www.naturalearthdata.com/about/terms-of-use/).
 *
 *   node tools/build-globe-shapes.mjs <folder with the ne_*.geojson files>
 *
 * The files come from https://github.com/nvkelso/natural-earth-vector (tag
 * v5.1.2, folder geojson): ne_50m_admin_0_countries, ne_10m_admin_0_countries,
 * ne_10m_admin_1_states_provinces (thinned first with mapshaper so that
 * neighbours keep one shared border:
 *   npx mapshaper ne_10m_admin_1_states_provinces.geojson -simplify 25% keep-shapes -o provinces.geojson)
 * and ne_10m_populated_places_simple.
 *
 * A pack is a 4-byte length, that many bytes of JSON (the regions: name,
 * codes, where the label goes) and the rings: for each region the number of
 * polygons, per polygon the number of rings, per ring the number of points
 * and the points as zigzag varint steps of `q` degrees. All of it deflated.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateRawSync, constants } from 'node:zlib';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node tools/build-globe-shapes.mjs <folder>');
  process.exit(2);
}
const out = new URL('../src/assets/globe/', import.meta.url);
const read = (f) => JSON.parse(readFileSync(join(dir, f), 'utf8')).features;
const clean = (v) => (v === undefined || v === null || v === '-99' || v === -99 || v === '' ? undefined : v);

/** Codes a small dependency carries that belong to its country: only the country answers to them in a table. */
const NOT_THE_COUNTRY = new Set(['BRI', 'IOA', 'CSI', 'CLP', 'ATC', 'KAB']);

function pack(file, features, q, describe) {
  const bytes = [];
  const varint = (v) => {
    while (v > 127) {
      bytes.push((v & 127) | 128);
      v = Math.floor(v / 128);
    }
    bytes.push(v);
  };
  const zigzag = (v) => varint(v < 0 ? -2 * v - 1 : 2 * v);
  const regions = [];
  let points = 0;
  for (const f of features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)
      .map((rings) =>
        rings
          .map((ring) => {
            const r = [];
            for (const [lon, lat] of ring) {
              const x = Math.round(lon / q);
              const y = Math.round(lat / q);
              if (!r.length || r[r.length - 1][0] !== x || r[r.length - 1][1] !== y) r.push([x, y]);
            }
            while (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
            return r;
          })
          .filter((r, i) => r.length >= 3 || i === 0),
      )
      .filter((rings) => rings[0].length >= 3);
    if (!polys.length) continue;
    regions.push(describe(f.properties));
    varint(polys.length);
    for (const rings of polys) {
      varint(rings.length);
      for (const r of rings) {
        varint(r.length);
        let px = 0;
        let py = 0;
        for (const [x, y] of r) {
          zigzag(x - px);
          zigzag(y - py);
          px = x;
          py = y;
          points++;
        }
      }
    }
  }
  write(file, { v: 1, q, source: 'Natural Earth 5.1.2', regions }, Uint8Array.from(bytes));
  console.log(`  ${regions.length} regions, ${points} points`);
}

function write(file, header, body) {
  const head = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  const z = deflateRawSync(Buffer.concat([len, head, body]), { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY });
  writeFileSync(new URL(file, out), z);
  console.log(`${file}: ${(z.length / 1024).toFixed(0)} KB`);
}

const round = (v) => Math.round(v * 100) / 100;
const country = (p) => ({
  id: p.ADM0_A3,
  a2: NOT_THE_COUNTRY.has(p.ADM0_A3) ? undefined : clean(p.ISO_A2_EH),
  a3: NOT_THE_COUNTRY.has(p.ADM0_A3) ? undefined : (clean(p.ISO_A3_EH) ?? p.ADM0_A3),
  n3: NOT_THE_COUNTRY.has(p.ADM0_A3) ? undefined : clean(p.ISO_N3_EH ?? p.ISO_N3),
  name: p.NAME_EN,
  long: p.NAME_LONG !== p.NAME_EN ? p.NAME_LONG : undefined,
  part: p.CONTINENT,
  at: [round(p.LABEL_X), round(p.LABEL_Y)],
});
pack('countries-50m.bin', read('ne_50m_admin_0_countries.geojson'), 0.001, country);
pack('countries-10m.bin', read('ne_10m_admin_0_countries.geojson'), 0.0001, country);
pack('provinces-10m.bin', read('provinces.geojson'), 0.001, (p) => ({
  id: p.adm1_code,
  code: clean(p.iso_3166_2),
  name: p.name_en || p.name || p.adm1_code,
  own: p.name && p.name !== p.name_en ? p.name : undefined,
  of: p.adm0_a3,
  at: [round(p.longitude), round(p.latitude)],
}));
const places = read('ne_10m_populated_places_simple.geojson').map((f) => f.properties);
places.sort((a, b) => b.pop_max - a.pop_max);
write(
  'places.bin',
  {
    v: 1,
    source: 'Natural Earth 5.1.2',
    // name, latitude, longitude, country, people (largest estimate, at least 0), capital
    places: places.map((p) => [p.name, round(p.latitude * 10) / 10, round(p.longitude * 10) / 10, p.adm0_a3, Math.max(0, p.pop_max), p.adm0cap ? 1 : 0]),
  },
  new Uint8Array(0),
);
