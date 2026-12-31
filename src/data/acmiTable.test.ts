import { describe, expect, it, vi } from 'vitest';
import { acmiPieces } from './acmi';
import { acmiTable, parseAcmi } from './acmiTable';
import { ingestAcmi, previewAcmi } from './ingestAcmi';
import { FewNumbers, NumbersBuilder, Words, WordsBuilder, inserted } from './words';
import type { ColumnMapping } from '../state/types';
import { DEFAULT_AXIS_MAPPING } from '../state/types';

const HEAD = ['FileType=text/acmi/tacview', 'FileVersion=2.2', '0,ReferenceLongitude=10', '0,ReferenceLatitude=50', '#0'];
const col = (t: ReturnType<typeof parseAcmi>, name: string) => t.data[t.columns.indexOf(name)];

describe('a Tacview recording read in pieces', () => {
  it('keeps the texts of a property that is a number only at first', () => {
    const t = parseAcmi([...HEAD, 'a1,T=0|0|100,Name=x,Fuel=210.50,IAS=1.50', '#1', 'a1,T=0|0|100', 'b1,T=0|0|0,Fuel=,IAS=', '#2', 'a1,T=0|0|100,Fuel=empty,IAS=2'].join('\n'));
    expect(col(t, 'Fuel')).toEqual(['210.50', '210.50', '', 'empty']);
    expect([...(col(t, 'IAS') as Float64Array)]).toEqual([1.5, 1.5, NaN, 2]);
    expect(t.columns.filter((c) => c === 'Fuel')).toHaveLength(1);
  });

  it('gives rows before a property first came none of it, and a removed id back as a new object', () => {
    const t = parseAcmi([...HEAD, 'a1,T=0|0|100,Name=x,Color=Red', 'a1,T=0|0|101,AOA=5,Label=hi', '-a1', 'a1,T=0|0|102,Name=y'].join('\n'));
    expect([...(col(t, 'AOA') as Float64Array)]).toEqual([NaN, 5, 5, NaN]);
    expect(col(t, 'Label')).toEqual(['', 'hi', 'hi', '']);
    expect(col(t, 'Object')).toEqual(['(x) #a1', '(x) #a1', '(x) #a1', '(y) #a1']);
    // The colour stands in for a coalition; the side is declared by it.
    expect(col(t, 'Coalition')).toEqual(['Red', 'Red', 'Red', '']);
    expect([...(col(t, 'mapSide') as Float64Array)]).toEqual([2, 2, 2, 0]);
    expect(col(t, 'mapSideFrom')).toEqual(['declared', 'declared', 'declared', 'unknown']);
  });

  it('puts every row on the reference point the recording ends with', () => {
    const t = parseAcmi(['FileType=text/acmi/tacview', '#0', 'a1,T=1|2|100', '0,ReferenceLongitude=10', '0,ReferenceLatitude=50', '#1', 'a1,T=1|2|100'].join('\n'));
    expect([...(col(t, 'Longitude') as Float64Array)]).toEqual([11, 11]);
    expect([...(col(t, 'Latitude') as Float64Array)]).toEqual([52, 52]);
  });

  it('is the same however the text is cut, and holds its texts once', async () => {
    const lines = [...HEAD];
    for (let i = 0; i < 400; i++) lines.push(`#${i}`, `${(16 + (i % 7)).toString(16)},T=0.${i}|0.1|${i},Name=Jäger ${i % 7} — Übung,IAS=${i}`);
    const text = lines.join('\r\n');
    const whole = parseAcmi(text, 'r');
    const bytes = new TextEncoder().encode('\ufeff' + text);
    // Seven bytes at a time: inside letters of two and three bytes too.
    const t = await acmiTable(async function* () {
      const d = new TextDecoder();
      for (let i = 0; i < bytes.length; i += 7) yield d.decode(bytes.subarray(i, i + 7), { stream: true });
    }, 'r');
    expect(t.columns).toEqual(whole.columns);
    t.data.forEach((d, i) => expect(d instanceof Words ? d.all() : d).toEqual(whole.data[i]));
    expect((t.data[t.columns.indexOf('Name')] as Words).words).toHaveLength(7);
    expect((t.data[t.columns.indexOf('Name')] as Words).ids.BYTES_PER_ELEMENT).toBe(1);
  });

  it('is never in memory as one text, nor read twice for the preview and the load after it', async () => {
    const lines = [...HEAD];
    while (lines.length < 260_000) lines.push(`#${lines.length}`, `a1,T=0.1|0.2|${lines.length % 900},IAS=2,Label=${'long words '.repeat(5)}`);
    const file = new File([lines.join('\n')], 'long.acmi', { lastModified: 5 });
    let most = 0;
    let read = 0;
    const slice = Blob.prototype.slice;
    const spy = vi.spyOn(Blob.prototype, 'slice').mockImplementation(function (this: Blob, a?: number, b?: number, c?: string) {
      const out = slice.call(this, a, b, c);
      most = Math.max(most, out.size);
      read += out.size;
      return out;
    });
    try {
      const p = await previewAcmi(file);
      expect(p.rowCount).toBeGreaterThan(100_000);
      expect(most).toBeLessThan(file.size / 1.5);
      const once = read;
      const mapping: ColumnMapping = {
        x: 'X', y: 'Y', z: 'Altitude', lookMode: 'none', yaw: null, pitch: null, dirX: null, dirY: null, dirZ: null,
        angleUnit: 'degrees', personId: 'Object', teamId: null, sessionId: null, time: 'Time', timeUnit: 'seconds',
        extra: ['Name', 'IAS'], extraNumeric: {}, delimiter: ',', axes: { ...DEFAULT_AXIS_MAPPING },
      };
      // The load gets another object of the same file, as a message to a worker makes one.
      const again = () => new File([file], file.name, { lastModified: file.lastModified });
      const b = await ingestAcmi(again(), mapping, () => {});
      expect(b.rows).toBe(p.rowCount);
      expect(b.personLabels).toEqual(['#a1']);
      expect(read).toBe(once);
      // Let go of with that load.
      await ingestAcmi(again(), mapping, () => {});
      expect(read).toBeGreaterThan(once);
    } finally {
      spy.mockRestore();
    }
  });

  it('unzips a stored recording and says what is wrong with a broken zip', async () => {
    const body = new TextEncoder().encode('hello');
    const z = new Uint8Array(30 + 5 + 46 + 22);
    const dv = new DataView(z.buffer);
    dv.setUint32(0, 0x04034b50, true);
    z.set(body, 30);
    dv.setUint32(35, 0x02014b50, true);
    dv.setUint32(35 + 20, 5, true);
    dv.setUint32(35 + 24, 5, true);
    dv.setUint32(81, 0x06054b50, true);
    dv.setUint32(81 + 16, 35, true);
    let text = '';
    for await (const p of acmiPieces(new Blob([z]))) text += p;
    expect(text).toBe('hello');
    await expect(acmiPieces(new Blob([z.slice(0, 60)])).next()).rejects.toThrow(/end of central directory/);
    dv.setUint16(35 + 10, 99, true);
    await expect(acmiPieces(new Blob([z])).next()).rejects.toThrow(/method 99/);
  });
});

