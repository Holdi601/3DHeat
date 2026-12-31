import { describe, expect, it } from 'vitest';
import type { ModelLevel } from '../render/level';
import type { AttributeColumn, Dataset } from '../state/types';
import { analyseTeam } from './analyse';
import { momentsOf, rowsAt } from './client';
import { cropLevel, joinShape } from './crop';
import { inputOf } from './input';
import { teamLines } from './lines';
import { momentsIn } from './moments';
import { expandStats, keptColumn } from '../data/packed';
import { doorName, kindOfEvent, readRows, teamDataThere, type Rows } from './read';
import { room } from './synth';
import { S_CROUCH, S_DOWN, S_PRONE, S_SURRENDERED, type Finding } from './types';

const run = <T,>(g: Generator<unknown, T, void>): T => {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
};

interface Row {
  t: number;
  who: string;
  event?: string;
  target?: string;
  object?: string;
  other?: string;
  missKind?: string;
  kind?: string;
  surrendered?: number;
  ai?: number;
  angle?: number;
  stance?: string;
  crouch?: number;
  prone?: number;
  x?: number;
}
/** A made-up mission in centimetres that only says a person is 60 wide. */
function table(rows: Row[]): Dataset {
  const n = rows.length;
  const people = [...new Set(rows.map((r) => r.who))];
  const cat = (name: string, of: (r: Row) => string): AttributeColumn => {
    const categories = [...new Set(['', ...rows.map(of)])];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => categories.indexOf(of(r))), categories, min: 0, max: categories.length } as unknown as AttributeColumn;
  };
  const nr = (name: string, of: (r: Row) => number) => ({ name, kind: 'number', data: Float32Array.from(rows, of), min: 0, max: 1 }) as unknown as AttributeColumn;
  return {
    id: `t${Math.random()}`,
    name: 't',
    count: n,
    px: Float32Array.from(rows, (r) => (r.x ?? 0) * 100),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    time: Float32Array.from(rows, (r) => r.t),
    timeRange: [0, 100],
    timeSorted: true,
    personId: Uint32Array.from(rows, (r) => people.indexOf(r.who)),
    personLabels: people,
    teamLabels: [],
    sessionId: null,
    entitySize: 60,
    attrs: [cat('event', (r) => r.event ?? 'position'), cat('target', (r) => r.target ?? ''), cat('object', (r) => r.object ?? ''), cat('other', (r) => r.other ?? ''), cat('missKind', (r) => r.missKind ?? ''), cat('kind', (r) => r.kind ?? 'officer'), nr('surrendered', (r) => r.surrendered ?? 0), nr('ai', (r) => r.ai ?? 0), nr('doorAngle', (r) => r.angle ?? 0), cat('stance', (r) => r.stance ?? 'standing'), nr('crouch', (r) => r.crouch ?? 0), nr('prone', (r) => r.prone ?? 0)],
  } as unknown as Dataset;
}
const rowsOfMission = (): Row[] => {
  const out: Row[] = [];
  for (let t = 0; t <= 10; t += 0.5) out.push({ t, who: 'Ann', x: t }, { t, who: 'Bot', ai: 1, x: 1 }, { t, who: 'Sus', kind: 'suspect', surrendered: t > 5 ? 1 : 0, x: 5 }, { t, who: 'Civ', kind: 'civilian', x: 7 });
  out.push({ t: 7, who: 'Ann', event: 'shot' }, { t: 7.05, who: 'Sus', kind: 'suspect', event: 'hit', target: 'Ann' }, { t: 7.1, who: 'Ann', event: 'kill', target: 'Sus' }, { t: 2, who: 'Ann', event: 'door_open', object: 'Door_A 2147' });
  return out.sort((a, b) => a.t - b.t);
};

