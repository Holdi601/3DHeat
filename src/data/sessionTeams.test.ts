/** The side each person plays in the session shown: CS2 from half-time on, a player of several battles, a game that never changes ends. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("location", { search: "" }));

import { FigureReplay } from "../figures/replay";
import { castSource } from "../insights/cast/source";
import { matchesOf } from "../match/matches";
import { unitColor } from "../render/colors";
import { useStore } from "../state/store";
import type { Dataset } from "../state/types";
import { findEngagements } from "../ui/replay/engagements";
import { unitsInPlay, unitsOf } from "../ui/replay/units";
import { DatasetBuilder } from "./builder";
import { showTeamsAt, showTeamsOf } from "./sessionTeams";
import { TrackCursor } from "./tracks";

/** One session a round or battle: who plays on which side in it. */
type Game = { session: string; sides: Record<string, string> }[];

const swap = (s: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(s).map(([k, v]) => [k, v === "CT" ? "T" : "CT"]),
  );
const FIRST = { ann: "CT", bob: "CT", cid: "T", dan: "T" };
/** Two rounds a half, then two overtime halves of a round each: the sides change at each. */
const CS2: Game = [
  FIRST,
  FIRST,
  swap(FIRST),
  swap(FIRST),
  FIRST,
  swap(FIRST),
].map((sides, i) => ({ session: `match #0${i + 1}`, sides }));
/** Three battles: `me` always an ally, `eve` with me once and against me twice, the others there once. */
const BATTLES: Game = [
  { session: "b1", sides: { me: "ally", eve: "ally", x1: "enemy" } },
  { session: "b2", sides: { me: "ally", eve: "enemy", x2: "ally" } },
  { session: "b3", sides: { me: "ally", x3: "ally", eve: "enemy" } },
];
const FIXED: Game = [
  { session: "r1", sides: { ann: "red", bob: "blue" } },
  { session: "r2", sides: { ann: "red", bob: "blue" } },
];

/** The game as the loader builds it: ten seconds a session, one after another; in each every person shoots the last of the other side. */
function load(game: Game, blankFirst = false): Dataset {
  const b = new DatasetBuilder();
  const persons: string[] = [];
  const teams: string[] = blankFirst ? [""] : [];
  const at = (list: string[], v: string) =>
    list.includes(v) ? list.indexOf(v) : list.push(v) - 1;
  const time: number[] = [];
  const pid: number[] = [];
  const tid: number[] = [];
  const sid: number[] = [];
  const event: number[] = [];
  const other: number[] = [];
  const others = ["", ...new Set(game.flatMap((g) => Object.keys(g.sides)))];
  game.forEach((g, s) => {
    const who = Object.entries(g.sides);
    for (let t = 0; t < 10; t++)
      for (const [name, side] of who) {
        const fires = t === 5;
        time.push(s * 10 + t);
        pid.push(at(persons, name));
        tid.push(blankFirst && t === 0 ? 0 : at(teams, side));
        sid.push(s);
        event.push(fires ? 1 : 0);
        other.push(
          fires
            ? others.indexOf(who.filter(([, o]) => o !== side).at(-1)![0])
            : 0,
        );
      }
  });
  const n = time.length;
  b.append({
    rows: n,
    px: Float32Array.from(pid, (p, i) => p * 100 + time[i]),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    time: Float64Array.from(time),
    timeIsAbsolute: false,
    rejected: 0,
    yaw: null,
    pitch: null,
    personLabels: persons,
    personIds: Uint32Array.from(pid),
    teamLabels: teams,
    teamIds: Uint32Array.from(tid),
    sessionLabels: game.map((g) => g.session),
    sessionIds: Uint32Array.from(sid),
    attrs: [
      {
        name: "event",
        kind: "category",
        data: Uint32Array.from(event),
        categories: ["position", "hit"],
      },
      {
        name: "victim",
        kind: "category",
        data: Uint32Array.from(other),
        categories: others,
      },
    ],
  } as never);
  return b.finish("made up");
}

/** Who is on which side, as the unit list and the dataset have it. */
function seen(d: Dataset, session: number) {
  const inPlay = unitsInPlay(d, session, null);
  const list = unitsOf(d).units.filter((u) => !inPlay || inPlay.has(u.key));
  return Object.fromEntries(
    list.map((u) => {
      const p = d.personLabels.indexOf(u.name);
      expect(u.team).toBe(d.personTeam![p]);
      return [u.name, d.teamLabels[u.team]];
    }),
  );
}

beforeEach(() => useStore.setState(useStore.getInitialState(), true));

