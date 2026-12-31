/**
 * Team debrief for shooters: what a recording says of how a team worked, measured from recorded positions, view
 * directions, weapon states, doors, shots and hits, and the level's own geometry. The same for every game.
 *
 * Nothing here says what somebody knew, heard or felt: only where people stood and looked, and what a straight line
 * through the level's geometry meets. Everything is in metres, y up, seconds of the dataset's own clock.
 */

export type V3 = [number, number, number];

/** What a person is to the others: on a team that is judged, somebody else's side, or nobody's enemy. */
export type Role = 'team' | 'civilian';

/** How the weapon is held, 0 where the recording does not say. */
export const HOLD = { unknown: 0, up: 1, down: 2, none: 3 } as const;

/** One person in one round, in time order. */
export interface Track {
  /** Index into `TeamInput.people`. */
  person: number;
  t: Float32Array;
  /** Recorded position, three a sample. */
  p: Float32Array;
  /** View, radians: `atan2(dx, -dz)` and the height angle. NaN where not recorded. */
  yaw: Float32Array;
  pitch: Float32Array;
  /** Bits: `S_*`. */
  state: Uint8Array;
  /** `HOLD`. */
  hold: Uint8Array;
}
/** Recorded states of a person. */
export const S_SURRENDERED = 1;
export const S_CUFFED = 2;
export const S_DOWN = 4;

export interface Person {
  name: string;
  /** Side number: people of one side are one team. */
  side: number;
  role: Role;
  /** Steered by the game, where the recording says so. */
  ai?: boolean;
}

export type EventKind = 'shot' | 'hit' | 'kill' | 'down' | 'doorOpen' | 'doorClose' | 'surrender';
/** Something recorded: who did it, to whom (-1 not said). */
export interface TeamEvent {
  t: number;
  round: number;
  kind: EventKind;
  by: number;
  to: number;
  /** The door's name on a door event. */
  door?: string;
}

/** Where a doorway comes from: the level's own door (its leaf and name), or the shape of the walls people walked through. */
export type DoorSource = 'level' | 'shape';
export interface Door {
  name: string;
  source: DoorSource;
  /** Middle of the opening on the floor. */
  at: V3;
  /** Along the opening, unit, level. */
  along: [number, number];
  /** Through the opening, unit, level: the direction that counts as forward. */
  through: [number, number];
  width: number;
  /** Leaves (their names in the level) this doorway is made of. */
  leaves: string[];
}

/** One round, mission or match: people are the same things within it. */
export interface Round {
  id: number;
  label: string;
  t0: number;
  t1: number;
}

export interface TeamInput {
  people: Person[];
  rounds: Round[];
  /** Per round its people's tracks. */
  tracks: Track[][];
  events: TeamEvent[];
  sides: string[];
  /** Sides whose work is judged: the police of a co-op game, both teams of a match. */
  judged: number[];
  /** The recording says surrendered or cuffed (rules of engagement can be read). */
  hasStates: boolean;
  /** The recording says how the weapon is held. */
  hasHold: boolean;
}

export type FindingKind =
  | 'entry'
  | 'entryGap'
  | 'openAngle'
  | 'allCovered'
  | 'sameSide'
  | 'firstShot'
  | 'muzzle'
  | 'shotAcross'
  | 'crossfire'
  | 'roeSurrendered'
  | 'roeCuffed'
  | 'roeCivilian'
  | 'trade'
  | 'untraded'
  | 'alone'
  | 'doorway';

/** `good` went well, `look` is worth looking at, `fact` is only told. */
export type Tone = 'good' | 'look' | 'fact';

/** What is drawn in the world for a finding, in metres. */
export type Mark =
  /** An angle seen from `from`: its rim, point after point. */
  | { kind: 'angle'; from: V3; rim: V3[]; tone: Tone }
  | { kind: 'number'; at: V3; n: number; person: number }
  | { kind: 'line'; a: V3; b: V3; tone: Tone }
  | { kind: 'door'; a: V3; b: V3 }
  | { kind: 'path'; points: V3[]; person: number };

export interface Finding {
  id: string;
  kind: FindingKind;
  tone: Tone;
  round: number;
  /** The moment, and the stretch it lasted. */
  t: number;
  t0: number;
  t1: number;
  side: number;
  /** Who it is about, the first the one whose eyes to look through. */
  people: number[];
  /** Plain facts for the sentence. */
  facts: Record<string, number | string>;
  /** More numbers, for those who open them. */
  numbers: [string, number, 's' | 'm' | 'deg' | 'm2' | 'n'][];
  marks: Mark[];
  at: V3;
  /** How much it matters, for the order within a tone. */
  weight: number;
}

export interface PersonNumbers {
  person: number;
  entries: number;
  first: number;
  /** Median distance to the nearest living team mate, m. */
  nearest: number;
  /** Shares of the time closer than 1 m and further than 10 m from the nearest team mate. */
  close: number;
  far: number;
  /** Median from first possible sight to the first shot, s (NaN none), and of how many. */
  reaction: number;
  reactions: number;
}

export interface TeamReport {
  findings: Finding[];
  people: PersonNumbers[];
  doors: Door[];
  /** What the measuring had to work with, told in the panel. */
  basis: { /** How far over the floor the people's points lie, m; 0: they are the feet. */ feet: number; level: boolean; triangles: number; levelDoors: number; shapeDoors: number; doorsUnrecorded: number; hold: boolean; states: boolean; rate: number };
}
