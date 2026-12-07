import { describe, expect, it } from 'vitest';
import { syntheticCarFile } from '../../tools/synthetic-cars.mjs';
import { readCarPack, readPackCarData, type CarPack } from './carPack';
import { buildLod, STRIDE, tyreGain } from './carLods';
import { carSkin } from './carSkin';
import { RaceCars, skinnedLevel, uprightFrame, type CarDraw } from './carDraws';
import { unpackSkinUv } from '../figures/skinLayout';
import { tintOf } from '../figures/tint';
import { markResident, nextToUpload, setMeshUploader } from '../figures/residency';

const file = (count = 1) => new Blob([syntheticCarFile(count).slice()]);

/** The file's bytes with its header's JSON changed by `edit`; every offset after the header moved with its new length. */
async function edited(edit: (h: { cars: Record<string, unknown>[] }) => void): Promise<Blob> {
  const bytes = syntheticCarFile(1);
  const len = new DataView(bytes.buffer).getUint32(8, true);
  const start = 12 + len + (-(12 + len) & 3);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + len)));
  edit(header);
  let at = start;
  let json = new Uint8Array(0);
  for (let round = 0; round < 6; round++) {
    json = new TextEncoder().encode(JSON.stringify(header));
    const next = 12 + json.length + (-(12 + json.length) & 3);
    if (next === at) break;
    for (const car of header.cars as { dataAt: number; images: { at: number }[] }[]) {
      car.dataAt += next - at;
      for (const im of car.images) im.at += next - at;
    }
    at = next;
  }
  const head = new Uint8Array(at).fill(32);
  head.set(bytes.subarray(0, 8));
  new DataView(head.buffer).setUint32(8, json.length, true);
  head.set(json, 12);
  return new Blob([head, bytes.subarray(start).slice()]);
}

/** Every vertex of a level's meshes: its material colour, alpha, tint word and atlas place. */
function vertices(meshes: Float32Array[]): { at: number[]; rgba: number[]; tint: number; skin: number }[] {
  const out = [];
  for (const m of meshes)
    for (let o = 0; o < m.length; o += STRIDE)
      out.push({ at: [m[o], m[o + 1], m[o + 2]], rgba: [m[o + 3], m[o + 4], m[o + 5], m[o + 6]], tint: m[o + 11], skin: m[o + 23] });
  return out;
}

