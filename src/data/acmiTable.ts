/**
 * A Tacview recording into the table the viewer loads (`acmi.ts` says which columns and rows): read as a stream, a
 * piece of text at a time (`acmiStream.ts`), each row straight into its columns. The text is never held as a whole:
 * as one string a recording past 512 MB could not be read at all, and with an object kept per row the 111 MB of 1.5
 * million positions took 2.6 GB.
 *
 * A property is a column of numbers until a value of it is none; then the recording is read again with that property
 * as text, so its values stay as they were written ("210.50", not 210.5).
 */

import { AcmiStreamReader, type AcmiStreamRow } from './acmiStream';
import { tangentPlane, type AcmiTable } from './acmi';
import { ownText } from './ownText';
import { NumbersBuilder, Words, WordsBuilder } from './words';

/** The text columns every table has, in `parseAcmi`'s order of columns; the properties behind the second five. */
const OWN_TEXT = ['Type', 'Name', 'Pilot', 'Group', 'Country', 'Color', 'Coalition'] as const;
/** Numeric properties that are columns of the table already. */
const FIXED_NUMBERS = new Set(['Heading', 'Altitude']);
/** Texts of the table itself, which a property of the same name does not make again. */
const TABLE_TEXT = new Set<string>(['Object', 'Event', 'EventObjects', 'RecordingInfo', ...OWN_TEXT]);

/** What an object's rows say now: its values by column, its texts with their number once a row has them. */
interface Now {
  numbers: number[];
  texts: string[];
  ids: number[];
  own: number[];
  label: number;
}

const NOBODY: ReadonlyMap<string, string> = new Map();

/** A recording read into columns; `again` is set when a property has to be read as text from the start. */
export class AcmiTableBuilder {
  readonly reader: AcmiStreamReader;
  private readonly now = new WeakMap<ReadonlyMap<string, string>, Now>();
  private n = 0;
  // Offsets from the reference point, which a later line may still set.
  private readonly lon = new NumbersBuilder();
  private readonly lat = new NumbersBuilder();
  private readonly alt = new NumbersBuilder();
  private readonly time = new NumbersBuilder();
  private readonly head = new NumbersBuilder();
  private readonly pitch = new NumbersBuilder();
  private readonly roll = new NumbersBuilder();
  private u: NumbersBuilder | null = null;
  private v: NumbersBuilder | null = null;
  private readonly object = new WordsBuilder();
  private readonly own = OWN_TEXT.map(() => new WordsBuilder());
  private readonly event = new WordsBuilder();
  private readonly eventObjects = new WordsBuilder();
  private readonly info = new WordsBuilder();
  private infoVersion = -1;
  private infoId = 0;
  private readonly numberAt = new Map<string, number>();
  private readonly numbers: NumbersBuilder[] = [];
  private readonly textAt = new Map<string, number>();
  private readonly texts: WordsBuilder[] = [];

  constructor(name: string, private readonly asText: ReadonlySet<string> = new Set()) {
    this.reader = new AcmiStreamReader((r) => this.row(r), name, (props, key, value) => this.set(props, key, value));
  }

  /** Properties with a number on one row and a text on another: to be read again as text (`asText`). */
  again(): Set<string> | null {
    const more = [...this.reader.textKeys].filter((k) => this.numberAt.has(k));
    return more.length ? new Set([...this.asText, ...more]) : null;
  }

  private stateOf(props: ReadonlyMap<string, string>): Now {
    let s = this.now.get(props);
    if (!s) {
      s = { numbers: [], texts: [], ids: [], own: OWN_TEXT.map(() => -1), label: -1 };
      this.now.set(props, s);
    }
    return s;
  }

