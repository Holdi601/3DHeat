/**
 * The side each person plays in the session shown.
 *
 * A load knows one team a person, from their first row (`Dataset.personTeam`). That is right where a person stays
 * on one side, and wrong for the rest of the match where the teams change ends (CS2 at half-time and in overtime,
 * its rounds being sessions), and for a player of several battles loaded together who is an ally in one and an
 * enemy in the next. So with one session shown the dataset's three arrays (`personTeam`, `personSlot`,
 * `teamSizes`) are those of that session, and the load's own again without one. Whatever is said, coloured or
 * hidden by a person's side reads these arrays, and so agrees.
 *
 * Worked out from the session's own rows when it is picked, and kept for the one shown only: nothing at load, and
 * nothing a row or a match in memory however many are loaded.
 */

import type { Dataset } from "../state/types";
import { rowsOf } from "../state/lineage";
import { sessionRowsNow } from "./sessionIndex";
import type { SliceJob } from "./slices";

type Roster = Pick<Dataset, "personTeam" | "personSlot" | "teamSizes">;

interface Shown {
  personId: Dataset["personId"];
  /** The load's own, for no session. */
  own: Roster;
  session: number;
  roster: Roster;
  /** 1 for a person with rows in the session; null without a session. */
  here: Uint8Array | null;
}

/** By the team column: datasets that share it (other heights) share the persons' teams. */
const shown = new WeakMap<object, Shown>();
const listeners = new Set<(d: Dataset) => void>();

