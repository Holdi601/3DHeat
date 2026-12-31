import { describe, expect, it } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { acmiHints, acmiPieces, tangentPlane, ACMI_FIXED_COLUMNS } from './acmi';
import { parseAcmi } from './acmiTable';
import { ingestAcmi } from './ingestAcmi';
import { applyHints, type MappingHints } from './automap';
import type { ColumnMapping } from '../state/types';
import { DEFAULT_AXIS_MAPPING } from '../state/types';

// A recording of our own: two aircraft and a missile, in every T= shape.
const RECORDING = [
  'FileType=text/acmi/tacview',
  'FileVersion=2.2',
  '0,ReferenceTime=2026-11-07T10:00:00Z',
  '0,ReferenceLongitude=42',
  '0,ReferenceLatitude=43',
  '0,Title=Test\\, sortie',
  '#0',
  'a01,T=0.1|0.2|3000|0|5|90,Type=Air+FixedWing,Name=F-16C,Pilot=Viper 1,Coalition=Allies,IAS=210.5',
  'b02,T=0.15|0.25|2000,Type=Air+Rotorcraft,Name=Mi-24P,Coalition=Enemies',
  '#1.5',
  'a01,T=0.11||3100',
  'b02,T=|0.26|',
  '#2',
  'c03,T=0.11|0.2|3050|0|0|85,Type=Weapon+Missile,Name=AIM-9M,Parent=a01,Coalition=Allies',
  '0,Event=Destroyed|b02|',
  '#2.5',
  '-b02',
  'b02,T=0.2|0.2|0,Name=Wreck\\',
  ' part two',
].join('\n');

