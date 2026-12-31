/**
 * The command layer: what 3DHeat can be told to do, as a short list of typed
 * commands (docs/commands.md). The Ctrl+K palette, the assistant and tests go
 * through it and through nothing else.
 *
 * - A command takes plain JSON, checked against its parameters before
 *   anything happens (`schema.ts`). What does not fit is refused with the
 *   reason; nothing is guessed, nothing runs half.
 * - Everything a command changes, it changes through the `Host`, which can
 *   say how things are and put them back. So every step can be undone,
 *   whatever it did (`runner.ts`).
 * - There is no command that deletes the user's work, changes settings, opens
 *   a file of its own accord or sends anything.
 */

import type { Schema } from './schema';

/** Anything JSON can say. */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Args = Record<string, Json>;

/** The parts of the view a command can touch. Each is one or several entries of a `Shot`. */
export type Slot = 'time' | 'match' | 'mode' | 'camera' | 'filters' | 'compare' | 'finding' | 'map' | 'corner';

/** How the touched parts are: one entry a part, one a filtered column (`filter:<column>`). A missing entry is "not there". */
export type Shot = Record<string, unknown>;

/** Something a step added, taken away again when the step is undone. */
export interface Made {
  kind: 'area' | 'chart';
  id: string;
}

export interface ColumnInfo {
  name: string;
  kind: 'number' | 'category';
  /** Every value of a category. */
  values?: readonly string[];
  min?: number;
  max?: number;
}

export interface DataInfo {
  columns: ColumnInfo[];
  /** Match labels, in order; empty when the data is one match. */
  matches: readonly string[];
  /** Seconds of the longest match, or null without a time column. */
  seconds: number | null;
  /** x and z of the data. */
  extent: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface CountRow {
  label: string;
  /** By measure id: `rows`, `kills`, `deaths`, `players`, `kd`, and `hits`, `shots`, `hit_share` where misses are written too; null where there is none. */
  values: Record<string, number | null>;
}

export interface CountQuery {
  /** Column to split by. */
  by?: string;
  /** Only rows with one of these values. */
  where?: { column: string; values: string[] };
  /** Area names; none: the whole map. */
  area?: string;
  most: number;
}

export interface FindingInfo {
  number: number;
  text: string;
  kind: string;
  confidence: string;
}

export interface CompareSide {
  label: string;
  column?: string;
  values?: string[];
}

/** The laps on the race page: which one the page is about, and the one the others are compared with. */
export interface LapsInfo {
  laps: { name: string; seconds: number }[];
  shown: string | null;
  reference: string | null;
}

/** One corner of a lap - from the braking for it to the braking for the next - against the lap it is compared with. */
export interface CornerInfo {
  /** "T7", or "T5-T6" for bends driven as one; its first corner's number. */
  label: string;
  corner: number;
  against: string;
  /** Seconds lost there; below 0 won. */
  lost: number;
  /** Metres later on the brakes than the other; below 0 earlier. Null where one of the two did not brake. */
  brakesLater: number | null;
  /** Slowest speed of the two there, km/h. */
  slowest: number;
  otherSlowest: number;
  /** What the program found there, and what to do, in the user's language. */
  why: string;
  advice: string;
}

export type FilterValue = { values: string[] } | { min: number; max: number };

/** The viewer as the commands see it. `viewerHost` (host.ts) is the real one; tests have a made-up one. */
export interface Host {
  /** The filters and the map are the host's of a shared session just now: the user could not change them by hand either. */
  locked?(): boolean;
  data(): DataInfo | null;
  /** What the view shows of it now: its filters (at most `most` values each), the match picked, the kind of view. */
  shown(most: number): Json;
  snapshot(slots: readonly Slot[]): Shot;
  /** Puts entries of an earlier `snapshot` back; an entry set to undefined is taken away. */
  restore(shot: Shot): Promise<void>;
  /** Takes away what a step made. False: the user changed it since, so it stays. */
  unmake(m: Made): boolean;

  maps(): Promise<string[]>;
  loadMap(name: string): Promise<boolean>;
  /** By index into `DataInfo.matches`; null for all. */
  pickMatch(index: number | null): void;
  /** Whether one match is shown: the loaded data is one, or one is picked. */
  oneMatch(): boolean;
  /** Whether the matches all begin at the same time of the data, so a span of time is the same part of each. */
  oneClock(): boolean;
  /** Whether a picked match is alone in what the view counts too; without a match column only the replay plays it alone. */
  picksForCounts(): boolean;
  /** Seconds into the match shown; with `to` the span between the two. */
  seek(seconds: number, to?: number): void;
  setMode(mode: string): void;
  setFilter(column: string, v: FilterValue): void;
  clearFilters(column: string | null): void;
  cameraAll(): void;
  cameraPreset(name: string): void;
  cameraTo(x: number, z: number, radius: number): void;
  areas(): Array<{ id: string; name: string; x: number; z: number; radius: number }>;
  addArea(name: string, x: number, z: number, radius: number): string;
  addChart(areaId: string, by: string): string;
  compare(sides: CompareSide[], areaNames: string[]): void;
  /** The places with most rows, kills or deaths of what the view shows, fullest first. */
  places(of: 'rows' | 'kills' | 'deaths', most: number, where?: CountQuery['where']): Promise<{ total: number; places: { x: number; z: number; radius: number; count: number }[] }>;
  count(q: CountQuery, signal?: AbortSignal): Promise<CountRow[]>;
  findStandouts(signal?: AbortSignal): Promise<FindingInfo[] | null>;
  findings(): FindingInfo[];
  showFinding(number: number): boolean;

  /** The laps loaded on the race page; null or missing: none. */
  laps?(): LapsInfo | null;
  /** Corner by corner, in the order driven: the lap by its index into `LapsInfo.laps`. */
  corners?(lap: number): CornerInfo[];
  /** Lines the cars up before a corner and shows it. */
  showCorner?(corner: number): Promise<boolean>;
}

/** How a counted line starts whose rows have nothing in the column: "without weapon". */
export const NO_VALUE = 'without ';
/** The label of the line that holds all the names not listed ("other" can be a name of the data). */
export const THE_OTHERS = 'the others';

/** A refusal in words a person (and a model) can act on. */
export class CommandError extends Error {
  /** Message key under `commands.err.` and its values. */
  readonly key: string;
  readonly values: Record<string, string | number>;
  constructor(key: string, values: Record<string, string | number> = {}, message = key) {
    super(message);
    this.name = 'CommandError';
    this.key = key;
    this.values = values;
  }
}

export interface CommandSpec {
  name: string;
  /** For a model, in English: what it does and when to use it. */
  about: string;
  params: Schema;
  /** What it changes in the view; empty for one that only reads. */
  touches: readonly Slot[];
  /** Reads the matches or the network of maps: never done by the assistant itself, only offered to the user as a button. */
  ask?: boolean;
  /** It is about the laps of the race page, not the loaded rows. */
  laps?: boolean;
  /** What it does goes on for a moment after it says it is done: every part it touches is noted, changed yet or not. */
  goesOn?: boolean;
  /** Checks the values against the loaded data, and does it. Throws a `CommandError` before anything changed. */
  run(args: Args, host: Host, signal?: AbortSignal): Promise<Done> | Done;
}

/** What a command says it did. */
export interface Done {
  /** Message key under `commands.did.` with its values: the step in the user's words. */
  key: string;
  values?: Record<string, string | number>;
  made?: Made[];
  /** What it read, for whoever asked (the assistant's next turn). */
  result?: Json;
}