describe('the rows of a mission', () => {
  const d = table(rowsOfMission());
  const rows = run(readRows(d, -1))!;
  const { input, source } = inputOf(rows);

  it('knows a shooter by its columns, and its events by many names', () => {
    expect(teamDataThere(d)).toBe(true);
    expect(teamDataThere(null)).toBe(false);
    expect(['position', 'shot_fired', 'Hurt', 'player_death', 'incapacitate', 'reload'].map(kindOfEvent)).toEqual(['position', 'shot', 'hurt', 'death', 'down', null]);
    expect(doorName('Door_A 2147')).toBe('Door_A');
  });

  it('reads centimetres as metres', () => {
    expect(rows.upm).toBe(100);
    const last = input.tracks[0].find((t) => input.people[t.person].name === 'Ann')!;
    expect(last.p[last.p.length - 3]).toBeCloseTo(10, 3);
  });

  it('judges the police only, tells civilians and the game\'s own people apart', () => {
    const by = (n: string) => input.people.find((p) => p.name === n)!;
    expect(by('Civ').role).toBe('civilian');
    expect(by('Bot').ai).toBe(true);
    expect(by('Ann').ai).toBeUndefined();
    expect(input.judged).toEqual([by('Ann').side]);
    expect(source).toHaveLength(4);
  });

  it('the same where officers and suspects are the teams and no column says so', () => {
    const q = table(rowsOfMission());
    const kind = q.attrs.find((a) => a.name === 'kind')!;
    const teams = kind.categories!;
    const split = { ...q, attrs: q.attrs.filter((a) => a !== kind), teamLabels: teams, teamId: Uint8Array.from(kind.data as Uint32Array), personTeam: null } as unknown as Dataset;
    const { input: got } = inputOf(run(readRows(split, -1))!);
    expect(got.judged.map((s) => got.sides[s])).toEqual(['officer']);
    expect(got.people.find((p) => p.name === 'Civ')!.role).toBe('civilian');
  });

  it('a hit told by who was hit is turned round, a death puts the person down', () => {
    const hit = input.events.find((e) => e.kind === 'hit')!;
    expect([input.people[hit.by].name, input.people[hit.to].name]).toEqual(['Ann', 'Sus']);
    const sus = input.tracks[0].find((t) => input.people[t.person].name === 'Sus')!;
    expect(sus.state[sus.state.length - 1] & S_DOWN).toBeTruthy();
    expect(sus.state[0]).toBe(0);
    expect(sus.state[12] & S_SURRENDERED).toBeTruthy();
    expect(input.events.find((e) => e.kind === 'doorOpen')?.door).toBe('Door_A');
  });

  it("a door's own rows count without anybody named: its angle says open or shut", () => {
    const doors = [{ t: 1, who: '', kind: 'object', event: 'doorState', object: 'Door_B', angle: -45 }, { t: 3, who: '', kind: 'object', event: 'doorState', object: 'Door_B', angle: 0 }];
    const i2 = inputOf(run(readRows(table([...rowsOfMission(), ...doors].sort((a, b) => a.t - b.t)), -1))!).input;
    expect(i2.events.filter((e) => e.door === 'Door_B').map((e) => [e.t, e.kind, e.by])).toEqual([[1, 'doorOpen', -1], [3, 'doorClose', -1]]);
    expect(i2.people).toHaveLength(4);
  });

  // A converter that began to write near misses put their person in `other`: every hit lost its shooter, every door its name.
  it('takes the other person row by row, and nobody a shot only nearly hit', () => {
    const base = rowsOfMission().map((r) => (r.event === 'door_open' ? { ...r, object: '', target: 'Door_A 2147' } : r.event === 'shot' ? { ...r, other: 'Civ', missKind: 'past' } : r));
    const r = run(readRows(table(base), -1))!;
    const i2 = inputOf(r).input;
    const name = (p: number) => i2.people[p]?.name;
    const hit = i2.events.find((e) => e.kind === 'hit')!;
    expect([name(hit.by), name(hit.to)]).toEqual(['Ann', 'Sus']);
    expect(i2.events.find((e) => e.kind === 'doorOpen')?.door).toBe('Door_A');
    expect(name(i2.events.find((e) => e.kind === 'shot')!.to)).toBeUndefined();
    // A table with `other` alone (a CS2 demo's) is read by it.
    const only = rowsOfMission().map(({ target, ...x }) => ({ ...x, other: target }));
    const i3 = inputOf(run(readRows(table(only), -1))!).input;
    const h3 = i3.events.find((e) => e.kind === 'hit')!;
    expect([i3.people[h3.by].name, i3.people[h3.to].name]).toEqual(['Ann', 'Sus']);
  });

  it('knows who crouches or lies, by a word or by a flag, and how far a door is turned', () => {
    const at: Row[] = [];
    for (let t = 0; t <= 4; t += 0.5) at.push({ t, who: 'Ann' }, { t, who: 'Ben', stance: 'crouching' }, { t, who: 'Cid', crouch: 1 }, { t, who: 'Dan', crouch: 0.2 }, { t, who: 'Eve', prone: 1 });
    at.push({ t: 1, who: 'Ann', event: 'shot' }, { t: 2, who: 'Ann', event: 'doorState', object: 'Door_A', angle: -90, x: 3 });
    const got = inputOf(run(readRows(table(at.sort((a, b) => a.t - b.t)), -1))!).input;
    const state = Object.fromEntries(got.tracks[0].map((tr) => [got.people[tr.person].name, tr.state[0]]));
    expect(state).toEqual({ Ann: 0, Ben: S_CROUCH, Cid: S_CROUCH, Dan: 0, Eve: S_PRONE });
    const door = got.events.find((e) => e.kind === 'doorOpen')!;
    expect(door.turn).toBeCloseTo(-Math.PI / 2);
    expect(door.hinge![0]).toBeCloseTo(3);
  });

  // `data[row]` unpacks a column whole: 25 of them in the first step held a frame for 267 ms on a real mission.
  it('reads packed columns by row and unpacks none', () => {
    const plain = table(rowsOfMission());
    const packed = { ...plain, id: 'packed', attrs: plain.attrs.map((a) => ({ ...a })) } as Dataset;
    packed.attrs = plain.attrs.map((a) => {
      const { data, ...base } = a;
      const at = { bits: new Uint32Array(Math.ceil(data.length / 32)), before: new Uint32Array(Math.ceil(data.length / 32)) };
      const values: number[] = [];
      for (let i = 0; i < data.length; i++) {
        if (!(i & 31)) at.before[i >> 5] = values.length;
        if (data[i]) (at.bits[i >> 5] |= 1 << (i & 31)), values.push(data[i]);
      }
      return keptColumn(base, data.length, { kind: 'sparse', rest: 0, at, values: a.kind === 'number' ? Float32Array.from(values) : Uint8Array.from(values) });
    });
    const made = expandStats.made;
    const [one, two] = [plain, packed].map((x) => run(readRows(x, -1))!);
    expect(expandStats.made).toBe(made);
    expect(two).toEqual(one);
  });

  it('without a kill to go by, whoever fired just before a hit is the shooter', () => {
    const i2 = inputOf(run(readRows(table(rowsOfMission().filter((r) => r.event !== 'kill')), -1))!).input;
    const hit = i2.events.find((e) => e.kind === 'hit')!;
    expect([i2.people[hit.by].name, i2.people[hit.to].name]).toEqual(['Ann', 'Sus']);
  });

  it('a hit told by the shooter stays as it is', () => {
    const r2 = rowsOfMission().map((r) => (r.event === 'hit' ? { ...r, who: 'Ann', kind: 'officer', target: 'Sus' } : r));
    const i2 = inputOf(run(readRows(table(r2), -1))!).input;
    const hit = i2.events.find((e) => e.kind === 'hit')!;
    expect(i2.people[hit.by].name).toBe('Ann');
  });
});

