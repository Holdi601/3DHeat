/** A CSV saved by Excel in another language opens like any other (2026-12-31: `12,5` was no number and "Müller" was gone). */

import { describe, expect, it } from 'vitest';
import { readLaps } from '../race/adapters';
import { autoMap } from './automap';
import { previewCsv } from './csv';
import { csvQuirks, decimalComma, plainCsv, tableText } from './csvPlain';
import { ingestCsv } from './ingest';

const cp1252 = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const utf16 = (s: string, le = true, mark = true) => {
  const b = new Uint8Array((s.length + (mark ? 1 : 0)) * 2);
  const v = new DataView(b.buffer);
  if (mark) v.setUint16(0, 0xfeff, le);
  [...s].forEach((c, i) => v.setUint16((i + (mark ? 1 : 0)) * 2, c.charCodeAt(0), le));
  return b;
};
const file = (data: BlobPart, name = 'export.csv') => new File([data], name);

const PLAIN = 'zeit;x;y;Höhe;Spieler\n0;1.5;-2.25;10;Müller\n0.5;1234.5;3;-0.125;"Meier; Jan"\n1;1e3;4;5;Müller\n';
const GERMAN = 'zeit;x;y;Höhe;Spieler\r\n0;1,5;-2,25;10;Müller\r\n0,5;1.234,5;3;-0,125;"Meier; Jan"\r\n1;1e3;4;5;Müller\r\n';

describe('a table from a spreadsheet in another language', () => {
  it.each([
    ['UTF-8', new TextEncoder().encode(GERMAN)],
    ['UTF-8 with a mark', new TextEncoder().encode(`\uFEFF${GERMAN}`)],
    ['the old character set', cp1252(GERMAN)],
    ['UTF-16', utf16(GERMAN)],
    ['UTF-16, the other way round', utf16(GERMAN, false)],
    ['UTF-16 without a mark', utf16(GERMAN, true, false)],
    ['with sep=; above the names', new TextEncoder().encode(`sep=;\r\n${GERMAN}`)],
  ])('%s: the same columns, numbers and names', async (_, bytes) => {
    const p = await previewCsv(file(bytes));
    expect(p.columns).toEqual(['zeit', 'x', 'y', 'Höhe', 'Spieler']);
    expect(p.delimiter).toBe(';');
    expect(p.numeric).toEqual([true, true, true, true, false]);
    expect((await tableText(file(bytes))).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')).toBe(PLAIN);
  });

  it('loads with the values of the plain file', async () => {
    const load = async (bytes: BlobPart) => {
      const f = file(bytes);
      const p = await previewCsv(f);
      const mapping = { ...autoMap(p), delimiter: p.delimiter };
      expect([mapping.x, mapping.y, mapping.z, mapping.time, mapping.personId]).toEqual(['x', 'y', 'Höhe', 'zeit', 'Spieler']);
      const b = await ingestCsv(f, mapping, p.columns, () => undefined);
      return JSON.stringify([b.rows, [...b.px], [...b.py], [...b.pz], b]);
    };
    const plain = await load(PLAIN);
    expect(plain).toContain('1234.5');
    expect(await load(utf16(GERMAN))).toBe(plain);
    expect(await load(cp1252(GERMAN))).toBe(plain);
  });

  it('a big one is rewritten line by line, without cutting a number', async () => {
    const rows = Array.from({ length: 40_000 }, (_, i) => `${i},25;Müller ${i};${i},5`);
    const f = await plainCsv(file(utf16(`x;name;y\r\n${rows.join('\r\n')}`)));
    const got = (await f.text()).split('\r\n');
    expect(got).toHaveLength(40_001);
    expect(got.slice(1).every((l, i) => l === `${i}.25;Müller ${i};${i}.5`)).toBe(true);
  });

  it('a lap table too', async () => {
    const lap = 'Zeit;x;z;Geschwindigkeit\r\n0;0,5;0;10,5\r\n0,1;1,5;0;10,5\r\n0,2;2,5;0;11,25\r\n';
    const [l] = readLaps(await tableText(file(cp1252(lap), 'runde.csv')), 'runde.csv');
    expect([...l.channels.x]).toEqual([0.5, 1.5, 2.5]);
    expect(l.channels.speed[2]).toBeCloseTo(11.25);
  });
});

describe('a plain table', () => {
  it('is left alone', async () => {
    for (const t of ['x,y,name\n1.5,2,a\n3,4,"b, c"\n', 'x\ty\n1\t2\n', 'x;y;note\n1.5;2;1,5\n', PLAIN.replace('ö', 'oe'), '']) {
      const f = file(t);
      expect(await csvQuirks(f)).toBe(null);
      expect(await plainCsv(f)).toBe(f);
    }
  });

  it('a thousand with a comma is no decimal', () => {
    expect(decimalComma(['a\t1,234', 'b\t12,500'], '\t')).toBe(false);
    expect(decimalComma(['a\t1,234', 'b\t12,5'], '\t')).toBe(true);
    // Two whole numbers side by side are no number with a comma, a quoted one is.
    expect(decimalComma(['1,5,3'], ',')).toBe(false);
    expect(decimalComma(['"1,5","2,25"'], ',')).toBe(true);
  });

  it('quoted numbers between commas', async () => {
    expect(await tableText(file('x,y,n\n"1,5","-2,25",7\n"3,5",4,8\n'))).toBe('x,y,n\n"1.5","-2.25",7\n"3.5",4,8\n');
  });
});
