import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CROUCH,
  DROP,
  F_CROUCH,
  JUMP,
  parseMoveMap,
  type MoveMap,
} from "./format";
import {
  cs2Profile,
  edgeSeconds,
  nearestSpot,
  obsIndex,
  pathTo,
  placeOf,
  route,
  seenBetween,
  seenFromStart,
  spotX,
  spotZ,
} from "./route";
import { answer, classSpeed, fieldFor, profileFor, sourceSpots } from "./query";
import { bandColor, bandWidth, buildMoveOverlay } from "./overlay";

/** The CS2 tool's made-up level and what it computes on it (heat3d_cs2 tools/movemap_parity.py). */
const BIN = readFileSync(
  new URL("./fixtures/movemap-parity.movemap.bin", import.meta.url),
);
const WANT = JSON.parse(
  readFileSync(
    new URL("./fixtures/movemap-parity.json", import.meta.url),
    "utf8",
  ),
) as {
  profile: { speed: number };
  source: { point: number[]; spot: number };
  targets: Record<
    string,
    { point: number[]; spot: number; seconds: number | null; path: number[] }
  >;
  edges: { length: number; dy: number; kind: number; seconds: number }[];
  reached: number;
  spots: number;
  extra: number;
  observed: {
    spots: number;
    transits: number;
    places: string[];
    keys: number[];
    fastestAllT: number[];
    countAllT: number[];
  };
};

async function load(): Promise<MoveMap> {
  return parseMoveMap(
    BIN.buffer.slice(BIN.byteOffset, BIN.byteOffset + BIN.byteLength),
  );
}

describe("movement map file", () => {
  it("reads the fixture the CS2 tool wrote", async () => {
    const m = await load();
    expect(m.head.format).toBe("3dheat-movemap");
    expect(m.y.length).toBe(WANT.spots);
    expect(m.exFrom.length).toBe(WANT.extra);
    expect(m.obs?.keys.length).toBe(WANT.observed.spots);
    expect([...m.obs!.keys]).toEqual(WANT.observed.keys);
    expect(m.obs!.places).toEqual(WANT.observed.places);
    expect(m.obs!.transits.length).toBe(WANT.observed.transits);
  });

  it("refuses what is no movement map and a newer version", async () => {
    await expect(
      parseMoveMap(new TextEncoder().encode("not a movemap at all, no").buffer),
    ).rejects.toThrow();
    const newer = new Uint8Array(BIN);
    newer[8] = 99;
    await expect(parseMoveMap(newer.buffer)).rejects.toThrow(/version/);
  });
});

describe("times over the map (parity with the CS2 tool)", () => {
  it("prices each kind of link as the tool does", () => {
    const p = cs2Profile(WANT.profile.speed);
    for (const e of WANT.edges)
      expect(edgeSeconds(e.length, e.dy, e.kind, p)).toBeCloseTo(e.seconds, 12);
  });

  it("finds the same spots and the same times", async () => {
    const m = await load();
    const src = nearestSpot(
      m,
      WANT.source.point[0],
      WANT.source.point[1],
      WANT.source.point[2],
    );
    expect(src).toBe(WANT.source.spot);
    const f = route(m, [src], cs2Profile(WANT.profile.speed));
    expect([...f.t].filter(Number.isFinite).length).toBe(WANT.reached);
    for (const [name, c] of Object.entries(WANT.targets)) {
      const s = nearestSpot(m, c.point[0], c.point[1], c.point[2]);
      expect(s, name).toBe(c.spot);
      if (c.seconds === null) expect(Number.isFinite(f.t[s]), name).toBe(false);
      else expect(f.t[s], name).toBeCloseTo(c.seconds, 9);
      // The way: ends where the tool's does, and costs the same (ties may go another way).
      const path = pathTo(f, s);
      expect(path.length > 0, name).toBe(c.seconds !== null);
      if (path.length)
        expect([path[0], path[path.length - 1]]).toEqual([
          c.path[0],
          c.path[c.path.length - 1],
        ]);
    }
  });

  it("climbs the boxes, crouches in the tunnel and drops off the high box", async () => {
    const m = await load();
    const kinds = new Set<number>();
    for (const b of m.links) if (b) kinds.add(b >> 4);
    for (const k of m.exKind) kinds.add(k);
    expect(kinds.has(JUMP) && kinds.has(CROUCH) && kinds.has(DROP)).toBe(true);
    expect(m.flags[nearestSpot(m, 444, 0, 132)] & F_CROUCH).toBe(F_CROUCH);
    const top = nearestSpot(m, 108, 100, 348);
    expect(m.y[top]).toBeCloseTo(100, 3);
    const f = route(m, [top], cs2Profile(250));
    expect(Number.isFinite(f.t[nearestSpot(m, 30, 0, 30)])).toBe(true);
  });
});