describe('who comes back after a death', () => {
  /** Bob dies at 3; what the table says of his return at 8 is `how`. Ann dies beside him at 20. */
  const states = (how: Partial<Row>, health: boolean, kill = 'death') => {
    const at: (Row & { hp?: number })[] = [];
    for (let t = 0; t <= 30; t += 0.5) {
      at.push({ t, who: 'Ann', x: 0 }, { t, who: 'Sus', kind: 'suspect', x: 20 });
      if (t < 3 || t >= 8 || health) at.push({ t, who: 'Bob', x: 4, hp: t >= 3 && t < 8 ? 0 : 1 });
    }
    if (kill === 'death') at.push({ t: 3, who: 'Bob', event: 'death', target: 'Sus', x: 4, hp: 0 }, { t: 20, who: 'Ann', event: 'death', target: 'Sus', x: 0, hp: 0 });
    else at.push({ t: 3, who: 'Sus', kind: 'suspect', event: 'kill', target: 'Bob', x: 20 }, { t: 20, who: 'Sus', kind: 'suspect', event: 'kill', target: 'Ann', x: 20 });
    if (how.event) at.push({ t: 8, who: 'Bob', x: 4, ...how });
    at.sort((a, b) => a.t - b.t);
    const d = table(at);
    if (health) (d.attrs as unknown[]).push({ name: 'health', kind: 'number', data: Float32Array.from(at, (r) => r.hp ?? 1), min: 0, max: 1 });
    const { input } = inputOf(run(readRows(d, -1))!);
    const tr = input.tracks[0].find((x) => input.people[x.person].name === 'Bob')!;
    const down = [...tr.t].filter((_, i) => tr.state[i] & S_DOWN);
    return { down, untraded: analyseTeam(input, null).findings.filter((f) => f.kind === 'untraded' && input.people[f.people[0]].name === 'Ann').length };
  };
  it('is up again from the row that says so: a return, or health', () => {
    const spawned = states({ event: 'respawn' }, false);
    expect(spawned.down.filter((t) => t >= 8)).toEqual([]);
    expect(spawned.untraded).toBe(1);
    const healed = states({}, true);
    expect(healed.down).toEqual([3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5]);
    expect(healed.untraded).toBe(1);
    // A table of kills by the shooter, with returns.
    expect(states({ event: 'spawn' }, false, 'kill').down.filter((t) => t >= 8)).toEqual([]);
  });
  it('stays down where nothing says anybody comes back', () => {
    const { down, untraded } = states({}, false, 'kill');
    expect(down[0]).toBe(8);
    expect(down[down.length - 1]).toBe(30);
    expect(untraded).toBe(0);
  });
});