describe('ACMI', () => {
  const t = parseAcmi(RECORDING, 'file');

  it('reads every sample, with unchanged fields carried over', () => {
    const name = t.data[t.columns.indexOf('Name')] as string[];
    const alt = t.data[t.columns.indexOf('Altitude')] as Float64Array;
    const lat = t.data[t.columns.indexOf('Latitude')] as Float64Array;
    // a01 twice, b02 twice, the event and its removal, c03 once, the new b02 once.
    expect(t.rows).toBe(8);
    expect(t.title).toBe('Test, sortie');
    const second = name.indexOf('F-16C', 1);
    expect(alt[second]).toBe(3100);
    // b02 at 1.5 s kept its longitude and altitude, changed its latitude.
    const b = name.indexOf('Mi-24P', name.indexOf('Mi-24P') + 1);
    expect(lat[b]).toBeCloseTo(43.26, 10);
    expect(alt[b]).toBe(2000);
  });

  it('places events at the object and keeps a removed id apart from its successor', () => {
    const ev = t.data[t.columns.indexOf('Event')] as string[];
    const obj = t.data[t.columns.indexOf('Object')] as string[];
    const i = ev.indexOf('Destroyed');
    expect(i).toBeGreaterThan(0);
    expect(obj[i]).toContain('Mi-24P');
    const last = (t.data[t.columns.indexOf('Name')] as string[])[t.rows - 1];
    expect(last).toBe('Wreck\n part two');
  });

  it('keeps time against the reference and reads headings', () => {
    const time = t.data[t.columns.indexOf('Time')] as Float64Array;
    const head = t.data[t.columns.indexOf('Heading')] as Float64Array;
    expect(time[0]).toBe(Date.parse('2026-11-07T10:00:00Z') / 1000);
    expect(time[t.rows - 1] - time[0]).toBe(2.5);
    expect(head[0]).toBe(90);
    // The numeric properties, then the text ones, then each row's map side (declared by its colour).
    expect(t.columns.slice(ACMI_FIXED_COLUMNS)).toEqual(['IAS', 'Parent', 'mapSide', 'mapSideFrom']);
    const side = t.data[t.columns.indexOf('mapSide')] as Float64Array;
    const colour = t.data[t.columns.indexOf('Color')] as string[];
    for (let i = 0; i < t.rows; i++) expect(side[i]).toBe(colour[i] === 'Blue' ? 1 : colour[i] === 'Red' ? 2 : 0);
  });

  it('keeps every event, every removal, the recording\'s own properties and every text property', () => {
    const rec = parseAcmi(
      [
        'FileType=text/acmi/tacview',
        '0,ReferenceLongitude=10',
        '0,ReferenceLatitude=50',
        '0,DataSource=Test sim,Author=Someone',
        '#0',
        '1,T=0.1|0.1|1000,Name=A,CallSign=Uzi 1,Health=1',
        '2,T=0.2|0.1|1000,Name=B,Health=dead',
        '#1',
        '0,Event=Bookmark|Merge',
        '0,Event=Message|1|2|Fox 2',
        '0,Comments=after the merge',
        '-2',
      ].join('\n'),
    );
    const col = (c: string) => rec.data[rec.columns.indexOf(c)] as string[];
    const ev = col('Event');
    const bookmark = ev.indexOf('Bookmark: Merge');
    expect(col('Object')[bookmark]).toBe('(recording)');
    expect((rec.data[rec.columns.indexOf('X')] as Float64Array)[bookmark]).toBe(0);
    const message = ev.indexOf('Message: Fox 2');
    expect(col('Object')[message]).toContain('#1');
    expect(col('EventObjects')[message]).toBe('1 2');
    const removed = ev.indexOf('Removed');
    expect(col('Object')[removed]).toContain('#2');
    expect(JSON.parse(col('RecordingInfo')[removed])).toEqual({ FileType: 'text/acmi/tacview', DataSource: 'Test sim', Author: 'Someone', Comments: 'after the merge' });
    expect(rec.globals.Comments).toBe('after the merge');
    expect(col('CallSign')[0]).toBe('Uzi 1');
    // A property with a value that is not a number is text throughout.
    expect(col('Health')).toContain('dead');
    expect(rec.numeric[rec.columns.indexOf('Health')]).toBe(false);
  });

  it('projects lat/lon onto true metres round the reference', () => {
    const p = tangentPlane(43, 42);
    const [e, n] = p(44, 42);
    expect(n).toBeGreaterThan(111000);
    expect(n).toBeLessThan(111300);
    expect(Math.abs(e)).toBeLessThan(1);
    const [e2] = p(43, 43);
    // A degree of longitude at 43 degrees north, about 81.5 km.
    expect(e2).toBeGreaterThan(81000);
    expect(e2).toBeLessThan(82000);
  });

  it('keeps the flat-world U/V as columns and positions from latitude and longitude', () => {
    const flat = parseAcmi(['FileType=text/acmi/tacview', '#0', '1,T=0|0|100|5000|-2000,Name=x', '#1', '1,T=0|0.001|100|5100|-2000'].join('\n'));
    expect(flat.flatWorld).toBe(true);
    expect((flat.data[flat.columns.indexOf('U')] as Float64Array)[1]).toBe(5100);
    // A thousandth of a degree north is about 111 m.
    expect((flat.data[flat.columns.indexOf('Y')] as Float64Array)[1]).toBeCloseTo(110.6, 0);
  });

  it('opens a zipped recording', async () => {
    const body = Buffer.from(RECORDING, 'utf-8');
    const comp = deflateRawSync(body);
    const name = Buffer.from('rec.txt.acmi');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0, 42);
    const cdOffset = local.length + name.length + comp.length;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(cdOffset, 16);
    const zip = Buffer.concat([local, name, comp, central, name, end]);
    let text = '';
    for await (const p of acmiPieces(new Blob([zip]))) text += p;
    expect(text).toBe(RECORDING);
  });

  it('loads into a block by its own hints, north-up with headings as yaw', async () => {
    const file = new File([RECORDING], 'sortie.txt.acmi');
    const t2 = parseAcmi(RECORDING);
    const base: ColumnMapping = {
      x: null, y: null, z: null, lookMode: 'none', yaw: null, pitch: null, dirX: null, dirY: null, dirZ: null,
      angleUnit: 'radians', personId: null, teamId: null, sessionId: null, time: null, timeUnit: 'seconds',
      extra: [], extraNumeric: {}, delimiter: ',', axes: { ...DEFAULT_AXIS_MAPPING },
    };
    const mapping = applyHints(base, acmiHints(t2) as MappingHints, t2.columns, t2.numeric);
    const block = await ingestAcmi(file, mapping, () => {});
    expect(block.rows).toBe(8);
    expect(block.personLabels.length).toBe(4);
    expect(block.teamLabels).toContain('Allies');
    expect(block.timeIsAbsolute).toBe(true);
    // Altitude is world up; north is world -z.
    expect(block.py[0]).toBe(3000);
    expect(block.pz[0]).toBeLessThan(0);
    expect(block.yaw![0]).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe('ACMI, nothing left out', () => {
  const t = parseAcmi(
    [
      'FileType=text/acmi/tacview',
      'FileVersion=2.2',
      '0,ReferenceLongitude=10',
      '0,ReferenceLatitude=50',
      '// a note in the file',
      '#0',
      'a01,T=0.1|0.2|3000|0|5|90|100|200|91,Name=F-16C',
      'b02,T=0.1|0.2|3000,Name=Su-27',
      'f0f,Type=Navaid+Static,Name=Beacon',
      'a01,FuelWeight=2000',
    ].join('\n'),
    'file',
  );
  const event = t.data[t.columns.indexOf('Event')] as string[];

  it('keeps the header, comments and objects that never got a position', () => {
    expect(t.globals.FileVersion).toBe('2.2');
    expect(event).toContain('Comment: a note in the file');
    const name = t.data[t.columns.indexOf('Name')] as string[];
    expect(name[event.indexOf('Unplaced')]).toBe('Beacon');
  });

  it('keeps U and V when only some rows have them', () => {
    expect(t.flatWorld).toBe(false);
    const u = t.data[t.columns.indexOf('U')] as Float64Array;
    expect(u[event.indexOf('')]).toBe(100);
  });

  it('counts every line kind, none lost', () => {
    expect(t.completeness.header.seen).toBe(2);
    expect(t.completeness.comment.decoded).toBe(1);
    expect(t.completeness.properties).toEqual({ seen: 2, decoded: 0, partial: 2, raw: 0, lost: 0 });
    expect(Object.values(t.completeness).every((c) => c.lost === 0)).toBe(true);
  });
});
