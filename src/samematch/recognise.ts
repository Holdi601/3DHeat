/**
 * Whether two recordings show the same match, and how sure that is (docs/same-match.md). First from what their files
 * say (`compareHeads`, cheap enough for thousands), then, for the few pairs left, from what is in them (`compare`).
 */

import { align, type Alignment } from './align';
import type { Recording, RecordingHead } from './facts';
import { sameFrame } from './facts';
import { isNumbered, isPlaceholder, normName } from './names';
import { onClock } from './lay';
import { pairPeople, type Pairing } from './people';
import { roundTimes } from './rounds';

/**
 * `same`: the game says so, or everything in them agrees. `likely`, `maybe`: the user is asked. `copy`: one recording
 * twice (converted again). `no`: two matches.
 */
export type Verdict = 'same' | 'likely' | 'maybe' | 'copy' | 'no';

/** Why nothing can be laid together although the match is the same. */
export type Hindrance = 'frame' | 'time' | 'people' | null;

export interface Comparison {
  verdict: Verdict;
  hindrance: Hindrance;
  align: Alignment | null;
  people: Pairing | null;
  /** People named in both, of those in the recording that names fewer. */
  names: number;
  ofNames: number;
  /** The game's own number of the match is the same. */
  id: boolean;
}

/** Recordings of one match begin at most this long apart: somebody joins late. Longer than any match here. */
const NEAR_START = 3 * 3600;

/** Games whose demos are the server's and hold everybody: two files are two matches, unless the game's number says else. */
const SERVERS = /^(cs2|cs|counterstrike2|csgo|dota2?|deadlock)$/;

/** What the files say: `no` where they rule it out, `same` where the game's number agrees, else `maybe` (look inside). */
export function compareHeads(a: RecordingHead, b: RecordingHead): 'same' | 'maybe' | 'no' | 'copy' {
  if (a.key === b.key) return 'copy';
  if (a.game && b.game && gameKey(a.game) !== gameKey(b.game)) return 'no';
  if (a.map && b.map && a.map !== b.map) return 'no';
  if (a.matchId && b.matchId) return a.matchId === b.matchId ? 'same' : 'no';
  if (a.started !== null && b.started !== null && Math.abs(a.started - b.started) > NEAR_START) return 'no';
  if ((a.game && SERVERS.test(gameKey(a.game))) || (b.game && SERVERS.test(gameKey(b.game)))) return 'no';
  return 'maybe';
}

/** A game by one name: `warthunder-replay`, `War Thunder` and `warthunder` are one. */
export const gameKey = (g: string): string => g.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(replay|demo|match|hud)s?$/, '').replace(/^heat3d/, '');

const peopleNames = (r: Recording): Set<string> => {
  const out = new Set<string>();
  const f = r.facts;
  if (!f.person) return out;
  for (const l of f.person.labels) if (l && !isPlaceholder(l) && !isNumbered(l)) out.add(normName(l));
  if (r.recorder) out.add(normName(r.recorder));
  return out;
};

export function compare(a: Recording, b: Recording): Comparison {
  const head = compareHeads(a, b);
  const none: Comparison = { verdict: 'no', hindrance: null, align: null, people: null, names: 0, ofNames: 0, id: head === 'same' };
  if (head === 'copy') return { ...none, verdict: 'copy' };
  if (head === 'no') return none;
  const na = peopleNames(a);
  const nb = peopleNames(b);
  let names = 0;
  for (const n of na) if (nb.has(n)) names++;
  const said = { ...none, names, ofNames: Math.min(na.size, nb.size) };
  const id = head === 'same';
  if (!sameFrame(a.facts.hints, b.facts.hints)) return { ...said, verdict: id ? 'same' : 'no', hindrance: id ? 'frame' : null };
  const real = a.started !== null && b.started !== null ? b.started - a.started : null;
  const al = align(a.facts, b.facts, real);
  if (!al) return { ...said, verdict: id ? 'same' : 'no', hindrance: id ? 'time' : null };
  const times = roundTimes(a.facts, b.facts, al);
  const people = times.straight ? pairPeople(a.facts, b.facts, al, a.recorder, b.recorder) : pairPeople(a.facts, onClock(b.facts, times), { offset: 0, rate: 1 }, a.recorder, b.recorder);
  const out: Comparison = { ...said, align: al, people };
  // One recorder, one start: the same recording, converted twice.
  // Where neither says who recorded it (a server's), the same amount of rows says it.
  const oneRecorder = a.recorder && b.recorder ? normName(a.recorder) === normName(b.recorder) : !a.recorder && !b.recorder && id && Math.abs(a.facts.rows - b.facts.rows) <= 0.02 * a.facts.rows;
  if (oneRecorder && Math.abs(al.offset) < 0.5 && al.by !== 'clock' && Math.abs(lengthOf(a) - lengthOf(b)) < 5) return { ...out, verdict: 'copy' };
  // Bots each computer numbered itself, and nothing shows which is which (`Pairing.unsure`): never laid together.
  if (people.unsure.length) out.hindrance = 'people';
  if (id) return { ...out, verdict: 'same' };
  // The people of both must be where the other recording saw them: one map, two matches, fails here.
  const together = people.compared ? people.together / people.compared : 0;
  if (people.compared >= 2 && together < 0.6) return { ...out, verdict: 'no', hindrance: null, align: null, people: null };
  const share = out.ofNames ? names / out.ofNames : 0;
  const agree = al.of ? al.events / al.of : 0;
  const strongEvents = al.by === 'events' && al.events >= 5 && agree >= 0.5;
  const places = people.together >= 2 && together >= 0.8;
  if (places && strongEvents && (names >= 2 || share >= 0.5)) return { ...out, verdict: 'likely' };
  if (places || (strongEvents && names >= 2 && share >= 0.5)) return { ...out, verdict: 'maybe' };
  return { ...out, verdict: 'no', hindrance: null, align: null, people: null };
}

const lengthOf = (r: Recording): number => {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < r.facts.rows; i++) {
    if (r.facts.time[i] < lo) lo = r.facts.time[i];
    if (r.facts.time[i] > hi) hi = r.facts.time[i];
  }
  return hi - lo;
};