it('sides that swap at half-time make two teams of the same people, a round each', () => {
  const n = 8;
  const rows: Rows = {
    n,
    t: Float32Array.from([0, 1, 0, 1, 50, 51, 50, 51]),
    p: new Float32Array(n * 3),
    yaw: new Float32Array(n),
    pitch: new Float32Array(n),
    person: Uint32Array.from([0, 0, 1, 1, 0, 0, 1, 1]),
    side: Uint16Array.from([0, 0, 1, 1, 1, 1, 0, 0]),
    round: Uint16Array.from([0, 0, 0, 0, 1, 1, 1, 1]),
    kind: new Uint8Array(n),
    other: new Int32Array(n).fill(-1),
    door: new Int32Array(n).fill(-1),
    turn: new Float32Array(n).fill(NaN),
    state: new Uint8Array(n),
    hold: new Uint8Array(n),
    ai: new Uint8Array(n),
    names: ['A', 'B'],
    sides: [{ name: 'CT', word: null }, { name: 'T', word: null }],
    doorNames: [],
    back: [],
    rounds: [{ id: 0, label: '1', t0: 0, t1: 40 }, { id: 1, label: '2', t0: 40, t1: 90 }],
    sessionOf: [0, 1],
    hasStates: false,
    hasHold: false,
    upm: 1,
  };
  const { input, source } = inputOf(rows);
  expect(input.people.map((p) => `${p.name}${p.side}`)).toEqual(['A0', 'B1', 'A1', 'B0']);
  expect(source).toEqual([0, 1, 0, 1]);
  expect(input.judged.sort()).toEqual([0, 1]);
  expect(input.tracks.map((l) => l.length)).toEqual([2, 2]);
});