describe('car file version 3', () => {
  it('reads the images, the materials and the pieces\' texture coordinates', async () => {
    const pack = await readCarPack(file(2));
    expect(pack.version).toBe(3);
    const car = pack.cars[0];
    expect(car.images).toHaveLength(4);
    expect(car.images!.every((im) => im.mime === 'image/png' && im.at + im.bytes <= pack.blob!.size)).toBe(true);
    // The shared images are the same bytes in both cars' lists; the liveries differ.
    expect(pack.cars[1].images![0]).toEqual(car.images![0]);
    expect(pack.cars[1].images![3].at).not.toBe(car.images![3].at);
    const paint = car.materials!.find((m) => m.kind === 'paint')!;
    expect(paint.texture).toBe(3);
    expect(car.materials!.find((m) => m.kind === 'decal')!.alphaMode).toBe('MASK');
    expect(car.lods![0].parts[0].pieces[0].uvAt).toBeGreaterThan(0);
    // The image bytes at their offsets are PNGs.
    const head = new Uint8Array(await pack.blob!.slice(car.images![3].at, car.images![3].at + 4).arrayBuffer());
    expect([...head]).toEqual([137, 80, 78, 71]);
  });

  it('refuses a file whose images or texture coordinates are not where it says', async () => {
    await expect(readCarPack(await edited((h) => ((h.cars[0].images as { at: number }[])[0].at = 1e9)))).rejects.toThrow(/image past the end/);
    await expect(readCarPack(await edited((h) => ((h.cars[0].images as { mime: string }[])[1].mime = 'image/gif')))).rejects.toThrow(/neither JPEG nor PNG/);
    await expect(readCarPack(await edited((h) => ((h.cars[0].materials as { texture?: number }[])[0].texture = 9)))).rejects.toThrow(/not in the car's images/);
    await expect(
      readCarPack(await edited((h) => ((h.cars[0].lods as { parts: { pieces: { uvAt: number }[] }[] }[])[0].parts[0].pieces[0].uvAt += 2))),
    ).rejects.toThrow(/texture coordinates/);
    // A newer tool's alpha mode is read as none given.
    const pack = await readCarPack(await edited((h) => ((h.cars[0].materials as { alphaMode?: string }[])[1].alphaMode = 'DITHER')));
    expect(pack.cars[0].materials![1].alphaMode).toBeUndefined();
  });
});

describe('a version 3 car as the game draws it', () => {
  async function level(look: 'game' | 'laps', lod = 0) {
    const pack = await readCarPack(file());
    const car = pack.cars[0];
    const raw = await readPackCarData(pack, car);
    const skin = carSkin(pack, car)!;
    return { pack, car, skin, meshes: buildLod(raw, car, lod, false, { look, skin: skin.plan }) };
  }

  it('lays the car\'s images out in one atlas, shared by cars drawing the same images', async () => {
    const { pack, car, skin } = await level('game');
    // Four images, each a cell: the tail lamps never take an image.
    expect(skin.plan.cells).toHaveLength(4);
    expect(skin.ref.blob).toBe(pack.blob);
    expect(skin.ref.w).toBeLessThanOrEqual(2048);
    // The paint's roughness, the rims' metal: a surface atlas beside the colours (lit per pixel).
    expect(skin.ref.surface).toBe(true);
    expect(skin.plan.cells.length).toBe(4);
    // The same car again (a second lap) and a copy of it: the same atlas.
    const twin = { ...car, materials: car.materials!.map((m) => ({ ...m })) };
    expect(carSkin(pack, twin)!.ref.key).toBe(skin.ref.key);
  });

  it('draws the paint in its livery, the decals cut out, the glass see-through by its image', async () => {
    const { skin, meshes } = await level('game');
    const body = vertices(meshes.body);
    const inAtlas = body.filter((v) => v.skin < 0);
    // Everything of the body but the grille (no image) has its place in the atlas; none of it takes the lap's colour.
    expect(inAtlas.length).toBeGreaterThan(body.length * 0.8);
    expect(body.every((v) => !tintOf(v.tint).team)).toBe(true);
    // The paint's corners land in its cell (the livery, the car's fourth image).
    const cell = skin.plan.cells[skin.plan.cellOf[0]];
    const [u, v] = unpackSkinUv(inAtlas[0].skin)!;
    expect(u * skin.plan.w).toBeGreaterThanOrEqual(cell.x - 1);
    expect(u * skin.plan.w).toBeLessThanOrEqual(cell.x + cell.w + 1);
    expect(v * skin.plan.h).toBeGreaterThanOrEqual(cell.y - 1);
    // Decals: apart (drawn once the atlas is there), cut out at the file's cutoff, lifted off the flank.
    expect(body.some((v) => tintOf(v.tint).cut > 0)).toBe(false);
    const decals = vertices(meshes.decals);
    expect(decals).toHaveLength(12);
    expect(tintOf(decals[0].tint).cut).toBeCloseTo(0.5, 2);
    expect(Math.abs(decals[0].at[2])).toBeCloseTo(0.902, 3);
    // Glass: a PNG with its own alpha, just under solid so it goes to the see-through pass.
    const glass = body.filter((v) => v.rgba[3] < 0.995);
    expect(glass.length).toBe(24);
    expect(glass[0].rgba[3]).toBeCloseTo(0.99);
  });

  it('in the laps\' colours: the paint plain in the lap\'s colour, no decals', async () => {
    const { meshes } = await level('laps');
    const body = vertices(meshes.body);
    const paint = body.filter((v) => tintOf(v.tint).team);
    expect(paint.length).toBeGreaterThan(0);
    expect(paint.every((v) => v.skin === 0)).toBe(true);
    expect(meshes.decals).toHaveLength(0);
    // The glass keeps its image.
    expect(body.some((v) => v.skin < 0 && v.rgba[3] < 0.995)).toBe(true);
  });

  it('textures the tyres, their tread repeating round the wheel within its cell, tinted by their instance', async () => {
    const { car, skin, meshes } = await level('game');
    const tyre = vertices(meshes.wheels[0]).filter((v) => tintOf(v.tint).team);
    expect(tyre.length).toBeGreaterThan(0);
    expect(tyre.every((v) => v.skin < 0)).toBe(true);
    const cell = skin.plan.cells[skin.plan.cellOf[4]];
    for (const v of tyre) {
      const [u] = unpackSkinUv(v.skin)!;
      expect(u * skin.plan.w).toBeGreaterThanOrEqual(cell.x - 1);
      expect(u * skin.plan.w).toBeLessThanOrEqual(cell.x + cell.w + 1);
    }
    // A dark tyre's temperature colour is brightened to show on it.
    expect(tyreGain(car)).toBeCloseTo(8.5);
  });

  it('a level drawn without the atlas has no decals', async () => {
    const pack = await readCarPack(file());
    const car = pack.cars[0];
    const m = buildLod(await readPackCarData(pack, car), car, 0, false, { look: 'game', skin: null });
    expect(m.decals).toHaveLength(0);
    expect(vertices(m.body).every((v) => v.skin === 0)).toBe(true);
  });

  it('a level drawn small has no atlas places', async () => {
    const pack = await readCarPack(file());
    const car = pack.cars[0];
    // The finest level carries the images; the coarse one (under 150 px on screen) is drawn in colours.
    expect(skinnedLevel(car, 0)).toBe(true);
    expect(skinnedLevel(car, 1)).toBe(false);
  });
});

describe('version 3 cars drawn by the GPU', () => {
  const frame = uprightFrame([10, 0, 5], [0, 0, 1], [-1, 0, 0]);

  async function settle(cars: RaceCars, d: CarDraw, px: number) {
    let batches = cars.frame([d], { eye: [10, 0, 0], pxPerMetre: () => px / 4.4 }, [0, 0, 0]);
    for (let i = 0; i < 40 && cars.busy; i++) {
      await new Promise((r) => setTimeout(r, 5));
      batches = cars.frame([d], { eye: [10, 0, 0], pxPerMetre: () => px / 4.4 }, [0, 0, 0]);
    }
    return batches;
  }

  function draw(pack: CarPack, look: 'game' | 'laps', tyres: CarDraw['tyres'] = [null, null, null, null]): CarDraw {
    return { key: 'lap1', pack, car: pack.cars[0], mirror: false, body: frame, wheels: [frame, frame, frame, frame], scale: 1, paint: [1, 0, 0], brake: [0.3, 0, 0], tyres, look };
  }

  it('the finest level\'s meshes carry the car\'s atlas, the coarse one\'s do not', async () => {
    const pack = await readCarPack(file());
    const cars = new RaceCars();
    const near = await settle(cars, draw(pack, 'game'), 2000);
    expect(near.length).toBeGreaterThan(1);
    const key = carSkin(pack, pack.cars[0])!.ref.key;
    expect(near.filter((b) => b.mesh.skin).every((b) => b.mesh.skin!.key === key)).toBe(true);
    expect(near[0].mesh.skin).toBeDefined();
    const far = await settle(cars, draw(pack, 'game'), 40);
    expect(far).toHaveLength(1);
    expect(far[0].mesh.skin).toBeUndefined();
  });

  it('tyres as they are (white), or in their temperature\'s colour brightened for a dark tyre', async () => {
    const pack = await readCarPack(file());
    const cars = new RaceCars();
    const plain = await settle(cars, draw(pack, 'game'), 2000);
    const wheel = plain[plain.length - 1];
    expect([...wheel.data.slice(12, 15)]).toEqual([1, 1, 1]);
    const hot = await settle(cars, draw(pack, 'game', [[0.1, 0, 0], [0.1, 0, 0], [0.1, 0, 0], [0.1, 0, 0]]), 2000);
    expect(hot[hot.length - 1].data[12]).toBeCloseTo(0.85);
  });

  it('shows a level only once the renderer has every piece of it on the GPU', async () => {
    const pack = await readCarPack(file());
    const cars = new RaceCars();
    const view = { eye: [10, 0, 0], pxPerMetre: () => 40 / 4.4 };
    setMeshUploader(true);
    try {
      const d = draw(pack, 'game');
      let batches = cars.frame([d], view, [0, 0, 0]);
      for (let i = 0; i < 40 && !batches.length; i++) {
        await new Promise((r) => setTimeout(r, 5));
        batches = cars.frame([d], view, [0, 0, 0]);
        // The renderer takes one asked-for mesh a frame.
        if (i % 3 === 2) {
          const m = nextToUpload();
          if (m) markResident(m.id, true);
        }
        if (!batches.length) expect(cars.busy).toBe(true);
      }
      expect(batches).toHaveLength(1);
    } finally {
      setMeshUploader(false);
    }
  });

  it('switching the look keeps the car on screen while the other look is built', async () => {
    const pack = await readCarPack(file());
    const cars = new RaceCars();
    await settle(cars, draw(pack, 'game'), 2000);
    const view = { eye: [10, 0, 0], pxPerMetre: () => 2000 / 4.4 };
    // The first frame of the lap colours: the game look is still drawn.
    expect(cars.frame([draw(pack, 'laps')], view, [0, 0, 0]).length).toBeGreaterThan(0);
    const laps = await settle(cars, draw(pack, 'laps'), 2000);
    expect(laps.length).toBeGreaterThan(0);
  });
});
