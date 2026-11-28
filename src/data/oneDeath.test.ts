import { describe, expect, it } from 'vitest';
import { CANON, canonicalColumns } from './canonical';
import { DeathOnce, repeatDeaths } from './oneDeath';

/**
 * Rows as War Thunder's server replays write a destruction: a `dead` and a
 * `death` row at once, then more `dead` rows while the wreck burns or falls -
 * here one 55 s later, as seen in real replays - with the wreck's position
 * rows at alive 0 until it is removed.
 */
interface Row {
  t: number;
  track: number;
  event: string;
  alive?: number;
}

const DEATHS = /^(death|dead)$/;

function repeats(rows: Row[], withAlive = true): number[] {
  const r = repeatDeaths({
    n: rows.length,
    time: rows.map((x) => x.t),
    alive: withAlive ? rows.map((x) => x.alive ?? NaN) : null,
    track: (i) => rows[i].track,
    isDeath: (i) => DEATHS.test(rows[i].event),
    isRevive: (i) => rows[i].event === 'spawn',
    isPosition: (i) => rows[i].event === 'position',
  });
  return rows.flatMap((_, i) => (r && r[i] ? [i] : []));
}

const positions = (track: number, from: number, to: number, alive: number): Row[] => {
  const out: Row[] = [];
  for (let t = from; t <= to; t += 1) out.push({ t, track, event: 'position', alive });
  return out;
};

describe('one death a destruction', () => {
  it("counts a wreck's further dead rows, even a minute later, as the same death", () => {
    const rows: Row[] = [
      ...positions(1, 0, 9, 1),
      { t: 10, track: 1, event: 'dead' },
      { t: 10, track: 1, event: 'death' },
      { t: 10.3, track: 1, event: 'dead' },
      ...positions(1, 11, 70, 0),
      { t: 25, track: 1, event: 'dead' },
      { t: 65, track: 1, event: 'dead' },
    ];
    const rep = repeats(rows);
    // Every death row but the first is a repeat.
    const deathRows = rows.flatMap((r, i) => (DEATHS.test(r.event) ? [i] : []));
    expect(rep).toEqual(deathRows.slice(1));
  });

  it('counts a death again once the unit lived again: alive, a spawn, or (without an alive column) driving on', () => {
    const alive: Row[] = [{ t: 10, track: 1, event: 'death' }, ...positions(1, 11, 20, 0), ...positions(1, 30, 35, 1), { t: 40, track: 1, event: 'death' }];
    expect(repeats(alive)).toEqual([]);
    const spawn: Row[] = [{ t: 10, track: 2, event: 'death' }, { t: 20, track: 2, event: 'spawn' }, { t: 21, track: 2, event: 'death' }];
    expect(repeats(spawn)).toEqual([]);
    // Without an alive column: a sample 5 s or more after the death is the unit back; one just after is not.
    const noAlive: Row[] = [{ t: 10, track: 3, event: 'death' }, { t: 12, track: 3, event: 'position' }, { t: 13, track: 3, event: 'dead' }, { t: 20, track: 3, event: 'position' }, { t: 30, track: 3, event: 'death' }];
    expect(repeats(noAlive, false)).toEqual([2]);
  });

  it('keeps tracks apart', () => {
    const rows: Row[] = [{ t: 10, track: 1, event: 'death' }, { t: 10, track: 2, event: 'death' }, { t: 11, track: 2, event: 'dead' }];
    expect(repeats(rows)).toEqual([2]);
  });

  it('says the same streamed in time order', () => {
    const once = new DeathOnce(true);
    expect(once.death('a', 10)).toBe(true);
    once.row('a', 12, false, true, 0);
    expect(once.death('a', 25)).toBe(false);
    once.row('a', 30, false, true, 1);
    expect(once.death('a', 40)).toBe(true);
  });
});

describe('the event type column', () => {
  it('says death once for a destruction, the further rows as other', () => {
    const raw = ['position', 'dead', 'death'];
    const ev: number[] = [];
    const time: number[] = [];
    const alive: number[] = [];
    const add = (t: number, e: string, a = NaN) => {
      ev.push(raw.indexOf(e));
      time.push(t);
      alive.push(a);
    };
    for (let t = 0; t < 10; t++) add(t, 'position', 1);
    add(10, 'dead');
    add(10, 'death');
    for (let t = 11; t < 70; t++) add(t, 'position', 0);
    add(25, 'dead');
    add(65, 'dead');
    const n = ev.length;
    const out = canonicalColumns({
      n,
      cats: [{ name: 'event', data: Uint32Array.from(ev), labels: raw }],
      person: new Uint32Array(n),
      session: null,
      time: Float32Array.from(time),
      px: new Float32Array(n),
      py: new Float32Array(n),
      pz: new Float32Array(n),
      units: 1,
      alive: Float32Array.from(alive),
    });
    const col = out.find((c) => c.name === CANON.event)!;
    const kinds = Array.from(col.data as Uint32Array, (k) => col.categories![k]);
    expect(kinds.filter((k) => k === 'death')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'other')).toHaveLength(3);
  });
});