describe('the level near the people', () => {
  const near = run(readRows(table(rowsOfMission()), -1))!;
  const s = room({ leaf: 'D' });
  /** The room in centimetres, its door leaf a part of its own, and a far copy nobody comes near. */
  const level = (o: { runs: boolean; plants?: boolean }): ModelLevel => {
    const leaf = s.leaves[0].tris;
    const nv = s.vertices.length / 6;
    const v = new Float32Array(s.vertices.length * 2 + (leaf.length / 3) * 6);
    for (let i = 0; i < nv; i++) for (let c = 0; c < 3; c++) {
      v[i * 6 + c] = s.vertices[i * 6 + c] * 100;
      v[(nv + i) * 6 + c] = s.vertices[i * 6 + c] * 100 + (c === 0 ? 1e5 : 0);
    }
    for (let i = 0; i < leaf.length / 3; i++) for (let c = 0; c < 3; c++) v[(nv * 2 + i) * 6 + c] = leaf[i * 3 + c] * 100;
    const structureIndices = Uint32Array.from({ length: v.length / 6 }, (_, i) => i);
    const T = nv / 3;
    const one = { vertices: Float32Array.from([0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0]), indices: Uint32Array.from([0, 1, 2]), glass: 0 };
    return {
      vertices: v,
      indices: new Uint32Array(0),
      structureIndices,
      partNames: ['structure:walls', 'structure:made-up door D'],
      partRuns: o.runs ? { ground: null, structure: Uint32Array.from([0, T * 2, 1, T * 2 + leaf.length / 9]), water: null } : null,
      partBounds: Float32Array.from([-420, -20, -620, 1e5 + 420, 300, 620, -50, 0, -3, 50, 210, 3]),
      ...(o.plants
        ? {
            plants: {
              entries: 2,
              firstStructure: 1,
              entryKind: Uint32Array.from([0, 1]),
              entryFirst: Uint32Array.from([0, 1]),
              entryCount: Uint32Array.from([1, 2]),
              kinds: [{ lods: [one] }, { lods: [one] }],
              // A bush, a placed wall near the people, one far away.
              instances: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 200, 0, 1, 0, 0, 0, 0, 1, 300, 1, 0, 0, 1e5, 0, 1, 0, 0, 0, 0, 1, 0]),
            },
          }
        : {}),
    } as unknown as ModelLevel;
  };

  it('keeps what is near in metres, the far copy out, the door apart: by its runs and, simplified, by its box', () => {
    for (const runs of [true, false]) {
      const shape = joinShape(run(cropLevel(level({ runs }), near))!);
      expect(shape.leaves.map((l) => l.name)).toEqual(['D']);
      expect(shape.leaves[0].tris.length).toBe(s.leaves[0].tris.length);
      expect(shape.indices.length).toBe(s.indices.length);
      expect(Math.max(...shape.vertices)).toBeLessThan(10);
    }
  });

  // One array grown and cut to length was copied whole in single frames: 180 ms on a real mission.
  it('hands a big level over in pieces of one size, which joined are the level', () => {
    const n = 150_001;
    const v = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) v[i * 6] = (i % 700) / 100;
    const ix = Uint32Array.from({ length: (n - 2) * 3 }, (_, i) => Math.floor(i / 3) + (i % 3));
    const p = run(cropLevel({ vertices: v, indices: new Uint32Array(0), structureIndices: ix } as unknown as ModelLevel, { ...near, upm: 1 }))!;
    expect(p.vertices.length).toBeGreaterThan(2);
    expect(Math.max(...p.vertices.map((a) => a.length), ...p.indices.map((a) => a.length))).toBeLessThan(400_000);
    const s2 = joinShape(p);
    expect(s2.vertices.length).toBe(n * 6);
    expect(s2.indices.length).toBe(ix.length);
    let wrong = 0;
    for (let i = 0; i < ix.length; i++) if (s2.vertices[s2.indices[i] * 6] !== v[ix[i] * 6]) wrong++;
    expect(wrong).toBe(0);
    // Sent ahead a piece at a time it is the same, and the page keeps the last ones only.
    const ahead: (Float32Array | Uint32Array)[] = [];
    const rest = run(cropLevel({ vertices: v, indices: new Uint32Array(0), structureIndices: ix } as unknown as ModelLevel, { ...near, upm: 1 }, (x) => ahead.push(x)))!;
    expect([rest.vertices.length, rest.indices.length]).toEqual([1, 1]);
    const s3 = joinShape({ ...rest, vertices: [...ahead.filter((x) => x instanceof Float32Array), ...rest.vertices], indices: [...ahead.filter((x) => x instanceof Uint32Array), ...rest.indices] });
    expect(s3).toEqual(s2);
  });

  // A simplified level keeps no runs: every triangle was held against every door's box, 80 ms in one step.
  it('a level of many doors without runs is cut in short steps, each leaf with its door', () => {
    const doors = 150;
    const tris = 120_000;
    const v = new Float32Array(tris * 3 * 6);
    const pb = new Float32Array((doors + 1) * 6);
    pb.set([-10, 0, -10, 700, 300, 700], 0);
    for (let p = 1; p <= doors; p++) pb.set([p * 4, 0, 0, p * 4 + 2, 200, 10], p * 6);
    for (let t = 0; t < tris; t++) {
      // One in ten in a door's box, the others beside.
      const p = 1 + (t % doors);
      const z = Math.floor(t / doors) % 10 ? 300 : 5;
      for (let c = 0; c < 3; c++) v.set([p * 4 + 0.5 + c * 0.4, 50 + c * 10, z], (t * 3 + c) * 6);
    }
    const lvl = { vertices: v, indices: new Uint32Array(0), structureIndices: Uint32Array.from({ length: tris * 3 }, (_, i) => i), partNames: ['structure:walls', ...Array.from({ length: doors }, (_, i) => `structure:made-up door N${i + 1}`)], partRuns: null, partBounds: pb } as unknown as ModelLevel;
    const g = cropLevel(lvl, near);
    const ms: number[] = [];
    let r;
    do {
      const a = performance.now();
      r = g.next();
      ms.push(performance.now() - a);
    } while (!r.done);
    const leaves = r.value!.leaves;
    expect(leaves).toHaveLength(doors);
    expect(leaves.reduce((n, l) => n + l.tris.length / 9, 0)).toBe(tris / 10);
    for (const l of leaves) {
      const p = Number(l.name.slice(1));
      expect(l.tris[0]).toBeCloseTo((p * 4 + 0.5) / 100, 4);
    }
    // Most steps: a busy machine may hold any single one.
    expect(ms.sort((a, b) => a - b)[ms.length >> 1]).toBeLessThan(8);
  });

  // 256 of them were tried between two looks at the clock: 97 ms in one step.
  it('ground in triangles hundreds of metres wide is cut in short steps too', () => {
    const tris = 4000;
    const v = new Float32Array(tris * 3 * 6);
    // 600 m wide, 5 km off, at the people's height.
    for (let t = 0; t < tris; t++) [[0, 0], [600, 0], [0, 600]].forEach(([x, z], c) => v.set([(5000 + x) * 100, 0, (5000 + z) * 100], (t * 3 + c) * 6));
    const g = cropLevel({ vertices: v, indices: Uint32Array.from({ length: tris * 3 }, (_, i) => i) } as unknown as ModelLevel, near);
    const ms: number[] = [];
    let r;
    do {
      const a = performance.now();
      r = g.next();
      ms.push(performance.now() - a);
    } while (!r.done);
    expect(r.value!.indexCount).toBe(0);
    expect(ms.sort((a, b) => a - b)[ms.length >> 1]).toBeLessThan(8);
  });

  it('keeps panes apart from the walls: one sees through them and walks into them', () => {
    const cut = (structureGlass: number, glass: number) => {
      const l = level({ runs: false, plants: true });
      (l.plants as unknown as { kinds: { lods: { glass: number }[] }[] }).kinds[1].lods[0].glass = glass;
      return joinShape(run(cropLevel({ ...l, partNames: [], structureGlass } as unknown as ModelLevel, near))!);
    };
    const [solid, panes] = [cut(0, 0), cut(36, 3)];
    expect(solid.glass!.length).toBe(0);
    expect(panes.glass!.length).toBe(36 + 3);
    expect(panes.indices.length).toBe(solid.indices.length - 39);
    expect(Math.max(...panes.glass!) * 6).toBeLessThan(panes.vertices.length);
  });

  it('takes the walls a level places many times each at its place, and no plants', () => {
    const shape = joinShape(run(cropLevel(level({ runs: true, plants: true }), near))!);
    expect(shape.indices.length).toBe(s.indices.length + 3);
    const at = shape.indices[shape.indices.length - 3] * 6;
    expect([...shape.vertices.slice(at, at + 3)]).toEqual([2, 0, 3]);
  });
});

