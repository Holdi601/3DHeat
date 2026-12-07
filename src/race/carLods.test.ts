import { describe, expect, it } from 'vitest';
import { packCarModel, readCarPack, type PackCar, type PackLod, type PackMaterial } from './carPack';
import { buildLod, CHUNK_TRIANGLES, STRIDE } from './carLods';
import { lodThreshold, pickLod, RaceCars, uprightFrame, type CarDraw } from './carDraws';

/** A made-up car file of version 2, as the game tools write it: header, then each car's data gzipped. */
async function v2File(cars: { car: Partial<PackCar>; raw: Uint8Array }[]): Promise<Blob> {
  const blobs = await Promise.all(cars.map((c) => new Response(new Blob([c.raw.slice()]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()));
  const entries = cars.map((c, i) => ({ ...c.car, rawBytes: c.raw.byteLength, dataBytes: blobs[i].byteLength, dataAt: 0 }));
  let header = new Uint8Array(0);
  let start = 0;
  for (let round = 0; round < 4; round++) {
    let at = start;
    entries.forEach((e, i) => {
      e.dataAt = at;
      at += blobs[i].byteLength;
    });
    header = new TextEncoder().encode(JSON.stringify({ format: 'heat3d-cars', version: 2, game: 'test-game', source: 'test', cars: entries }));
    const next = 12 + header.length + (-(12 + header.length) & 3);
    if (next === start) break;
    start = next;
  }
  const head = new Uint8Array(start);
  head.set(new TextEncoder().encode('H3DCARS2'));
  new DataView(head.buffer).setUint32(8, header.length, true);
  head.set(header, 12);
  head.fill(32, 12 + header.length);
  return new Blob([head, ...blobs.map((b) => new Uint8Array(b))]);
}

/** One piece's buffers: int16 mm positions, int8 normals, uint16 faces, each 2-byte aligned. */
function pieceData(positions: number[][], faces: number[][], normals = true): { bytes: number[]; piece: (base: number, groups: [number, number][]) => object } {
  const out: number[] = [];
  const i16 = (v: number) => {
    const b = new Uint8Array(new Int16Array([v]).buffer);
    out.push(b[0], b[1]);
  };
  for (const p of positions) p.forEach((v) => i16(Math.round(v * 1000)));
  const normalAt = normals ? out.length : -1;
  if (normals) {
    for (let k = 0; k < positions.length; k++) out.push(0, 127, 0);
    if (out.length % 2) out.push(0);
  }
  const faceAt = out.length;
  for (const f of faces) f.forEach((v) => out.push(v & 255, v >> 8));
  return {
    bytes: out,
    piece: (base, groups) => ({ vertexAt: base, vertices: positions.length, normalAt: normals ? base + normalAt : -1, faceAt: base + faceAt, faces: faces.length, groups }),
  };
}

const MATERIALS: PackMaterial[] = [
  { name: 'carpaint', kind: 'paint', colour: [0.8, 0.8, 0.8] },
  { name: 'glass', kind: 'glass', colour: [0.1, 0.1, 0.1], alpha: 0.4 },
  { name: 'taillight', kind: 'taillight', colour: [0.5, 0, 0] },
  { name: 'tyre', kind: 'tyre', colour: [0.1, 0.1, 0.1] },
  { name: 'rim', kind: 'rim', colour: [0.7, 0.7, 0.7] },
];
const WHEELS = [
  [-0.8, 0.33, 1.3, 0.33],
  [0.8, 0.33, 1.3, 0.33],
  [-0.8, 0.33, -1.2, 0.33],
  [0.8, 0.33, -1.2, 0.33],
];

/** A box car: a body of two triangles of paint, one of glass, one tail lamp; a wheel at each corner (a tyre and a rim triangle). */
function boxCar(): { car: Partial<PackCar>; raw: Uint8Array } {
  const bytes: number[] = [];
  const lods: PackLod[] = [];
  for (const level of [0, 1]) {
    const parts: PackLod['parts'] = [];
    const body = pieceData(
      [
        [-0.9, 0.3, 2],
        [0.9, 0.3, 2],
        [0.9, 0.3, -2],
        [-0.9, 0.3, -2],
        [0, 1.3, 0],
        [0.6, 0.6, -2.05],
      ],
      level === 0 ? [[0, 1, 2], [0, 2, 3], [0, 1, 4], [2, 3, 5]] : [[0, 1, 2], [0, 2, 3]],
    );
    parts.push({ name: 'body', role: 'body', pivot: [0, 0, 0], pieces: [body.piece(bytes.length, level === 0 ? [[0, 2], [1, 1], [2, 1]] : [[0, 2]]) as never] });
    bytes.push(...body.bytes);
    if (level === 0) {
      WHEELS.forEach((w, k) => {
        const [x, y, z] = w;
        const wheel = pieceData(
          [
            [x, y + 0.33, z],
            [x, y - 0.33, z + 0.2],
            [x, y - 0.33, z - 0.2],
          ],
          [[0, 1, 2], [0, 2, 1]],
          false,
        );
        if (bytes.length % 2) bytes.push(0);
        parts.push({ name: `wheel${k}`, role: 'wheel', wheel: k, pivot: [x, y, z], pieces: [wheel.piece(bytes.length, [[3, 1], [4, 1]]) as never] });
        bytes.push(...wheel.bytes);
      });
    }
    lods.push({ parts, ...(level === 0 ? { distance: 20 } : {}) });
  }
  return {
    car: { key: 'TST_Box_20', ordinals: [7], make: 'Test', model: 'Box', year: 2020, height: 1.3, length: 4.05, wheels: WHEELS.map((w) => [...w]), lights: [[0.6, 0.6, -2.05]], materials: MATERIALS.map((m) => ({ ...m, colour: [...m.colour] })), lods },
    raw: new Uint8Array(bytes),
  };
}

describe('car file version 2', () => {
  it('reads the header now and each car when it is drawn', async () => {
    const blob = await v2File([boxCar()]);
    const pack = await readCarPack(blob);
    expect(pack.version).toBe(2);
    expect(pack.blob).toBe(blob);
    const car = pack.cars[0];
    expect(car.lods).toHaveLength(2);
    // The model the scene places: its wheels and roof from the header, no triangles of its own.
    const model = packCarModel(pack, car);
    expect(model.faces.length).toBe(0);
    expect(model.pack?.car).toBe(car);
    expect(model.wheels[0]).toEqual({ fx: 1.3, side: -0.8, radius: 0.33 });
    expect(model.roof).toBe(1.3);
  });

  it('says where the wheel size comes from: measured from laps, else estimated', async () => {
    const measured = boxCar();
    measured.car.wheelSize = 'telemetry';
    const unsaid = boxCar();
    unsaid.car.key = 'TST_Box_21';
    const pack = await readCarPack(await v2File([measured, unsaid]));
    expect(pack.cars.map((c) => c.wheelSize)).toEqual(['telemetry', 'estimate']);
  });

  it('refuses a header whose parts do not add up', async () => {
    const bad = async (change: (c: Partial<PackCar>) => void) => {
      const c = boxCar();
      change(c.car);
      return readCarPack(await v2File([c]));
    };
    await expect(bad(() => {})).resolves.toBeTruthy();
    await expect(bad((c) => void (c.lods![0].parts[0].pieces[0].vertices = 70_000))).rejects.toThrow(/16 bits/);
    await expect(bad((c) => void (c.lods![0].parts[0].pieces[0].groups = [[0, 1]]))).rejects.toThrow(/groups/);
    await expect(bad((c) => void (c.lods![0].parts[0].pieces[0].groups = [[9, 4]]))).rejects.toThrow(/group/);
    await expect(bad((c) => void (c.materials![0].colour = [1]))).rejects.toThrow(/materials/);
    expect((await bad((c) => void (c.materials![0].kind = 'neon' as never))).cars[0].materials![0].kind).toBe('other');
    await expect(bad((c) => void (c.lods![1].parts = []))).rejects.toThrow(/body/);
    await expect(bad((c) => void (c.wheels = c.wheels!.slice(0, 3)))).rejects.toThrow(/wheels/);
  });

  it('builds a level: body, lamps and wheels apart, in the figure frame, on the road', () => {
    const { car, raw } = boxCar();
    const m = buildLod(raw.buffer as ArrayBuffer, car as PackCar, 0, false, { look: 'laps' });
    expect(m.triangles).toBe(4 + 8);
    // Paint and glass in the body (3 triangles), the lamp alone, a tyre and a rim triangle per wheel.
    expect(m.body.map((a) => a.length / STRIDE)).toEqual([9]);
    expect(m.lamps.map((a) => a.length / STRIDE)).toEqual([3]);
    expect(m.wheels.map((w) => w.reduce((n, a) => n + a.length / STRIDE, 0))).toEqual([6, 6, 6, 6]);
    const b = m.body[0];
    // The first vertex (file -0.9, 0.3, 2): forward 2, up 0.3 over the road (the wheels' bottoms at 0), right -0.9.
    expect([b[0], b[1], b[2]]).toEqual([2, expect.closeTo(0.3, 5), expect.closeTo(-0.9, 5)]);
    // In the laps' colours paint is tinted with the lap's colour; glass keeps its colour and is see-through.
    expect(b[11]).toBe(1);
    const glass = 6 * STRIDE;
    expect(b[glass + 11]).toBe(0);
    expect(b[glass + 6]).toBeCloseTo(0.4);
    expect(b[glass + 3]).toBeCloseTo(0.1);
    // The file's normals, up.
    expect(b[8]).toBeCloseTo(1);
    // A wheel about its hub; its tyre tinted, its rim not; normals of its own faces where the file has none.
    const w = m.wheels[0][0];
    expect([w[0], w[1], w[2]]).toEqual([0, expect.closeTo(0.33, 5), 0]);
    expect(w[11]).toBe(1);
    expect(w[3 * STRIDE + 11]).toBe(0);
    expect(Math.hypot(w[7], w[8], w[9])).toBeCloseTo(1);
    expect(m.hubs[0].at).toEqual([1.3, expect.closeTo(0.33, 5), -0.8]);
    // As the game draws it (the default): the paint in its own colour, untinted.
    const g = buildLod(raw.buffer as ArrayBuffer, car as PackCar, 0, false).body[0];
    expect(g[11]).toBe(0);
    expect(g[3]).toBeCloseTo(0.8);
  });

  it('mirrored: the right drawn on the left, the faces turned to keep their outside', () => {
    const { car, raw } = boxCar();
    const a = buildLod(raw.buffer as ArrayBuffer, car as PackCar, 0, false).body[0];
    const b = buildLod(raw.buffer as ArrayBuffer, car as PackCar, 0, true).body[0];
    expect(b[2]).toBeCloseTo(-a[2]);
    // Corner 1 and 2 swapped.
    expect(b[STRIDE + 2]).toBeCloseTo(-a[2 * STRIDE + 2]);
    expect(b[STRIDE]).toBeCloseTo(a[2 * STRIDE]);
  });

  it('cuts a finely made level into pieces a frame can upload', () => {
    const { car } = boxCar();
    const n = CHUNK_TRIANGLES * 2 + 5;
    const pc = pieceData([[0, 0, 0], [1, 0, 0], [0, 1, 0]], Array.from({ length: n }, () => [0, 1, 2]), false);
    const big = { ...car, lods: [{ parts: [{ name: 'body', role: 'body', pivot: [0, 0, 0], pieces: [pc.piece(0, [[0, n]])] }] }] } as unknown as PackCar;
    const m = buildLod(new Uint8Array(pc.bytes).buffer, big, 0, false);
    expect(m.body.map((a) => a.length / STRIDE / 3)).toEqual([CHUNK_TRIANGLES, CHUNK_TRIANGLES, 5]);
  });

  it('refuses data whose faces run past the vertices', () => {
    const { car, raw } = boxCar();
    const bad = raw.slice();
    const faceAt = (car.lods![0].parts[0].pieces[0] as { faceAt: number }).faceAt;
    new DataView(bad.buffer).setUint16(faceAt, 99, true);
    expect(() => buildLod(bad.buffer, car as PackCar, 0, false)).toThrow(/past its vertices/);
  });
});

describe('level of detail', () => {
  const car = { length: 4.5, lods: [{ parts: [] }, { parts: [] }, { parts: [] }] } as unknown as PackCar;

  it('halves the size on screen at each level, keeping its level near a switch', () => {
    expect(lodThreshold(car, 0)).toBe(400);
    expect(lodThreshold(car, 1)).toBe(200);
    expect(pickLod(car, 500)).toBe(0);
    expect(pickLod(car, 250)).toBe(1);
    expect(pickLod(car, 50)).toBe(2);
    // Just under the switch, a car already at the finest stays; just over, one at the next stays there.
    expect(pickLod(car, 390, 0)).toBe(0);
    expect(pickLod(car, 350, 0)).toBe(1);
    expect(pickLod(car, 425, 1)).toBe(1);
    expect(pickLod(car, 450, 1)).toBe(0);
  });

  it("switches where the game does, when the file says", () => {
    const withDistance = { length: 4.5, lods: [{ distance: 15, parts: [] }, { parts: [] }] } as unknown as PackCar;
    // 4.5 m at 15 m in a 60 degree, 1080 pixel view.
    expect(lodThreshold(withDistance, 0)).toBeCloseTo((4.5 * 1080) / (2 * Math.tan(Math.PI / 6)) / 15);
  });
});

describe('cars drawn by the GPU', () => {
  const frame = uprightFrame([10, 0, 5], [0, 0, 1], [-1, 0, 0]);

  async function draw(): Promise<{ cars: RaceCars; d: CarDraw }> {
    const pack = await readCarPack(await v2File([boxCar()]));
    const car = pack.cars[0];
    const d: CarDraw = {
      key: 'lap1',
      pack,
      car,
      mirror: false,
      body: frame,
      wheels: [frame, frame, frame, frame],
      scale: 1,
      paint: [1, 0, 0],
      brake: [0.3, 0, 0],
      tyres: [[0.1, 0.1, 0.1], [0.1, 0.1, 0.1], [0.1, 0.1, 0.1], [0.1, 0.1, 0.1]],
    };
    return { cars: new RaceCars(), d };
  }

  async function settle(cars: RaceCars, d: CarDraw, px: number, origin = [0, 0, 0]) {
    let batches = cars.frame([d], { eye: [10, 0, 0], pxPerMetre: () => px / 4.05 }, origin);
    for (let i = 0; i < 20 && cars.busy; i++) {
      await new Promise((r) => setTimeout(r, 5));
      batches = cars.frame([d], { eye: [10, 0, 0], pxPerMetre: () => px / 4.05 }, origin);
    }
    return batches;
  }

  it('shows nothing until a level is built and uploaded, then its body, lamps and wheels', async () => {
    const { cars, d } = await draw();
    expect(cars.frame([d], { eye: [10, 0, 0], pxPerMetre: () => 300 }, [0, 0, 0])).toHaveLength(0);
    expect(cars.busy).toBe(true);
    const batches = await settle(cars, d, 2000);
    expect(cars.busy).toBe(false);
    // The finest level: one body piece, the lamps, four wheels; each one instance at full size.
    expect(batches).toHaveLength(6);
    expect(batches.every((b) => b.count === 1 && b.data[3] === 1)).toBe(true);
    // The body in the lap's colour, the lamps in the brake's, relative to the origin.
    expect([...batches[0].data.slice(12, 15)]).toEqual([1, 0, 0]);
    expect(batches[1].data[12]).toBeCloseTo(0.3);
  });

  it('far off: the coarse level, which has no wheels of its own', async () => {
    const { cars, d } = await draw();
    const batches = await settle(cars, d, 50, [10, 0, 5]);
    expect(batches).toHaveLength(1);
    expect(batches[0].mesh.count).toBe(6);
    expect([...batches[0].data.slice(0, 3)]).toEqual([0, 0, 0]);
  });

  it('a car whose data cannot be read is named, not drawn', async () => {
    const { cars, d } = await draw();
    const broken = { ...d, car: { ...d.car, rawBytes: 1 } };
    await settle(cars, broken, 2000);
    expect(cars.failed.has(broken.car)).toBe(true);
    expect(cars.busy).toBe(false);
  });
});
