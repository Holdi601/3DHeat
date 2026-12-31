/**
 * The suspicious-play detector's shared shapes: what a game module hands the
 * detector for one match, what a signal finds, and what the detector makes
 * of it. Game-generic: CS2 is the first module (`games/cs2`), every other
 * game plugs in the same way (see `registry.ts` and docs/suspicion.md).
 *
 * Units and frame, for every game: seconds of match time, metres, degrees;
 * Z is up; yaw is counter-clockwise from +X (atan2(dy, dx)); pitch is positive
 * looking up. A module converts from its game's own units.
 *
 * The detector never says "cheater". It says how unusual a moment is against
 * many other players' play, why, and how sure it is - a review aid on the
 * user's own replays, offline.
 */

export type Vec3 = [number, number, number];

/** Signal families: what kind of help a signal looks for. */
export type Family = 'aim' | 'recoil' | 'info' | 'movement' | 'state' | 'stats' | 'ballistics';

/** One player (or one crew / vehicle) in one match. */
export interface SusPlayer {
  /** Stable across matches (a Steam id, a game account id, the name where nothing else is known). */
  key: string;
  name: string;
  /** Team index; players with different numbers are enemies. */
  team: number;
  /** The game's own player: counts as an enemy and as a team-mate's eyes, is never judged nor compared with. */
  bot?: boolean;
  /** The game's own label for the team or side ("T", "CT", "Allies"...). */
  side?: string;
}

/**
 * Where a player was and where they looked (or aimed: eye, gun or turret), sample by sample. Arrays are parallel,
 * one entry per sample, time ascending. Samples exist only while the player is alive and playing.
 */
export interface ViewTrack {
  /** Index in `MatchInput.players`. */
  player: number;
  /** Nominal samples per second (CS2: 64). */
  rate: number;
  t: Float64Array;
  /** Eye / sight position, metres, xyz interleaved. */
  pos: Float32Array;
  /** View direction, degrees. */
  yaw: Float32Array;
  pitch: Float32Array;
  /** Raw mouse counts the player's input carried that sample, where the game records them. */
  mouseX?: Int16Array;
  mouseY?: Int16Array;
  /** The recoil kick added to where shots go (degrees, already scaled the way the game applies it). */
  punchYaw?: Float32Array;
  punchPitch?: Float32Array;
  /** 0 = not blinded, 1 = fully blind (flash, glare). */
  blind?: Float32Array;
  /** Horizontal speed (m/s) and vertical speed (m/s). */
  speed?: Float32Array;
  vz?: Float32Array;
  airborne?: Uint8Array;
  /** Scoped / zoomed in (0 = no). */
  zoom?: Uint8Array;
  /** Crouch 0..1. */
  crouch?: Float32Array;
  /** Weapon in hand, index into `MatchInput.weapons`. */
  weapon?: Uint16Array;
}

/**
 * Line of sight through the level, ignoring where the observer looks (field of view is the detector's job).
 * `null` = not known (no level, no data); the detector then claims nothing that needs it.
 */
export interface Sight {
  /** Could `observer`'s eye see any part of `target` at sample `i` of the observer's track? */
  clear(observer: number, i: number, target: number): boolean | null;
  /** Was the line clear of walls and blocked only by smoke (or another see-blocking cloud)? */
  smoked?(observer: number, i: number, target: number): boolean;
}

export interface ShotEvent {
  t: number;
  player: number;
  weapon?: number;
  /** Where the shot went (the game's own record of the bullet), degrees. */
  yaw?: number;
  pitch?: number;
  origin?: Vec3;
  /** Bullet number in a spray, 0 = first. */
  burst?: number;
}

export interface HitEvent {
  t: number;
  attacker: number;
  victim: number;
  damage?: number;
  /** The most damage the weapon could deal on that hit by the game's own table, where known. */
  maxDamage?: number;
  part?: 'head' | 'body' | 'arm' | 'leg' | 'other';
  kill?: boolean;
  /** Went through a wall / object: 1, did not: 0, not known: null. */
  through?: 0 | 1 | null;
  distance?: number;
}

export type SoundKind =
  | 'step' | 'jump' | 'land' | 'shot' | 'shot-quiet' | 'reload' | 'scope' | 'pickup' | 'drop' | 'utility' | 'bomb'
  | 'door' | 'engine' | 'voice' | 'other';