  /** An object's property set: the value its rows have from here on. */
  private set(props: ReadonlyMap<string, string>, key: string, value: string): void {
    const s = this.stateOf(props);
    const k = (OWN_TEXT as readonly string[]).indexOf(key);
    if (k >= 0) {
      s.own[k] = -1;
      // The colour stands in for a coalition.
      if (key === 'Color') s.own[OWN_TEXT.indexOf('Coalition')] = -1;
      if (key === 'Name' || key === 'Pilot') s.label = -1;
      return;
    }
    if (TABLE_TEXT.has(key)) return;
    if (this.asText.has(key) || this.reader.textKeys.has(key)) {
      let at = this.textAt.get(key);
      if (at === undefined) {
        this.textAt.set(key, (at = this.texts.length));
        this.texts.push(new WordsBuilder(this.n));
      }
      s.texts[at] = value;
      s.ids[at] = -1;
      return;
    }
    if (FIXED_NUMBERS.has(key)) return;
    let at = this.numberAt.get(key);
    if (at === undefined) {
      // Never a number so far: an empty value makes no column.
      if (value === '') return;
      this.numberAt.set(key, (at = this.numbers.length));
      this.numbers.push(new NumbersBuilder(this.n));
    }
    s.numbers[at] = value === '' ? NaN : Number(value);
  }

  private row(r: AcmiStreamRow): void {
    const s = this.stateOf(r.id || r.props.size ? r.props : NOBODY);
    this.lon.push(r.lonOff);
    this.lat.push(r.latOff);
    this.alt.push(r.alt);
    this.time.push(r.t);
    // The given heading, else the yaw (Tacview's yaw is a true heading).
    const head = Number.isFinite(r.heading) ? r.heading : r.yaw;
    this.head.push(Number.isFinite(head) ? head : NaN);
    this.pitch.push(r.pitch);
    this.roll.push(r.roll);
    if (!this.u && (Number.isFinite(r.u) || Number.isFinite(r.v))) {
      this.u = new NumbersBuilder(this.n);
      this.v = new NumbersBuilder(this.n);
    }
    this.u?.push(r.u);
    this.v?.push(r.v);
    const p = r.props;
    if (s.label < 0) {
      const name = p.get('Name') ?? '';
      const pilot = p.get('Pilot') ?? '';
      s.label = this.object.id(r.id ? `${pilot ? `${pilot} ` : ''}${name ? `(${name}) ` : ''}#${r.id}`.trim() : '(recording)');
    }
    this.object.push(s.label);
    for (let k = 0; k < OWN_TEXT.length; k++) {
      if (s.own[k] < 0) s.own[k] = this.own[k].id(p.get(OWN_TEXT[k]) ?? (OWN_TEXT[k] === 'Coalition' ? p.get('Color') : undefined) ?? '');
      this.own[k].push(s.own[k]);
    }
    this.event.push(this.event.id(r.event));
    this.eventObjects.push(this.eventObjects.id(r.objects));
    if (this.infoVersion !== this.reader.globalsVersion) {
      this.infoVersion = this.reader.globalsVersion;
      this.infoId = this.info.id(this.infoVersion ? JSON.stringify(this.reader.globals) : '');
    }
    this.info.push(this.infoId);
    for (let k = 0; k < this.numbers.length; k++) this.numbers[k].push(s.numbers[k] ?? NaN);
    for (let k = 0; k < this.texts.length; k++) {
      if (!(s.ids[k] >= 0)) s.ids[k] = this.texts[k].id(s.texts[k] ?? '');
      this.texts[k].push(s.ids[k]);
    }
    this.n++;
  }

