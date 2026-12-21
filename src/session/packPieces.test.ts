/**
 * What a member gets of a car file and a figure pack shared in part is what the host has, body by body: the pieces the
 * session server takes out of made-up packs (`native/vectors/share`, held to by `pieces.rs`) are installed as a member
 * installs them, and every car and figure in them is compared with the same one of the whole pack; what was not shared
 * is known by name and drawn as the viewer's own. A person of a model pack keeps its joints.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALIASES, CATALOG, FIGURES } from '../figures/catalog';
import { installFigurePack, loadPackFigures, packFigureData, packFigureIndexed, removeFigurePack, type FigurePack } from '../figures/figurepack';
import { lodWords } from '../figures/figurepackBin';
import { packIndexUnit } from '../figures/packIndexFiles';
import { carBody, matchCar } from '../race/carMatch';
import { packCarName, readCarPack, readPackCarData, type CarPack, type PackCar } from '../race/carPack';
import type { CarInfo, LapTrace } from '../race/lap';
import { useRaceStore } from '../state/raceStore';
import { installSharedPack, modelPackOf, removeSharedPacks, sharedGames } from './sharedPacks';

const VECTORS = fileURLToPath(new URL('../../native/vectors/share', import.meta.url));
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

const lap = (car: CarInfo, game = 'synthetic') => ({ car, game }) as LapTrace;

/** A shared item's files as they come out of `fetchShared`: each with its place and hash. */
function sharedFiles(dir: string): File[] {
  return (readdirSync(`${VECTORS}/pieces/${dir}`, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .filter((e) => e.isFile())
    .map((e) => {
      const full = `${e.parentPath}/${e.name}`.replace(/\\/g, '/');
      return sharedFile(full.slice(full.indexOf(`pieces/${dir}/`) + `pieces/${dir}/`.length), readFileSync(full));
    });
}
function sharedFile(path: string, bytes: Uint8Array): File {
  const hash = sha(bytes);
  const f = new File([bytes as Uint8Array<ArrayBuffer>], path.split('/').pop()!);
  Object.defineProperty(f, 'sharedPath', { value: path });
  Object.defineProperty(f, 'sharedHash', { value: hash });
  return f;
}

beforeEach(() => {
  useRaceStore.setState({ carPacks: [] });
});
afterEach(() => {
  vi.unstubAllGlobals();
  removeFigurePack(CATALOG, FIGURES);
});

const whole = () => readCarPack(new Blob([readFileSync(`${VECTORS}/cars.h3dcars`)]));
/** A car as its description says, without where its bytes are. */
const plain = (c: PackCar) => ({ ...c, dataAt: 0, images: c.images!.map((i) => ({ ...i, at: 0 })) });
const imageBytes = async (p: CarPack, c: PackCar) => Promise.all(c.images!.map(async (i) => sha(new Uint8Array(await p.blob!.slice(i.at, i.at + i.bytes).arrayBuffer()))));

describe('a game\'s cars shared in part', () => {
  it('are the host\'s, car by car: shape, materials, images', async () => {
    const host = await whole();
    expect(await installSharedPack('cars', 'racer', sharedFiles('cars'))).toBe(true);
    const [member] = useRaceStore.getState().carPacks;
    expect(member).toMatchObject({ game: host.game, shared: true, version: 3 });
    expect([...sharedGames('cars')]).toContain('synthetic');
    // Every car of the host's file by name, in its order; one of them with its body.
    expect(member.cars.map((c) => [c.key, c.ordinals, c.make, c.model, c.year, c.height])).toEqual(host.cars.map((c) => [c.key, c.ordinals, c.make, c.model, c.year, c.height]));
    const here = member.cars.filter((c) => !c.absent);
    expect(here.map((c) => c.key)).toEqual(['SYN_Saloon_1']);
    const own = host.cars.find((c) => c.key === here[0].key)!;
    expect(plain(here[0])).toEqual(plain(own));
    expect(sha(new Uint8Array(await readPackCarData(member, here[0])))).toBe(sha(new Uint8Array(await readPackCarData(host, own))));
    expect(await imageBytes(member, here[0])).toEqual(await imageBytes(host, own));
    // Far smaller than the whole file, and nothing of the other cars' looks in it.
    expect(member.blob!.size).toBeLessThan(host.blob!.size / 2);
    const other = (await imageBytes(host, host.cars[0]))[3];
    expect(await imageBytes(member, here[0])).not.toContain(other);
  });

  it('each lap finds the car it finds on the host\'s machine; one not shared is drawn as the viewer\'s own', async () => {
    const host = await whole();
    await installSharedPack('cars', 'racer', sharedFiles('cars'));
    const { carPacks } = useRaceStore.getState();
    const cars: CarInfo[] = [{ ordinal: 9001 }, { ordinal: 9002 }, { id: 'SYN_Saloon_0' }, { name: "Synthetic Saloon 1 '20" }, { name: 'Synthetic something 2003' }, { name: 'Some other car' }, { ordinal: 1, name: "Volkswagen Golf '15" }, { name: 'Formula 3' }] as CarInfo[];
    for (const car of cars) {
      const a = matchCar(car, 'synthetic', [host]);
      const b = matchCar(car, 'synthetic', carPacks);
      expect([b.kind, b.car?.key, b.body, b.era], JSON.stringify(car)).toEqual([a.kind, a.car?.key, a.body, a.era]);
    }
    const shared = carBody(lap(cars[0]), carPacks);
    expect(shared.model?.pack?.car.key).toBe('SYN_Saloon_1');
    expect(shared.model?.name).toBe(packCarName(host.cars[1]));
    const absent = carBody(lap(cars[1]), carPacks);
    expect(absent.match.car).toMatchObject({ key: 'SYN_Saloon_2', absent: true });
    expect(absent.model).toBeDefined();
    expect(absent.model?.pack).toBeUndefined();
    // A whole body of the viewer's own, not an empty shape under the car's name.
    expect(absent.model!.positions.length).toBeGreaterThan(100);
    expect(absent.model!.name).not.toBe(packCarName(host.cars[2]));
  });

  it('a later share with more cars swaps the stand-in and leaves the cars on screen as they are', async () => {
    const files = sharedFiles('cars');
    await installSharedPack('cars', 'racer', files);
    const before = useRaceStore.getState().carPacks;
    const first = lap({ ordinal: 9001 } as CarInfo);
    const second = lap({ ordinal: 9002 } as CarInfo);
    const model = carBody(first, before).model;
    expect(carBody(second, before).model?.pack).toBeUndefined();
    // The third car's piece, made here as the server makes it (the pieces of one car are the vector's test above).
    const host = await whole();
    const c = host.cars[2];
    const bytes = readFileSync(`${VECTORS}/cars.h3dcars`);
    const ranges = [[c.dataAt!, c.dataBytes!], ...c.images!.map((i) => [i.at, i.bytes])];
    const head = Buffer.from(JSON.stringify({ version: 3, ranges, car: c }));
    const start = Buffer.alloc(12 + head.length + (-(12 + head.length) & 3), 32);
    start.write('H3DCARP1');
    start.writeUInt32LE(head.length, 8);
    head.copy(start, 12);
    const piece = sharedFile('cars/2.h3dcar', Buffer.concat([start, ...ranges.map(([at, n]) => bytes.subarray(at, at + n))]));
    await installSharedPack('cars', 'racer', [...files, piece]);
    const after = useRaceStore.getState().carPacks;
    // A new list: the race replay takes it up without a reload; the car drawn already is the very same model.
    expect(after).not.toBe(before);
    expect(carBody(first, after).model).toBe(model);
    const swapped = carBody(second, after).model!.pack!;
    expect(sha(new Uint8Array(await readPackCarData(swapped.pack, swapped.car)))).toBe(sha(new Uint8Array(await readPackCarData(host, c))));
    expect(await imageBytes(swapped.pack, swapped.car)).toEqual(await imageBytes(host, c));
    const kept = after[0].cars.find((x) => x.key === 'SYN_Saloon_1')!;
    expect(await imageBytes(after[0], kept)).toEqual(await imageBytes(host, host.cars[1]));
  });

  it('this browser\'s own car file of the game stays in use', async () => {
    const own = await whole();
    useRaceStore.setState({ carPacks: [own] });
    expect(await installSharedPack('cars', 'racer', sharedFiles('cars'))).toBe(true);
    expect(useRaceStore.getState().carPacks).toEqual([own]);
  });

  it('go again when the host stops sharing them, whatever the car file calls its game', async () => {
    await installSharedPack('cars', 'racer', sharedFiles('cars'));
    await removeSharedPacks([{ kind: 'cars', game: 'another' }]);
    expect(useRaceStore.getState().carPacks).toHaveLength(1);
    await removeSharedPacks([{ kind: 'cars', game: 'racer' }]);
    expect(useRaceStore.getState().carPacks).toEqual([]);
    expect([...sharedGames('cars')]).toEqual([]);
  });

  it('a file cut short is refused, and nothing is drawn with it', async () => {
    const files = sharedFiles('cars');
    const i = files.findIndex((f) => f.name.endsWith('.h3dcar'));
    const cut = new Uint8Array(await files[i].arrayBuffer()).slice(0, -5);
    files[i] = sharedFile('cars/1.h3dcar', cut);
    await expect(installSharedPack('cars', 'racer', files)).rejects.toThrow();
    expect(useRaceStore.getState().carPacks).toEqual([]);
  });
});

describe('a figure pack shared in part', () => {
  it('its figures are the host\'s, build by build; the others stay the viewer\'s own', async () => {
    const pack = JSON.parse(readFileSync(`${VECTORS}/figures.json`, 'utf8')) as FigurePack;
    const names = ['tiger-i-e', 'tiger-i-e@synth one'];
    installFigurePack(CATALOG, pack, FIGURES, ALIASES);
    const host = new Map(names.map((n) => [n, CATALOG[n].build()]));
    removeFigurePack(CATALOG, FIGURES);
    const builtIn = CATALOG['t-72b3'].build().triangles;

    expect(await installSharedPack('figure-pack', '', sharedFiles('figures'))).toBe(true);
    await loadPackFigures(names);
    for (const n of names) {
      const m = packFigureData(n)!;
      const own = pack.figures[n];
      expect({ ...m, lods: m.lods.map((l) => [...lodWords(l)]) }, n).toEqual({ ...own, lods: own.lods.map((l) => [...lodWords(l)]) });
      const a = CATALOG[n].build();
      const b = host.get(n)!;
      for (const k of ['team', 'fixed', 'teamN', 'fixedN'] as const) expect(Array.from(a[k] ?? []), `${n} ${k}`).toEqual(Array.from(b[k] ?? []));
      expect([a.min, a.max, a.triangles]).toEqual([b.min, b.max, b.triangles]);
    }
    // The unit whose figure came is drawn as it; the one whose did not keeps the built-in figure.
    expect(ALIASES.synth_tank_one).toBe('tiger-i-e@synth one');
    expect(ALIASES.synth_tank_two).toBeUndefined();
    expect(packFigureIndexed('t-72b3')).toBe(false);
    expect(CATALOG['t-72b3'].build().triangles).toBe(builtIn);
    // The host stops: the viewer's own figures again, and nothing left that was the host's.
    await removeSharedPacks([{ kind: 'figure-pack', game: '' }]);
    expect(names.map(packFigureIndexed)).toEqual([false, false]);
    expect(ALIASES.synth_tank_one).toBeUndefined();
    expect([...sharedGames('figure-pack')]).toEqual([]);
  });
});

describe('a person of a shared model pack', () => {
  it('keeps the joints and looks its host\'s own pack has', async () => {
    const seal = {
      file: 'seal.glb',
      domain: 'person',
      kind: 'agent',
      name: 'Seal',
      aliases: ['st6'],
      variants: [{ name: 'default', default: true }, { name: 'red', team: '2' }],
      rig: { format: 1, armed: true, points: { head: [0, 1.70049, 0.01], hip: [0, 1, 0] } },
    };
    const files = [sharedFile('model-pack.json', Buffer.from(JSON.stringify({ format: '3dheat-model-pack', version: 1, game: 'cs2', units: { seal, other: { ...seal, file: 'other.glb' } } }))), sharedFile('seal.glb', Buffer.from('glb'))];
    const p = (await modelPackOf('cs2', files))!;
    expect(Object.keys(p.units)).toEqual(['seal']);
    const { tag, at, ...unit } = p.units.seal;
    expect(at).toMatch(new RegExp(`^shared:${sha(Buffer.from('glb'))}:1:blob:`));
    expect(tag).toHaveLength(16);
    expect(unit).toEqual(packIndexUnit(seal));
    expect(unit.rig).toMatchObject({ format: 1, armed: true });
  });
});
