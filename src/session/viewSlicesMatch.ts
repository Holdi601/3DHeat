/**
 * More of the view's slices (`viewSlices.ts`): what the match shows besides its settings - near misses, the areas'
 * filter, the second round laid over, how people are drawn, the debrief, the groups compared. As there, every value
 * that comes is someone else's word: each field checked before it goes in, and none of it kept as this viewer's own
 * choice for its next visit.
 */

import type { MissCount, MissPlace, MissShow } from '../nearmiss/place';
import { roundPlanReady, type RoundPlan } from '../match/roundInfo';
import { MISTAKE_PHASE, type Mistake } from '../race/stats';
import { useDebrief } from '../state/debriefStore';
import { rowsOf } from '../state/lineage';
import { useLevelDamage } from '../state/levelDamageStore';
import { useNearMiss, type NearMissState, type UnitShow } from '../state/nearMissStore';
import { useRaceStore } from '../state/raceStore';
import { useReplayStore } from '../state/replayStore';
import type { Dataset } from '../state/types';
import { dropGhost, ghostOf, useGhost } from '../ui/docks/ghost';
import { loadedDataset } from '../ui/replay/FigureOverlay';
import { usePeopleMove } from '../ui/peopleMove';
import { useTeamTint, type TeamTintSetting } from '../ui/teamTint';
import { linkedGroups, readGroups } from '../versus/groupsLink';
import type { VolumeFilter } from '../volumes/volume';
import { STARTER, STARTERS, takenOutByOthers, useBar } from '../volumes/signs/bar';
import { useVolumeStore } from '../volumes/store';
import { dataMayGo, lapsMayGo } from './goesOut';
import type { ViewSlice } from './viewSync';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** `v` where it is one of `of`, else `d`. */
const one = <T extends string>(of: readonly T[], v: unknown, d: T): T => (of.includes(v as T) ? (v as T) : d);
const yes = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

const PLACES: MissPlace[] = ['target', 'shooter', 'impact'];
const COUNTS: MissCount[] = ['situations', 'shots'];
const SHOWS: MissShow[] = ['misses', 'underFire', 'share'];
const UNIT_SHOWS: UnitShow[] = ['hits', 'misses', 'both'];
const GROUPS_BY: NearMissState['groupBy'][] = ['weapon', 'band', 'shooter', 'vehicle'];
const MISS_KEYS = ['on', 'place', 'closer', 'count', 'show', 'bystanders', 'unitShow', 'unitRange', 'groupBy', 'matchMarks'] as const;
/** Metres no near miss is past. */
const FAR = 100_000;
const metres = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= FAR;

const FILTERS: VolumeFilter[] = ['off', 'inside', 'outside'];
const TINTS: TeamTintSetting[] = ['strong', 'subtle', 'off'];

/** A round by the match's name and its number there: the same on everyone's own copy of the data. */
interface NamedRound {
  match: string;
  number: number;
}
/** The second round someone else laid over, while this viewer's rounds are not worked out yet: found once they are. */
let waiting: { rows: object; round: NamedRound } | null = null;

const planOf = (d: Dataset | null): RoundPlan | null => (d ? (roundPlanReady(d) ?? null) : null);

function lay(d: Dataset, plan: RoundPlan, n: NamedRound): void {
  const r = plan.rounds.find((x) => x.match === n.match && x.number === n.number);
  useGhost.setState({ of: d.id, round: r ? r.id : null, waiting: false });
}