describe("what players did", () => {
  it("reads first arrivals from the start with n, and only shows them with enough behind", async () => {
    const m = await load();
    // The square at x 240..288 on the made-up runs (three player-rounds: fewer than minFastest, so not shown as measured).
    const s = nearestSpot(m, 260, 0, 30);
    const i = obsIndex(m, s);
    expect(i).toBeGreaterThanOrEqual(0);
    const seen = seenFromStart(m, s, 0, 0)!;
    expect(seen.n).toBe(WANT.observed.countAllT[i]);
    expect(seen.rawFastest).toBeCloseTo(WANT.observed.fastestAllT[i] / 100, 9);
    expect(seen.fastest).toBeNull();
    expect(seen.median).toBeNull();
    expect(seenFromStart(m, s, 1, 0)!.n).toBe(0);
    expect(m.obs!.places[placeOf(m, s)]).toBe("Bravo");
    const tr = seenBetween(
      m,
      m.obs!.places.indexOf("Alpha"),
      m.obs!.places.indexOf("Bravo"),
      0,
    )!;
    expect(tr.n).toBe(3);
    expect(tr.rawFastest).toBeCloseTo(0.06, 9);
  });

  it("answers from a spawn with the estimate where the demos are thin, saying so", async () => {
    const m = await load();
    const from = { kind: "spawn" as const, origin: 0 };
    expect(sourceSpots(m, from)).toEqual([WANT.source.spot]);
    const f = fieldFor(m, from, cs2Profile(250));
    const a = answer(m, f, from, { x: 260, y: 0, z: 30 }, "all");
    expect(a.headline?.basis).toBe("estimate");
    expect(a.headline?.seconds).toBeCloseTo(a.allowed!, 12);
    expect(a.seen?.n).toBe(3);
    expect(a.source).toBe("pro");
    expect(a.path[0]).toEqual({
      x: spotX(m, WANT.source.spot),
      y: m.y[WANT.source.spot],
      z: spotZ(m, WANT.source.spot),
    });
  });

  it("takes the measured fastest as the headline once enough were seen", async () => {
    const m = await load();
    const s = nearestSpot(m, 260, 0, 30);
    const i = obsIndex(m, s);
    const many = { ...m, obs: { ...m.obs!, count: m.obs!.count.slice() } };
    many.obs.count[i] = m.head.minFastest;
    const from = { kind: "spawn" as const, origin: 0 };
    const a = answer(
      many,
      fieldFor(many, from, cs2Profile(250)),
      from,
      { x: 260, y: 0, z: 30 },
      "all",
    );
    expect(a.headline).toEqual({
      seconds: WANT.observed.fastestAllT[i] / 100,
      basis: "seen",
    });
  });

  it("from a picked spot, heads with the map's time, never a place-to-place time", async () => {
    // Regression: leaving one call-out place and entering the next takes a tenth of a second when they touch; it
    // was the headline for any two spots in them.
    const m = await load();
    const alpha = m.obs!.places.indexOf("Alpha");
    const bravo = m.obs!.places.indexOf("Bravo");
    let start = -1;
    for (let k = 0; k < m.y.length && start < 0; k++)
      if (placeOf(m, k) === alpha) start = k;
    expect(start).toBeGreaterThanOrEqual(0);
    const many = {
      ...m,
      obs: {
        ...m.obs!,
        transits: m.obs!.transits.map((x) =>
          x.a === alpha && x.b === bravo ? { ...x, n: m.head.minFastest } : x,
        ),
      },
    };
    const from = {
      kind: "spot" as const,
      point: { x: spotX(m, start), y: m.y[start], z: spotZ(m, start) },
    };
    const a = answer(
      many,
      fieldFor(many, from, cs2Profile(250)),
      from,
      { x: 260, y: 0, z: 30 },
      "all",
    );
    expect(a.seenBy).toBe("places");
    expect(a.seen?.fastest).toBeCloseTo(0.06, 9);
    expect(a.headline?.basis).toBe("estimate");
    expect(a.headline?.seconds).toBeCloseTo(a.allowed!, 12);
  });
});

describe("class speeds and the picture", () => {
  it("runs a class at its gun speed, everyone at the knife speed with the knife out", () => {
    expect(classSpeed("cs2", "all", false)).toBe(250);
    expect(classSpeed("cs2", "rifle", true)).toBe(250);
    expect(classSpeed("cs2", "rifle", false)).toBe(215);
    expect(classSpeed("cs2", "dmr", false)).toBe(200);
    // A CS2 map in its own units is not converted, whatever its metres per unit.
    expect(classSpeed("cs2", "all", true, 0.0254)).toBe(250);
  });

  it("runs a game without a table of its own at the generic speed in the map's units", async () => {
    // Regression (smoke-fastest-way 2026-12-12): the made-up map (game "test", inches) was crossed at
    // 3.5 inches a second - the generic table's metres a second taken as map units, 39 times too slow.
    const m = await load();
    expect(m.head.game).toBe("test");
    expect(m.head.metresPerUnit).toBeCloseTo(0.0254, 9);
    const mps = classSpeed("test", "all", true);
    expect(classSpeed("test", "all", true, 0.0254)).toBeCloseTo(mps / 0.0254, 9);
    expect(profileFor(m, "all", true).speed).toBeCloseTo(mps / 0.0254, 9);
    // A map in metres keeps metres a second.
    expect(classSpeed("test", "all", true, 1)).toBeCloseTo(mps, 9);
  });

  it("bands the times in whole steps and draws the way", async () => {
    expect(bandWidth(9)).toBe(1);
    expect(bandWidth(20)).toBe(2);
    expect(bandWidth(100)).toBe(10);
    expect(bandColor(1, 4)).not.toEqual(bandColor(0, 4));
    const m = await load();
    const f = route(m, [WANT.source.spot], cs2Profile(250));
    const path = pathTo(f, WANT.targets["far corner"].spot).map((k) => ({
      x: spotX(m, k),
      y: m.y[k],
      z: spotZ(m, k),
    }));
    const ov = buildMoveOverlay(m, f, path);
    expect(ov.tris.count).toBe(WANT.reached * 6);
    expect(ov.lines.count).toBe((path.length - 1) * 2 + 2 * 24 * 2);
  });
});