/** Something a player made that others could hear; `radius` (m) by the game's own audio rules. */
export interface SoundEvent {
  t: number;
  player: number;
  pos: Vec3;
  kind: SoundKind;
  radius: number;
}

/** The game showing a player to the other team (radar / minimap spot, tag, ping, fog of war lifted). */
export interface RevealEvent {
  t0: number;
  t1: number;
  /** Who was shown. */
  target: number;
  /** To which team. */
  team: number;
  kind: 'radar' | 'spotted' | 'fog' | 'ping' | 'marker';
}

/** A game's rules the generic parts need. */
export interface GameRules {
  /** Field of view, horizontal and vertical (degrees), on the generous side (wide screens). */
  fovDeg: number;
  vfovDeg: number;
  /** Lag window (s): a target counts as seen if it was in sight at any time in [t - lag, t]. */
  lagSec: number;
  /** How long a seen / heard position stays known (s). */
  memorySec: number;
  /** Delay before what a team-mate saw or heard counts as told (s); a call-out takes time. */
  calloutSec: number;
  /** Fastest plausible human reaction (s) to something appearing (CS2 ~0.15). */
  reactionFloorSec: number;
  /** Head and body as aim points: height above the track position (m) for a standing player, and their radius (m). */
  head: { up: number; radius: number };
  body: { up: number; radius: number };
  /** The track position is the eye (true) or the feet (false). */
  trackIsEye: boolean;
  /** Fastest the game lets a player move on the ground (m/s), where it has a limit; and the most it moves in one
   *  sample without being placed somewhere (a teleport), m. */
  maxGroundSpeed?: number;
  maxStep?: number;
  /** How far away (m) a hidden enemy still counts for the looking-at-hidden-enemies signals (default 50: infantry
   *  shooters; vehicle games see much further). */
  attentionReach?: number;
}

/** One match, as a game module hands it to the detector. */
export interface MatchInput {
  game: string;
  match: string;
  map: string;
  /** The file(s) it came from, for the cache and for "load this match". */
  source: string;
  players: SusPlayer[];
  tracks: ViewTrack[];
  weapons: string[];
  shots: ShotEvent[];
  hits: HitEvent[];
  sounds: SoundEvent[];
  reveals: RevealEvent[];
  sight: Sight | null;
  rules: GameRules;
  /** Rounds / lives, where the game has them: start and end (s). */
  rounds?: { n: number; t0: number; t1: number }[];
  /** Observations the module (or its converter) computed itself, e.g. game-state checks. */
  extra?: Observation[];
  /** What only the game's own signals read (kept with the match through copies). */
  gameData?: unknown;
  /** The game's own units per metre, to draw positions in the replay (CS2: 39.37 - inches). */
  unitScale?: number;
  /** The recording's table keeps the height in `y` (War Thunder, ships): said so its moments are drawn where they were. */
  yUp?: boolean;
  /** What the table's own clock reads at match time 0 here (0 when absent). */
  clock0?: number;
}

/** Why the player could know where an enemy was. */
export type KnowKind = 'sight' | 'team-sight' | 'radar' | 'sound' | 'team-sound' | 'last-seen' | 'hit' | 'shot-at';

export interface Knowledge {
  kind: KnowKind;
  /** When that information was had. */
  since: number;
  /** Where the enemy was then (m). */
  pos?: Vec3;
  /** The team-mate it came from. */
  by?: number;
}

/**
 * What one signal measured at one moment: a number the detector judges against everyone's numbers for the same
 * signal (the baseline), and enough to explain and replay it.
 */
export interface Observation {
  signal: string;
  player: number;
  t0: number;
  t1: number;
  /** The measure (units per signal: ms, degrees, a ratio...). */
  value: number;
  /** Only for display: the enemy it is about, what else was measured. */
  target?: number;
  facts?: Record<string, number | string>;
  /**
   * Set where the moment is unusual on its own, without a baseline (a speed the game cannot reach, a view turned
   * with no mouse movement): the tail probability a legit player has such a moment (small = more unusual).
   */
  p?: number;
  /** Map spot for spot baselines (cell index of the module's grid), where used. */
  cell?: number;
}

