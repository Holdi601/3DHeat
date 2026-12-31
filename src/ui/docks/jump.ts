/**
 * The event jump of the docks knows its kind: the arrows beside the clock (and
 * Page Up, Page Down) go through the knock-outs, one's own events, the shots,
 * the objective, the gadgets, the bookmarks or all of it, land a few seconds
 * before each, and bring the camera there. The marks on the time bar are the
 * same list, so the arrows and the marks always agree.
 */

import { create } from 'zustand';
import { inFrames, type SliceJob } from '../../data/slices';
import { t } from '../../i18n';
import type { Engine } from '../../render/engine';
import { rowsOf } from '../../state/lineage';
import { useReplayStore } from '../../state/replayStore';
import { useStore } from '../../state/store';
import type { Dataset } from '../../state/types';
import { momentsIn, useTeamMoments, type TeamMoments } from '../../teamwork/moments';
import { mayHaveRounds } from '../../match/roundInfo';
import { abilityUsesSteps } from '../../match/abilityUses';
import { SHOWN_KINDS } from '../../match/abilityShown';
import { hasSiegeUses } from '../../match/siegeUses';
import { hasAbilities } from '../replay/AbilityHeat';
import { autoBookmarksSteps, useBookmarkStore } from '../replay/bookmarks';
import { clock, withHeights } from '../replay/hooks';
import { defaultEventKinds, eventKindsSteps, eventRowsSteps } from '../replay/replayData';
import { flyTo, glideTo } from '../replay/replayView';
import { unitsSteps } from '../replay/units';
import { toast } from '../shell/kit';
import { useEyeLevel } from './eyeLevel';
import { isNearMissLabel } from '../../nearmiss/model';

export type JumpKind = 'kills' | 'mine' | 'shots' | 'nearMiss' | 'objectives' | 'gadgets' | 'abilities' | 'team' | 'bookmarks' | 'all';
export const JUMP_KINDS: JumpKind[] = ['kills', 'mine', 'shots', 'nearMiss', 'objectives', 'gadgets', 'abilities', 'team', 'bookmarks', 'all'];
/** Seconds before the event the time may land. */
export const LEADS = [0, 3, 5, 10];

export interface JumpList {
  /** Ascending; what the arrows land before and the time bar marks. */
  times: Float64Array;
  /** The row each happened on, -1 for a bookmark of the viewer's. */
  rows: Int32Array;
}
export type JumpLists = Record<Exclude<JumpKind, 'bookmarks'>, JumpList> & { recorded: JumpList };

const SHOTS = /^(shots?|shots?[ _]?fired|gun_?shots?|gun_?fire|fire|fire_?start|weapon_?fire|launch(es|ed)?|salvo|torpedo(es)?|drop(ped)?)$/i;
const OBJECTIVES = /(plant|defus|objective|captur|checkpoint|sector|tower|barrack|roshan|(^|_)c4(_|$)|(^|_)flag(_|$)|bomb_?(explo|pick|begin|abort))/i;
const GADGETS = /(gadget|grenade|flash_?bang|(^|_)smoke(_|$)|molotov|incendiary|inferno|decoy|ability|utility|breach|reinforce|barricade|deploy)/i;

/** The kinds an event's name belongs to, beside "all" and one's own. */
export function kindsOfEvent(name: string): JumpKind[] {
  const n = name.trim();
  const out: JumpKind[] = [];
  // Near misses (docs/near-misses.md) are a kind of their own, never in "all" unless ticked in the event list.
  if (isNearMissLabel(n)) out.push('nearMiss');
  else if (SHOTS.test(n)) out.push('shots');
  else if (OBJECTIVES.test(n)) out.push('objectives');
  else if (GADGETS.test(n) && !/^smoke_?puff$/i.test(n)) out.push('gadgets');
  return out;
}

/** One's own events and the shots: those this close (s) together are one stop, a burst and not each of its rounds. */
const BURST = 2;
const STEP = 1 << 15;

const kept = new WeakMap<Dataset, { key: string; lists: JumpLists }>();

const listOf = (times: number[], rows: number[]): JumpList => ({ times: Float64Array.from(times), rows: Int32Array.from(rows) });