describe("the side of each person", () => {
  for (const [name, game] of [
    ["CS2 through half-time and overtime", CS2],
    ["several battles", BATTLES],
    ["a game with fixed sides", FIXED],
  ] as const)
    it(`is that of the session shown: ${name}`, () => {
      useStore.getState().setDataset(load(game));
      // As the viewer has it: a game whose teams are no sides of the map has them lined up (`teamSides.ts`).
      const d = useStore.getState().dataset!;
      const truth = (s: number) => {
        const out: Record<string, string> = {};
        for (let r = 0; r < d.count; r++)
          if (d.sessionId![r] === s)
            out[d.personLabels[d.personId![r]]] = d.teamLabels[d.teamId![r]];
        return out;
      };
      if (game === CS2) expect(truth(2)).toEqual(CS2[2].sides);
      // There and back again, so nothing of the session before is left.
      for (const s of [...game.keys(), ...[...game.keys()].reverse()]) {
        useStore.getState().patchTeam({ session: s });
        expect(seen(d, s), game[s].session).toEqual(truth(s));
        // Everyone has a place of their own in the team, so a shade of their own.
        const shades = d.personLabels.map((_, p) => String(unitColor(d, p)));
        expect(new Set(shades).size).toBe(shades.length);
      }
    });

  it("is the load's own with no session picked, and in a game with fixed sides always the same arrays", () => {
    const d = load(CS2);
    const own = d.personTeam;
    expect(showTeamsOf(d, 2)).toBe(true);
    expect(d.personTeam).not.toBe(own);
    // The next round of the same half: nothing to colour again.
    expect(showTeamsOf(d, 3)).toBe(false);
    expect(showTeamsOf(d, -1)).toBe(true);
    expect(d.personTeam).toBe(own);
    const f = load(FIXED);
    const kept = f.personTeam;
    expect([showTeamsOf(f, 1), showTeamsOf(f, 0)]).toEqual([false, false]);
    expect(f.personTeam).toBe(kept);
  });

  it("follows the rounds where a whole match plays as one, and not battles laid over each other", () => {
    const d = load(CS2);
    const ann = () => d.teamLabels[d.personTeam![0]];
    const at = (t: number) => (showTeamsAt(d, t), ann());
    expect([5, 25, 35, 45, 55, 15].map(at)).toEqual([
      "CT",
      "T",
      "T",
      "CT",
      "T",
      "CT",
    ]);
    const b = load(BATTLES);
    b.sessionStart = Float64Array.of(0, 0, 0) as never;
    b.sessionEnd = Float64Array.of(29, 29, 29) as never;
    const own = b.personTeam;
    expect(showTeamsAt(b, 25)).toBe(false);
    expect(b.personTeam).toBe(own);
  });

  it("is not the empty one of a row before the team was known", () => {
    const d = load(CS2, true);
    expect(d.teamLabels).toContain("");
    showTeamsOf(d, 0);
    expect(d.teamLabels[d.personTeam![0]]).toBe("CT");
    showTeamsOf(d, 2);
    expect(d.teamLabels[d.personTeam![0]]).toBe("T");
  });

  it("changes the tracks' colours and the figures' symbols with it", () => {
    const d = load(CS2);
    const cursor = new TrackCursor(d);
    const fr = new FigureReplay();
    const look = (s: number) => {
      showTeamsOf(d, s);
      cursor.setSession(s);
      cursor.update(s * 10 + 5);
      const row = s * 10 * 4;
      return [
        cursor
          .personColor(0)
          .map((v) => v.toFixed(3))
          .join(),
        fr.wordOf(d, row, null),
      ];
    };
    const first = look(0);
    const second = look(2);
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    // Overtime's first half: as the match began.
    expect(look(4)).toEqual(first);
  });

  it("is that of the match the caster tells, whichever is shown", () => {
    const d = load(BATTLES);
    const eve = () =>
      matchesOf(d).entries.map((m) => {
        const p = castSource(d, m)!.players.find((x) => x.name === "eve")!;
        return d.teamLabels[p.team];
      });
    expect(eve()).toEqual(["ally", "enemy", "enemy"]);
    showTeamsOf(d, 2);
    expect(eve()).toEqual(["ally", "enemy", "enemy"]);
  });

  it("tells who fought whom in every session, whichever is shown", () => {
    const run = (d: Dataset) => {
      const g = findEngagements(d);
      for (;;) {
        const r = g.next();
        if (r.done) {
          // A pair has one in each session they fought in.
          const hits: Record<string, number> = {};
          for (const x of r.value.exchanges) {
            const pair = `${d.personLabels[x.a]}-${d.personLabels[x.b]}`;
            hits[pair] = (hits[pair] ?? 0) + x.byA + x.byB;
          }
          return hits;
        }
      }
    };
    const d = load(CS2);
    const all = run(d);
    // `ann` hits `dan` in each of the six rounds.
    expect(all["ann-dan"]).toBe(6);
    showTeamsOf(d, 2);
    expect(run(d)).toEqual(all);
    // `eve` hits `me` or is hit by them in the two battles they are enemies in, not in the one they are allies in.
    const b = load(BATTLES);
    const enemies = run(b);
    expect(enemies["me-eve"]).toBe(2);
    showTeamsOf(b, 1);
    expect(run(b)).toEqual(enemies);
  });
});