const finding = (o: Partial<Finding>): Finding => ({ id: 'x', kind: 'entry', tone: 'fact', round: 0, t: 0, t0: 0, t1: 0, side: 0, people: [0], facts: {}, numbers: [], marks: [], at: [0, 0, 0], weight: 1, ...o });

describe('on the time bar and in the world', () => {
  it('a moment with three findings is one stop; between teams plain entries are none', () => {
    const list = [finding({ t: 1 }), finding({ t: 1, kind: 'openAngle', tone: 'look' }), finding({ t: 5, kind: 'trade', tone: 'good' }), finding({ t: 9, kind: 'firstShot' })];
    expect(momentsOf(list, false)).toEqual([0, 2]);
    expect(momentsOf(list, true)).toEqual([1, 2]);
  });

  it('keeps to the round played and to its own recording', () => {
    const d = table(rowsOfMission());
    const m = { of: d, times: Float64Array.from([1, 2, 3]), rows: Int32Array.from([4, 5, 6]), sessions: Int32Array.from([0, 1, 0]) };
    expect([...momentsIn(m, d, 0).times]).toEqual([1, 3]);
    expect([...momentsIn(m, d, -1).rows]).toEqual([4, 5, 6]);
    expect(momentsIn(m, table(rowsOfMission()), 0).times).toHaveLength(0);
  });

  it('finds the row of the person at the moment', () => {
    const d = table(rowsOfMission());
    const [row] = run(rowsAt(d, [finding({ t: 4, people: [0] })], [d.personLabels.indexOf('Sus')]));
    expect(d.time![row]).toBeCloseTo(4);
    expect(d.personLabels[d.personId![row]]).toBe('Sus');
  });

  it('draws an open angle as rays from the doorway to its rim, none past it, and the numbers as words', () => {
    const f = finding({ marks: [{ kind: 'angle', from: [0, 1.5, 0], rim: [[-2, 1.5, -4], [0, 1.5, -4], [2, 1.5, -1]], tone: 'look' }, { kind: 'number', at: [1, 2, 3], n: 2, person: 0 }] });
    const { lines, tags } = teamLines(f, 100);
    expect(tags).toMatchObject([{ x: 100, y: 200, z: 300, text: '2' }]);
    let far = 0;
    for (let i = 0; i < lines!.count; i++) far = Math.max(far, Math.hypot(lines!.data[i * 7], lines!.data[i * 7 + 2]));
    expect(far).toBeLessThanOrEqual(Math.hypot(200, 400) + 3);
    expect(lines!.count).toBeGreaterThan(20);
  });
});