/** Every kind's stops in the match played (`session` below 0: every match), `mine` the unit whose own they are. */
export function* jumpSteps(d: Dataset, session: number, mine: string | null, shown: readonly string[] | null): SliceJob<JumpLists> {
  const key = `${session}|${mine ?? ''}|${shown ? shown.join('\n') : ''}`;
  const hit = kept.get(rowsOf(d));
  if (hit?.key === key) return hit.lists;
  const time = d.time;
  const sid = d.sessionId;
  const here = (row: number) => session < 0 || !sid || sid[row] === session;

  // The knock-outs as the time bar's marks know them: a death told twice is one, and who left the game is none.
  const auto = yield* autoBookmarksSteps(d);
  const told: Record<'kill' | 'death' | 'bookmark', [number[], number[]]> = { kill: [[], []], death: [[], []], bookmark: [[], []] };
  for (let i = 0; i < auto.length; i++) {
    if ((i & (STEP - 1)) === STEP - 1) yield;
    const m = auto[i];
    if (m.kind === 'message' || !here(m.row)) continue;
    told[m.kind][0].push(m.time);
    told[m.kind][1].push(m.row);
  }
  // A file tells a knock-out by who did it, by who it was, or both: once each. The deaths where they are about all of them.
  const [kt, kr] = told.death[0].length * 2 >= told.kill[0].length ? told.death : told.kill;

  const ev = yield* eventRowsSteps(d);
  const names = ['mine', 'shots', 'objectives', 'gadgets', 'all', 'nearMiss'] as const;
  const out = names.map(() => [[], []] as [number[], number[]]);
  if (ev && time) {
    const kinds = yield* eventKindsSteps(ev);
    const all = new Set(shown ?? defaultEventKinds(kinds.names));
    const bits = kinds.names.map((n) => {
      const of = kindsOfEvent(n);
      return names.reduce((b, k, i) => (of.includes(k) || (k === 'all' && all.has(n)) ? b | (1 << i) : b), 0);
    });
    // One's own: about one's unit, or with it on the other side of the event.
    let own: Uint8Array | null = null;
    let otherIds: ArrayLike<number> | null = null;
    let otherMine: boolean[] = [];
    if (mine) {
      const index = yield* unitsSteps(rowsOf(d));
      const u = index.byKey.get(mine);
      if (u) {
        own = new Uint8Array(index.personUnit.length);
        const called = new Set<string>([u.name, u.key]);
        for (const p of u.persons) {
          own[p] = 1;
          if (d.personLabels[p]) called.add(d.personLabels[p]);
        }
        const other = d.attrs.find((a) => a.kind === 'category' && !!a.categories && /^(other|victim|attacker|target)$/i.test(a.name.trim()));
        if (other) {
          otherIds = other.data as ArrayLike<number>;
          otherMine = other.categories!.map((c) => !!c && called.has(c));
        }
      }
    }
    const last = [-Infinity, -Infinity, 0, 0, 0, -Infinity];
    for (let i = 0; i < ev.rows.length; i++) {
      if ((i & (STEP - 1)) === STEP - 1) yield;
      const row = ev.rows[i];
      if (!here(row)) continue;
      const at = time[row];
      let b = bits[kinds.ids[i]];
      if (own && ((ev.persons[i] >= 0 && own[ev.persons[i]]) || (otherIds && otherMine[otherIds[row]]))) b |= 1;
      for (let k = 0; b; k++, b >>= 1) {
        if (!(b & 1)) continue;
        if (k < 2 || k === 5) {
          const near = at - last[k] < BURST;
          last[k] = at;
          if (near) continue;
        }
        out[k][0].push(at);
        out[k][1].push(row);
      }
    }
  }
  const lists: JumpLists = {
    kills: listOf(kt, kr),
    recorded: listOf(...told.bookmark),
    mine: listOf(...out[0]),
    shots: listOf(...out[1]),
    objectives: listOf(...out[2]),
    gadgets: listOf(...out[3]),
    all: listOf(...out[4]),
    nearMiss: listOf(...out[5]),
    abilities: listOf([], []),
    team: listOf([], []),
  };
  // A hero game's abilities, each use as the layer shows it (Rainbow Six's are its gadgets, above).
  if (time && hasAbilities(d) && !hasSiegeUses(d)) {
    const uses = yield* abilityUsesSteps(d);
    const at: number[] = [];
    const rows: number[] = [];
    for (const u of uses) if (SHOWN_KINDS.has(u.kind) && here(u.row)) at.push(u.time), rows.push(u.row);
    lists.abilities = listOf(at, rows);
  }
  kept.set(rowsOf(d), { key, lists });
  return lists;
}

/** With the team debrief's moments, once it was measured (`src/teamwork`). */
export const withTeam = (lists: JumpLists, m: TeamMoments | null, d: Dataset, session: number): JumpLists => ({ ...lists, team: momentsIn(m, d, session) });

/** The viewer's bookmarks and the recording's own, one list. */
export function bookmarkList(lists: JumpLists | null | undefined, own: readonly { time: number }[]): JumpList {
  const all: [number, number][] = own.map((b) => [b.time, -1]);
  if (lists) for (let i = 0; i < lists.recorded.times.length; i++) all.push([lists.recorded.times[i], lists.recorded.rows[i]]);
  all.sort((a, b) => a[0] - b[0]);
  return listOf(all.map((x) => x[0]), all.map((x) => x[1]));
}

export const jumpList = (lists: JumpLists, kind: JumpKind, own: readonly { time: number }[]): JumpList => (kind === 'bookmarks' ? bookmarkList(lists, own) : lists[kind]);

/** The race tab's (`lapStep.ts`). */
export type RaceJump = 'corners' | 'mistakes' | 'bookmarks';
export const RACE_JUMPS: RaceJump[] = ['corners', 'mistakes', 'bookmarks'];