/** Told when another session is shown or the persons' sides are others than before, the dataset's arrays already the new ones. */
export function onTeamsShown(cb: (d: Dataset) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Who has rows in the session shown (1 each); null without one. */
export function personsHere(d: Dataset): Uint8Array | null {
  const s = d.teamId ? shown.get(d.teamId) : undefined;
  return s && s.personId === d.personId ? s.here : null;
}

/** The session whose sides are shown; -1 without one. */
export function sessionShown(d: Dataset): number {
  const s = d.teamId ? shown.get(d.teamId) : undefined;
  return s && s.personId === d.personId ? s.session : -1;
}

/** Every person's place in their team, and the teams' sizes, as the load works them out. */
export function placesIn(
  personTeam: Uint16Array,
  teams: number,
): { personSlot: Uint16Array; teamSizes: Uint32Array } {
  const teamSizes = new Uint32Array(Math.max(1, teams));
  const personSlot = new Uint16Array(personTeam.length);
  for (let p = 0; p < personTeam.length; p++)
    personSlot[p] = Math.min(65535, teamSizes[personTeam[p]]++);
  return { personSlot, teamSizes };
}

/** The side most of a person's rows in the session say (by Boyer and Moore's vote, one pass), over the load's own. */
function rosterOf(
  d: Dataset,
  session: number,
  own: Roster,
  before: Roster,
): Pick<Shown, "roster" | "here"> {
  const pid = d.personId;
  const team = d.teamId;
  const rows: Int32Array | null =
    pid && team && own.personTeam ? sessionRowsNow(d, session) : null;
  if (!rows || !pid || !team || !own.personTeam)
    return { roster: own, here: null };
  const n = own.personTeam.length;
  const here = new Uint8Array(n);
  const says = new Int32Array(n).fill(-1);
  const lead = new Int32Array(n);
  // A row without a side (a spectator joining, an event of nobody's) says nothing.
  const named = d.teamLabels.map((l) => !!l.trim());
  for (let i = 0; i < rows.length; i++) {
    const r: number = rows[i];
    const p = pid[r];
    if (p >= n) continue;
    here[p] = 1;
    const t = team[r];
    if (!named[t]) continue;
    if (says[p] === t) lead[p]++;
    else if (lead[p] === 0) {
      says[p] = t;
      lead[p] = 1;
    } else lead[p]--;
  }
  // Someone not in this session keeps the load's own, so every member of a shared session has the same shades.
  const personTeam = own.personTeam.map((t, p) => (says[p] >= 0 ? says[p] : t));
  // As shown already (the next round of the same half): the same arrays, so nothing is coloured again.
  for (const had of [before, own])
    if (had.personTeam?.every((t, p) => t === personTeam[p]))
      return { roster: had, here };
  return {
    roster: { personTeam, ...placesIn(personTeam, d.teamLabels.length) },
    here,
  };
}

/**
 * Makes the dataset's persons' sides those of `session` (-1: the load's own). Returns whether any differ from the
 * ones before.
 */
export function showTeamsOf(d: Dataset, session: number): boolean {
  if (!d.teamId || !d.personTeam || !d.personId) return false;
  let s = shown.get(d.teamId);
  if (!s || s.personId !== d.personId) {
    const own: Roster = {
      personTeam: d.personTeam,
      personSlot: d.personSlot,
      teamSizes: d.teamSizes,
    };
    s = { personId: d.personId, own, session: -1, roster: own, here: null };
    shown.set(d.teamId, s);
  }
  // Only among several sessions can a person have been on another side.
  const want = d.sessionId && d.sessionLabels.length > 1 ? session : -1;
  const moved = s.session !== want;
  if (moved) {
    const next =
      want < 0
        ? { roster: s.own, here: null }
        : rosterOf(d, want, s.own, s.roster);
    Object.assign(s, next, { session: want });
  }
  const changed = d.personTeam !== s.roster.personTeam;
  // The dataset the others with its rows are made from too (`rowsOf`): the unit list is worked out from it.
  Object.assign(d, s.roster);
  const base = rowsOf(d);
  if (base !== d && base.teamId === d.teamId) Object.assign(base, s.roster);
  if (changed || moved || want >= 0) for (const cb of listeners) cb(d);
  return changed;
}

/** Rows gone through between the steps. */
const STEP_ROWS = 1 << 18;

/**
 * Each person's side in each session, for what goes through every session at once (the engagements): a side a
 * person and session where it is not the load's own for them, a step at a time. Whichever session is shown.
 */
export function* sidesSteps(
  d: Dataset,
): SliceJob<(person: number, row: number) => number> {
  const pid = d.personId;
  const team = d.teamId;
  const sid = d.sessionId;
  const kept = team ? shown.get(team) : undefined;
  const own =
    kept && kept.personId === pid ? kept.own.personTeam : d.personTeam;
  if (!own) return () => -1;
  if (!pid || !team || !sid || d.sessionLabels.length < 2) return (p) => own[p];
  const other = new Map<number, number>();
  const at = new Int32Array(own.length).fill(-1);
  const named = d.teamLabels.map((l) => !!l.trim());
  const key = (p: number, s: number) => p * 2 ** 21 + s;
  for (let r = 0; r < d.count; r++) {
    if (r && r % STEP_ROWS === 0) yield;
    const p = pid[r];
    const s = sid[r];
    // Its rows come session by session mostly: looked at once in each.
    if (at[p] === s || !named[team[r]]) continue;
    at[p] = s;
    if (team[r] !== own[p] && !other.has(key(p, s)))
      other.set(key(p, s), team[r]);
  }
  if (!other.size) return (p) => own[p];
  return (p, r) => other.get(key(p, sid[r])) ?? own[p];
}

/** The sessions in time order, or null where two are on at once (battles laid over each other). */
const inOrder = new WeakMap<
  object,
  { starts: Float64Array; ids: Int32Array } | null
>();

/** The session on at `t` where they follow one another (the rounds of a match); -1 where several are on at once. */
function sessionAt(d: Dataset, t: number): number {
  const { sessionStart, sessionEnd } = d;
  if (!sessionStart || !sessionEnd) return -1;
  let o = inOrder.get(sessionStart);
  if (o === undefined) {
    const ids = Int32Array.from(sessionStart, (_, i) => i)
      .filter((i) => sessionEnd[i] >= sessionStart[i])
      .sort((a, b) => sessionStart[a] - sessionStart[b]);
    // A round's last rows may come a moment after the next has begun.
    const clash = ids.some(
      (s, i) =>
        i > 0 &&
        sessionEnd[ids[i - 1]] - sessionStart[s] >
          0.5 * (sessionEnd[s] - sessionStart[s]),
    );
    o =
      clash || !ids.length
        ? null
        : { starts: Float64Array.from(ids, (s) => sessionStart[s]), ids };
    inOrder.set(sessionStart, o);
  }
  if (!o) return -1;
  let lo = 0;
  let hi = o.starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (o.starts[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return o.ids[Math.max(0, lo - 1)];
}

/** `showTeamsOf` with every session played as one: that of the round on at `t`, the load's own where several are on at once. */
export function showTeamsAt(d: Dataset, t: number): boolean {
  return showTeamsOf(d, sessionAt(d, t));
}