export const matchSlices = (): ViewSlice[] => [
  {
    // Near misses (docs/near-misses.md): shown or not, where, how close, what counts.
    key: 'misses',
    deps: () => MISS_KEYS.map((k) => useNearMiss.getState()[k]),
    capture: () => {
      const s = useNearMiss.getState();
      return Object.fromEntries(MISS_KEYS.map((k) => [k, s[k]]));
    },
    apply: (v) => {
      const s = useNearMiss.getState();
      const o = obj(v);
      const r = o.unitRange;
      s.set({
        on: yes(o.on, s.on),
        place: one(PLACES, o.place, s.place),
        closer: o.closer === null || metres(o.closer) ? o.closer : s.closer,
        count: one(COUNTS, o.count, s.count),
        show: one(SHOWS, o.show, s.show),
        bystanders: yes(o.bystanders, s.bystanders),
        unitShow: one(UNIT_SHOWS, o.unitShow, s.unitShow),
        unitRange: r === null ? null : Array.isArray(r) && r.length === 2 && r.every(metres) && r[0] <= r[1] ? [r[0], r[1]] : s.unitRange,
        groupBy: one(GROUPS_BY, o.groupBy, s.groupBy),
        matchMarks: yes(o.matchMarks, s.matchMarks),
      });
    },
  },
  {
    // Only what is inside the areas shown, only what is outside, or all: the areas themselves are the session's.
    key: 'areas',
    deps: () => [useVolumeStore.getState().filter],
    capture: () => useVolumeStore.getState().filter,
    apply: (v) => {
      const s = useVolumeStore.getState();
      const f = one(FILTERS, v, s.filter);
      if (f !== s.filter) s.setFilter(f);
    },
  },
  {
    // The bar's starting charts taken out, changed ones too: a changed one deleted later stays away for everyone.
    key: 'bar',
    deps: () => [useBar.getState().off],
    capture: () => Object.fromEntries(STARTERS.map((n) => [n, !useBar.getState().off.includes(STARTER + n)])),
    apply: (v) => {
      const o = obj(v);
      const { off } = useBar.getState();
      const next = off.filter((id) => !STARTERS.some((n) => STARTER + n === id && o[n] === true));
      for (const n of STARTERS) if (o[n] === false && !next.includes(STARTER + n)) next.push(STARTER + n);
      if (next.length !== off.length || next.some((id, i) => id !== off[i])) takenOutByOthers(next);
    },
  },
  {
    // The second round over the one watched. Of the data loaded, whatever stands in for it on the heat map meanwhile.
    key: 'second',
    deps: () => {
      const d = loadedDataset();
      const plan = planOf(d);
      if (waiting && d && waiting.rows !== rowsOf(d)) waiting = null;
      if (waiting && d && plan) {
        const { round } = waiting;
        waiting = null;
        lay(d, plan, round);
      }
      const g = useGhost.getState();
      return [g.of, g.round, d, plan, waiting];
    },
    capture: (): NamedRound | null => {
      if (waiting) return waiting.round;
      const d = loadedDataset();
      const id = ghostOf(useGhost.getState(), d);
      const r = id === null ? null : planOf(d)?.rounds[id];
      return r ? { match: r.match, number: r.number } : null;
    },
    open: dataMayGo,
    apply: (v) => {
      const d = loadedDataset();
      const o = obj(v);
      waiting = null;
      if (!d || typeof o.match !== 'string' || o.match.length > 400 || !Number.isSafeInteger(o.number)) {
        if (ghostOf(useGhost.getState(), d) !== null) dropGhost();
        return;
      }
      const round = { match: o.match, number: o.number as number };
      const plan = planOf(d);
      if (plan) lay(d, plan, round);
      else waiting = { rows: rowsOf(d), round };
    },
  },
  {
    // How people and their rooms are drawn in the replay, and what the match broke in its level.
    key: 'people',
    deps: () => [useReplayStore.getState().roofs, usePeopleMove.getState().on, useTeamTint.getState().setting, useLevelDamage.getState().on],
    capture: () => ({ roofs: useReplayStore.getState().roofs, moves: usePeopleMove.getState().on, tint: useTeamTint.getState().setting, damage: useLevelDamage.getState().on }),
    apply: (v) => {
      const o = obj(v);
      const roofs = one(['open', 'closed'] as const, o.roofs, useReplayStore.getState().roofs);
      if (roofs !== useReplayStore.getState().roofs) useReplayStore.setState({ roofs });
      const moves = yes(o.moves, usePeopleMove.getState().on);
      if (moves !== usePeopleMove.getState().on) usePeopleMove.setState({ on: moves });
      const setting = one(TINTS, o.tint, useTeamTint.getState().setting);
      if (setting !== useTeamTint.getState().setting) useTeamTint.setState({ setting });
      const on = yes(o.damage, useLevelDamage.getState().on);
      if (on !== useLevelDamage.getState().on) useLevelDamage.setState({ on });
    },
  },
  {
    // The replay laid over the plan: how is the plan's own (`Plan.debrief`), whether it shows is here. Each works it
    // out from the match it has; under fog of war nothing shows, whoever opened it.
    key: 'debrief',
    deps: () => [useDebrief.getState().on],
    capture: () => useDebrief.getState().on,
    apply: (v) => {
      const s = useDebrief.getState();
      if (typeof v !== 'boolean' || v === s.on) return;
      if (v) s.open();
      else s.close();
    },
  },
  {
    // What the course statistics look at: which classes, the mistake the map shows, the corner opened.
    key: 'racemass',
    deps: () => [useRaceStore.getState().mass],
    capture: () => useRaceStore.getState().mass,
    open: lapsMayGo,
    apply: (v) => {
      const { mass, patchMass } = useRaceStore.getState();
      const o = obj(v);
      const c = o.classes;
      patchMass({
        classes: c === null || (Array.isArray(c) && c.length <= 200 && c.every((x) => typeof x === 'string' && x.length <= 200)) ? (c as string[] | null) : mass.classes,
        mistake: o.mistake === null || (typeof o.mistake === 'string' && Object.hasOwn(MISTAKE_PHASE, o.mistake)) ? (o.mistake as Mistake | null) : mass.mistake,
        segment: o.segment === null || (Number.isSafeInteger(o.segment) && (o.segment as number) >= 0) ? (o.segment as number | null) : mass.segment,
      });
    },
  },
  {
    // The groups of the Compare window (`versus/groupsLink.ts`): whoever opens it finds the same comparison.
    key: 'groups',
    deps: () => linkedGroups()?.deps() ?? [],
    capture: () => linkedGroups()?.get() ?? null,
    open: dataMayGo,
    apply: (v) => {
      const g = readGroups(v);
      if (g !== undefined) linkedGroups()?.put(g);
    },
  },
];