export interface JumpChoice<K = JumpKind> {
  kind: K;
  lead: number;
  camera: boolean;
}
const START: JumpChoice = { kind: 'kills', lead: 3, camera: true };
type JumpTab = 'heat' | 'match' | 'race';
type Choices = { heat: JumpChoice; match: JumpChoice; race: JumpChoice<RaceJump> };

/** The choice is each tab's own, for this visit. */
export const useJump = create<Choices & { patch: <T extends JumpTab>(tab: T, p: Partial<Choices[T]>) => void }>((set) => ({
  heat: START,
  match: START,
  race: { ...START, kind: 'corners' },
  patch: (tab, p) => set((s) => ({ [tab]: { ...s[tab], ...p } }) as Partial<Choices>),
}));

export const jumpTab = (mode: string): 'heat' | 'match' => (mode === 'team' ? 'match' : 'heat');

/** The kinds to pick from: what the recording holds, the gadgets only of a game in rounds. */
export function kindsThere(lists: JumpLists, own: readonly { time: number }[], rounds: boolean): JumpKind[] {
  return JUMP_KINDS.filter((k) => (k === 'gadgets' ? rounds && lists.gadgets.times.length : jumpList(lists, k, own).times.length));
}

/** The kind in force: the one picked, or the first there is when the recording has none of it. */
export const kindInForce = (want: JumpKind, there: readonly JumpKind[]): JumpKind => (there.includes(want) ? want : (there[0] ?? want));

/** The next stop from `at`, or the one before; past the end the first again, -1 for an empty list. */
export function stopFrom(times: ArrayLike<number>, at: number, forward: boolean): number {
  const n = times.length;
  if (!n) return -1;
  let lo = 0;
  let hi = n;
  const edge = forward ? at + 0.05 : at - 0.05;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (forward ? times[mid] <= edge : times[mid] < edge) lo = mid + 1;
    else hi = mid;
  }
  return forward ? (lo < n ? lo : 0) : lo > 0 ? lo - 1 : n - 1;
}

/** The last stop, and where the time landed before it: until it is reached the arrows go on from the event itself. */
let landed: { of: string; from: number; to: number } | null = null;

const baseOf = (d: Dataset, head: number): number => (landed && landed.of === d.id && head >= landed.from - 0.05 && head <= landed.to + 0.05 ? landed.to : head);

/** How far the camera stands from what it was brought to, m: a fight in rooms, or one in a landscape. */
const NEAR = 45;
const FAR = 220;

/**
 * To the next stop of the kind picked (or the one before): the time lands the
 * lead before it; with the camera switch on and nobody followed the camera
 * goes there too, never from eye level. A heat of whole matches becomes one up
 * to now, or the jump would show nothing. False, having said so, for no stop.
 */
export async function jump(engine: Engine | null, forward: boolean): Promise<boolean> {
  const s0 = useStore.getState();
  const d = s0.dataset;
  if (!d?.time) return false;
  const r = useReplayStore.getState();
  const g = jumpSteps(d, s0.team.session, r.followUnit ?? r.selected, r.eventKinds);
  const lists = withTeam(await inFrames(g, true), useTeamMoments.getState().moments, d, s0.team.session);
  const s = useStore.getState();
  if (s.dataset !== d) return false;
  const c = useJump.getState()[jumpTab(s.mode)];
  const own = useBookmarkStore.getState().list;
  const kind = kindInForce(c.kind, kindsThere(lists, own, mayHaveRounds(d)));
  const list = jumpList(lists, kind, own);
  const i = stopFrom(list.times, baseOf(d, engine?.live.playhead ?? s.timeline.playhead), forward);
  if (i < 0) {
    toast(t('replay.events.noMore'), 'info', 1600, 'value');
    return false;
  }
  const at = list.times[i];
  const row = list.rows[i];
  if (s.mode !== 'team' && s.timeline.mode === 'all') s.patchTimeline({ mode: 'play', window: 'cumulative' });
  const from = Math.max(d.timeRange[0], at - c.lead);
  s.seek(from);
  landed = { of: d.id, from, to: at };
  // A bookmark of the viewer's knows its own view.
  const kept = row < 0 ? own.find((b) => b.time === at) : undefined;
  const moves = c.camera && !!engine && (row >= 0 || !!kept) && useReplayStore.getState().follow === null && !useEyeLevel.getState().from;
  if (moves && kept) {
    const [p, f] = [kept.camera.p, kept.camera.f];
    glideTo(engine, { x: p[0], y: p[1], z: p[2] }, { x: f[0], y: f[1], z: f[2] });
  } else if (moves) {
    const h = withHeights(d);
    flyTo(engine, h, { x: h.px[row], y: h.py[row], z: h.pz[row] }, mayHaveRounds(d) ? NEAR : FAR);
  }
  // Following somebody the camera stays with them and nothing is said.
  if (useReplayStore.getState().follow === null)
    toast(t(moves ? 'docks.jump.saidMoved' : 'docks.jump.said', { kind: t(`docks.jump.${kind}`), time: clock(at - d.timeRange[0]) }), 'info', 1800, 'value');
  return true;
}