describe('columns built a row at a time', () => {
  it('numbers texts in as few bytes as they need, whenever more come', () => {
    for (const many of [200, 300, 70_000]) {
      const b = new WordsBuilder(3);
      for (let i = 0; i < 140_000; i++) b.push(b.id(`w${i % many}`));
      const w = b.finish();
      expect(w.length).toBe(140_003);
      expect(w.ids.BYTES_PER_ELEMENT).toBe(many < 256 ? 1 : many < 65_536 ? 2 : 4);
      expect([w.at(0), w.at(2), w.at(3), w.at(3 + many), w.at(140_002)]).toEqual(['', '', 'w0', 'w0', `w${139_999 % many}`]);
      expect(w.at(3 + many - 1)).toBe(`w${many - 1}`);
    }
  });

  it('hands ids over in the order the texts first come', () => {
    expect(new Words(new Uint8Array([2, 2, 0, 3]), ['a', 'unused', 'c', 'd']).inOrder()).toEqual({ ids: new Uint32Array([0, 0, 1, 2]), labels: ['c', 'a', 'd'] });
  });

  it('puts rows in where they belong, wider numbers when the new texts need them', () => {
    expect([...inserted(Float64Array.of(1, 2, 3), new Float64Array(7), Uint32Array.of(0, 2, 2, 3), [9, 8, 7, 6])]).toEqual([9, 1, 2, 8, 7, 3, 6]);
    const words = Array.from({ length: 256 }, (_, i) => `w${i}`);
    const full = new Words(Uint8Array.of(0, 255), words);
    const known = full.inserted(Uint32Array.of(1), ['w7']);
    expect([known.ids.BYTES_PER_ELEMENT, known.all()]).toEqual([1, ['w0', 'w7', 'w255']]);
    const more = full.inserted(Uint32Array.of(0, 2), ['new', 'new']);
    expect([more.ids.BYTES_PER_ELEMENT, more.all()]).toEqual([2, ['new', 'w0', 'w255', 'new']]);
    expect(words).toHaveLength(256);
  });

  it('keeps a column hardly any row has at the size of those rows', () => {
    const few = new FewNumbers(5, Uint32Array.of(1, 4), Float64Array.of(2.5, 3));
    expect([0, 1, 2, 3, 4].map((i) => few.at(i))).toEqual([NaN, 2.5, NaN, NaN, 3]);
    expect([...few.all()]).toEqual([NaN, 2.5, NaN, NaN, 3]);
    expect(Words.few(4, Uint32Array.of(1, 3), ['a', '']).all()).toEqual(['', 'a', '', '']);
  });

  it('puts numbers together with none before the column began', () => {
    const b = new NumbersBuilder(2);
    for (let i = 0; i < 70_000; i++) b.push(i);
    const n = b.finish();
    expect(n.length).toBe(70_002);
    expect([n[0], n[1], n[2], n[70_001]]).toEqual([NaN, NaN, 0, 69_999]);
  });
});