  /** The table, once the reader has come to the end; the builder's columns are used up. */
  finish(): AcmiTable {
    const { reader, n } = this;
    const { refLat, refLon, refTime } = reader;
    const project = tangentPlane(refLat, refLon);
    const LAT = this.lat.finish();
    const LON = this.lon.finish();
    const TIME = this.time.finish();
    const X = new Float64Array(n);
    const Y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      LAT[i] = refLat + LAT[i];
      LON[i] = refLon + LON[i];
      TIME[i] = (refTime ?? 0) + TIME[i];
      // Always from latitude and longitude, so every game's recording shares one
      // projection with a backdrop of the real world; a game's own flat-world U/V
      // is kept beside it as columns U and V.
      const at = project(LAT[i], LON[i]);
      X[i] = at[0];
      Y[i] = at[1];
    }
    const [type, name, pilot, group, country, color, coalition] = this.own.map((w) => w.finish());
    const extraKeys = [...this.numberAt.keys()].sort();
    const textExtra = [...this.textAt.keys()].sort();
    // Each row's map side, declared by its coalition's colour (docs/map-side.md; tools/acmi-to-parquet.mjs the same).
    const sideOf = (c: string) => (/^blue$/i.test(c) ? 1 : /^red$/i.test(c) ? 2 : 0);
    const ownSide = !(extraKeys.includes('mapSide') || textExtra.includes('mapSideFrom'));
    const mapSide = new Float64Array(ownSide ? n : 0);
    const from = new WordsBuilder();
    if (ownSide) {
      const byColour = color.words.map((c) => (c ? sideOf(c.trim()) : -1));
      const byCoalition = coalition.words.map((c) => sideOf(c.trim()));
      for (let i = 0; i < n; i++) {
        const c = byColour[color.ids[i]];
        mapSide[i] = c >= 0 ? c : byCoalition[coalition.ids[i]];
        from.push(from.id(mapSide[i] ? 'declared' : 'unknown'));
      }
    }
    const uv = this.u && this.v && reader.rowsWithUV > 0 ? [this.u.finish(), this.v.finish()] : [];
    const columns = ['Time', 'X', 'Y', 'Altitude', 'Object', 'Coalition', 'Heading', 'Pitch', 'Roll', 'Type', 'Name', 'Pilot', 'Group', 'Country', 'Color', 'Event', 'Latitude', 'Longitude', 'Recording', 'EventObjects', 'RecordingInfo', ...(uv.length ? ['U', 'V'] : []), ...extraKeys, ...textExtra, ...(ownSide ? ['mapSide', 'mapSideFrom'] : [])];
    const data: AcmiTable['data'] = [
      TIME, X, Y, this.alt.finish(), this.object.finish(), coalition, this.head.finish(), this.pitch.finish(), this.roll.finish(), type, name, pilot, group, country, color, this.event.finish(), LAT, LON,
      new Words(new Uint8Array(n), [ownText(reader.title)]),
      this.eventObjects.finish(), this.info.finish(), ...uv,
      ...extraKeys.map((k) => this.numbers[this.numberAt.get(k)!].finish()),
      ...textExtra.map((k) => this.texts[this.textAt.get(k)!].finish()),
      ...(ownSide ? [mapSide, from.finish()] : []),
    ];
    return {
      columns,
      data,
      numeric: data.map((d) => d instanceof Float64Array),
      rows: n,
      title: reader.title,
      referenceTime: refTime,
      reference: { lon: refLon, lat: refLat },
      flatWorld: n > 0 && reader.rowsWithUV === n,
      globals: { ...reader.globals },
      completeness: reader.completeness(),
    };
  }
}

/** The table of a recording given as pieces of text; `pieces` is asked for again when it has to be read twice. */
export async function acmiTable(pieces: () => AsyncIterable<string>, name: string): Promise<AcmiTable> {
  let asText: Set<string> | null = new Set();
  for (;;) {
    const b: AcmiTableBuilder = new AcmiTableBuilder(name, asText);
    for await (const p of pieces()) b.reader.push(p);
    b.reader.end();
    asText = b.again();
    if (!asText) return b.finish();
  }
}

/** A recording's text as a table with a string per row in its text columns. `name` titles one that has no Title. */
export function parseAcmi(text: string, name = 'recording'): AcmiTable & { data: (Float64Array | string[])[] } {
  let asText: Set<string> | null = new Set();
  for (;;) {
    const b: AcmiTableBuilder = new AcmiTableBuilder(name, asText);
    b.reader.push(text);
    b.reader.end();
    asText = b.again();
    if (asText) continue;
    const t = b.finish();
    return { ...t, data: t.data.map((d) => (d instanceof Float64Array || Array.isArray(d) ? d : d.all())) };
  }
}
