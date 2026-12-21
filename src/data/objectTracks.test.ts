import { describe, expect, it } from 'vitest';
import { Dictionary } from './growable';
import { dropObjectJunk, splitObjectTracks, splitSecondBodies } from './objectTracks';

describe('object tracks', () => {
  it('gives each drone and gadget of a player a track of its own and keeps the body on the player', () => {
    const persons = new Dictionary();
    const ash = persons.intern('Ash');
    const mute = persons.intern('Mute');
    const pawns = ['operator', 'drone', 'gadget'];
    // Ash's body, her drone (two ids, both 4028107629 and 4028107639: a float32 would read them as one), Mute's gadget.
    const rows: [number, number, number][] = [
      [ash, 0, 1],
      [ash, 1, 4028107629],
      [ash, 1, 4028107639],
      [ash, 0, 1],
      [ash, 1, 4028107629],
      [mute, 2, 77],
      [mute, 0, 2],
    ];
    const ids = Uint32Array.from(rows.map((r) => r[0]));
    const made = splitObjectTracks(ids, persons, Uint32Array.from(rows.map((r) => r[1])), pawns, Float64Array.from(rows.map((r) => r[2])));
    expect(made).toBe(3);
    const names = Array.from(ids, (i) => persons.labels[i]);
    expect(names).toEqual(['Ash', 'Ash · drone 1', 'Ash · drone 2', 'Ash', 'Ash · drone 1', 'Mute · gadget 1', 'Mute']);
  });

  it('gives a second body a player drives at the same time a track of its own, not bodies one after another', () => {
    const persons = new Dictionary();
    const sko = persons.intern('Sko');
    const ela = persons.intern('Ela');
    const pawns = ['operator', 'drone'];
    // Sko: two shells over the same round (11 the more rows, 12), then a new body next round (13); her drone;
    // Ela: a body a round, one after another.
    const rows: [number, number, number, number][] = [
      [sko, 0, 11, 0], [sko, 0, 12, 1], [sko, 0, 11, 2], [sko, 0, 12, 3], [sko, 0, 11, 4], [sko, 1, 900, 2],
      [sko, 0, 13, 10], [sko, 0, 13, 11],
      [ela, 0, 21, 0], [ela, 0, 21, 4], [ela, 0, 22, 10], [ela, 0, 22, 11],
    ];
    const ids = Uint32Array.from(rows.map((r) => r[0]));
    const made = splitSecondBodies(ids, persons, Uint32Array.from(rows.map((r) => r[1])), pawns, Float64Array.from(rows.map((r) => r[2])), Float64Array.from(rows.map((r) => r[3])));
    expect(made).toBe(1);
    const names = Array.from(ids, (i) => persons.labels[i]);
    expect(names).toEqual(['Sko', 'Sko · body 2', 'Sko', 'Sko · body 2', 'Sko', 'Sko', 'Sko', 'Sko', 'Ela', 'Ela', 'Ela', 'Ela']);
  });

  it('keeps one player\'s bodies in two matches of a table together', () => {
    const persons = new Dictionary();
    const p = persons.intern('P');
    const ids = Uint32Array.from([p, p, p, p]);
    const made = splitSecondBodies(ids, persons, new Uint32Array(4), ['operator'], Float64Array.from([1, 2, 1, 2]), Float64Array.from([0, 5, 0, 5]), Uint32Array.from([0, 1, 0, 1]));
    expect(made).toBe(0);
    expect(Array.from(ids)).toEqual([p, p, p, p]);
  });

  it('leaves a table without objects as it is', () => {
    const persons = new Dictionary();
    persons.intern('a');
    const ids = new Uint32Array([0, 0]);
    expect(splitObjectTracks(ids, persons, new Uint32Array([0, 1]), ['soldier', 'vehicle'], new Float64Array([1, 2]))).toBe(0);
    expect(Array.from(ids)).toEqual([0, 0]);
  });

  describe('rows that are no places (older Siege conversions)', () => {
    // A match: one body walking a 100 x 60 m level well away from the origin (world y up), then a gadget and a drone.
    const pawns = ['operator', 'drone', 'gadget', 'mark'];
    function match(objects: Array<[number, number, number, number, number]>) {
      // [pawn, person, x, y(up), z] at 0.1 s steps after the body's rows.
      const rows: Array<[number, number, number, number, number, number]> = [];
      for (let i = 0; i < 400; i++) rows.push([0, 0, -120 + (i % 100), (i % 3) * 4, -30 + (i % 60), i * 0.1]);
      objects.forEach(([pw, person, x, y, z], i) => rows.push([pw, person, x, y, z, 40 + i * 0.1]));
      return {
        personIds: Uint32Array.from(rows.map((r) => r[1])),
        pawnIds: Uint32Array.from(rows.map((r) => r[0])),
        pawnLabels: pawns,
        sessionIds: null,
        time: Float64Array.from(rows.map((r) => r[5])),
        px: Float32Array.from(rows.map((r) => r[2])),
        py: Float32Array.from(rows.map((r) => r[3])),
        pz: Float32Array.from(rows.map((r) => r[4])),
        units: 1,
      };
    }
    const kept = (m: ReturnType<typeof match>) => Array.from(m.px.subarray(400), (x) => !Number.isNaN(x));

    it('drops a placed gadget\'s id and rotation rows and keeps where it stands', () => {
      // Armor Panel: (8.6e-41, 0, 0), its place, a quaternion read as a place, its place again.
      const m = match([
        [2, 1, 8.6e-41, 0, 0],
        [2, 1, -69, 6.2, 20.5],
        [2, 1, -69, 6.2, 20.5],
        [2, 1, 0.4999, -0.4999, -0.4999],
        [2, 1, -69, 6.2, 20.5],
      ]);
      expect(dropObjectJunk(m)).toBe(2);
      expect(kept(m)).toEqual([false, true, true, false, true]);
    });

    it('drops a run of rows that leaves the track and comes back', () => {
      // Nitro Cell: six real rows near (-63.9, 0.95, -5.26), five of (0.946, -0.089, 0.161) (outside the bodies'
      // reach of the origin), then back.
      const real: [number, number, number, number, number] = [2, 1, -63.9, 0.95, -5.26];
      const junk: [number, number, number, number, number] = [2, 1, -20.5, 0.95, 30.0];
      const m = match([real, real, real, junk, junk, junk, real, real]);
      expect(dropObjectJunk(m)).toBe(3);
      expect(kept(m)).toEqual([true, true, true, false, false, false, true, true]);
    });

    it('drops a drone row outside the level and keeps a drive', () => {
      const drive = Array.from({ length: 20 }, (_, i) => [1, 2, -40 + 0.2 * i, 0.1, 3] as [number, number, number, number, number]);
      drive[7] = [1, 2, -40, 0.1, -300];
      const m = match(drive);
      expect(dropObjectJunk(m)).toBe(1);
      expect(kept(m).filter((k) => !k).length).toBe(1);
      expect(kept(m)[7]).toBe(false);
    });

    it('keeps a gadget picked up and put down elsewhere seconds later', () => {
      const m = match([[2, 1, -60, 0, 2], [2, 1, -60, 0, 2], [2, 1, -60, 0, 2]]);
      m.time![401] = 60;
      m.time![402] = 61;
      m.px[401] = -30;
      m.px[402] = -30;
      expect(dropObjectJunk(m)).toBe(0);
    });

    it('drops near-origin rows where the bodies only come near the origin in such rows themselves', () => {
      const m = match([[2, 1, 0.77, -0.37, -0.46], [2, 1, -60, 0, 2], [1, 2, 0, 0.95, 0]]);
      m.px[5] = 0.5;
      m.py[5] = 0.5;
      m.pz[5] = 0.5;
      expect(dropObjectJunk(m)).toBe(3);
      expect(kept(m)).toEqual([false, true, false]);
    });

    it('drops a body row with a denormal and leaves marks alone', () => {
      const m = match([[0, 0, 8.6e-41, 0, 0], [3, 3, 0.5, 0.5, 0.5]]);
      expect(dropObjectJunk(m)).toBe(1);
      expect(kept(m)).toEqual([false, true]);
    });

    it('keeps rows near the origin where the bodies go there too', () => {
      const m = match([[2, 1, 0.5, 0.5, 0.5], [2, 1, 0.5, 0.5, 0.5]]);
      for (let i = 0; i < 400; i++) m.px[i] = -50 + (i % 100);
      expect(dropObjectJunk(m)).toBe(0);
    });
  });
});
