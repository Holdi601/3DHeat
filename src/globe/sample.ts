/** The population sample shipped with the app (tools/build-globe-population.mjs). */

import { cellPlaces, type Places } from './places';
import { packHeader } from './regions';

export function decodePopulation(b: Uint8Array): Places {
  const { head, at } = packHeader<{ order: number; rows: number; sourceCells: number; column: string; ids: string[]; source: string }>(b);
  let p = at;
  const n = head.rows;
  const varint = () => {
    let v = 0;
    let m = 1;
    for (;;) {
      const x = b[p++];
      v += (x & 127) * m;
      if (x < 128) return v;
      m *= 128;
    }
  };
  const cell = new Float64Array(n);
  const country = new Int16Array(n);
  const sum = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) cell[i] = k += varint();
  for (let i = 0; i < n; i++) country[i] = varint() - 1;
  for (let i = 0; i < n; i++) sum[i] = varint();
  const out = cellPlaces(head.order, { cell, country, sum }, 'Population 2025', head.column, head.ids);
  out.sourceCells = head.sourceCells;
  out.credit = { text: '© European Union, GHSL GHS-POP R2023A (CC BY 4.0), added into 13 km cells', href: 'https://human-settlement.emergency.copernicus.eu/ghs_pop2023.php' };
  return out;
}