/** How a signal's values compare to normal play. */
export interface Judge {
  /**
   * `value`: each moment's measure against everyone's (reaction times...); `rate`: moments are 0/1, the player's
   * share of 1s against everyone's; `spot`: the scorer looks the value up in the map spots' histograms
   * (`signals/info.ts`); `self`: the moment carries its own `p` (beyond the game's limits).
   */
  kind: 'value' | 'rate' | 'spot' | 'self';
  /** Which end is suspicious: low values (reaction time), or high ones (attention to hidden enemies). */
  tail: 'low' | 'high';
  /** Values on the suspicious side of this are suspicious whatever the baseline says (human limits). */
  hardLimit?: number;
  /** How likely a cheat of this kind is to produce such moments (0..1); caps what one moment can add. */
  power: number;
  /** Most a single moment can add, log10 likelihood ratio. */
  cap: number;
  /** Fewer baseline values than this: judged by `hardLimit` only. */
  minBaseline?: number;
}

/** One signal: a measure and how to read it. */
export interface SignalModule {
  id: string;
  family: Family;
  /** Games it runs for: '*' for every game whose input has what it needs. */
  games: '*' | string[];
  judge: Judge;
  /** Read one match (in a worker): the moments it measured. */
  observe(m: MatchInput, kit: Kit): Observation[];
}

/** A scored moment: an observation judged against the baseline. */
export interface Situation extends Observation {
  /** Tail probability under normal play (0..1, small = unusual). */
  pLegit: number;
  /** log10 likelihood ratio help : normal, capped by the signal's judge. */
  llr: number;
  match: string;
  family: Family;
  /** The middle value of everyone's measures of this signal, for the "why" text. */
  typical?: number;
}

/** A player over every loaded match. */
export interface PlayerVerdict {
  key: string;
  name: string;
  matches: string[];
  /** Posterior chance of help (0..1) at the prior used; see `score.ts` for how honest that number is. */
  likelihood: number;
  /** The middle 80 % of that chance when the player's moments and matches are drawn again; the top of the list only. */
  range?: [number, number];
  /** Moments measured in all: few of them, and a low number says little. */
  moments: number;
  llr: number;
  /** Per signal: how many moments, how many unusual, its contribution; with two or more matches, in how many of them it stood out on its own; for shares, the player's and the others'. */
  signals: Record<string, { n: number; unusual: number; llr: number; p: number; share?: number; others?: number; matchesUnusual?: number; matchesWith?: number; pCross?: number }>;
  top: Situation[];
}

/** The generic helpers every signal gets (`kit.ts`). */
export interface Kit {
  info: InfoModel;
  /** Angle (deg) between the player's view at sample i and the direction to a point. */
  angleTo(track: ViewTrack, i: number, p: Vec3): number;
  /** Where a target's head / body was at time t (m), or null when they were not alive. */
  aimPoint(target: number, t: number, part: 'head' | 'body'): Vec3 | null;
  /** The angular radius (deg) of the target's head / body seen from the track at sample i. */
  angularRadius(track: ViewTrack, i: number, target: number, part: 'head' | 'body'): number;
  /** Sample index of the track at or before time t (-1 before its first). */
  sampleAt(track: ViewTrack, t: number): number;
  trackOf(player: number): ViewTrack | null;
}

export interface InfoModel {
  /** The strongest reason `observer` could know where `target` was at time t, or null: they could not. */
  knows(observer: number, target: number, t: number): Knowledge | null;
  /** Target in clear line of sight within the lag window, whatever the view. */
  inSight(observer: number, target: number, t: number): boolean | null;
  /** Target in sight and inside the observer's field of view and not blinded: they could see them. */
  seen(observer: number, target: number, t: number): boolean | null;
  /** Earliest time >= t0 the observer could see the target (within `until`), or null. */
  firstSeen(observer: number, target: number, t0: number, until: number): number | null;
}

/** A game the detector reads. */
export interface GameModule {
  game: string;
  /** Which of the picked files are this game's matches, grouped one match per entry. */
  matches(files: File[]): Promise<File[][]>;
  /** Read one match (in a worker). */
  load(files: File[]): Promise<MatchInput>;
  /** Signals only this game has; the generic ones run too. */
  signals: SignalModule[];
}
