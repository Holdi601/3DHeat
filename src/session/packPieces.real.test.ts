/**
 * Sharing only the needed bodies, checked on real packs and recordings (kept local, never committed): what the
 * session server takes out for them is installed as a member installs it, and every car, figure and unit in it is
 * compared with the host's own; prints what the needed bodies and the whole pack weigh.
 *
 * `SHARE_CHECK=<config.json>`; skipped without it. The config (all of it optional but `levels`, `tool` and `work`):
 *
 *   { "levels": "<levels folder>", "tool": "<the share_pieces example's program>", "work": "<a folder to write to>",
 *     "cars": [ { "file": "<path under levels>.h3dcars", "laps": "<a folder of lap files>", "limit": N } ],
 *     "people": [ { "pack": "<game folder under model-packs>", "data": ["<.3dheat or .parquet>", ...] } ] }
 *
 *   SHARE_CHECK=config.json npx vitest run src/session/packPieces.real.test.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, openAsBlob, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { expandContainers, isContainer } from '../data/container';
import { asyncBufferFromFile } from '../data/parquet';
import { COMPRESSORS } from '../data/parquetCodecs';
import { ALIASES, CATALOG, FIGURES } from '../figures/catalog';
import { installModelPackIndex, removeFigurePack } from '../figures/figurepack';
import { packEntryServable, packGameName, packIndexUnit, type PackFileEntry } from '../figures/packIndexFiles';
import type { ModelPackUnit } from '../figures/modelpack';
import { carFromPath } from '../race/carNames';
import { carBody } from '../race/carMatch';
import { readCarPack, readPackCarData, type PackCar } from '../race/carPack';
import type { LapTrace } from '../race/lap';
import { useRaceStore } from '../state/raceStore';
import type { Dataset } from '../state/types';
import type { PackListing } from './assets';
import { carNeedsOf, modelNeedsOf } from './neededModels';
import { installSharedPack, modelPackOf } from './sharedPacks';
import { parquetReadObjects } from 'hyparquet';

const CONFIG = process.env.SHARE_CHECK ?? '';
interface Config {
  levels: string;
  tool: string;
  work: string;
  cars?: { file: string; laps: string; limit?: number }[];
  people?: { pack: string; data: string[] }[];
}
const cfg = (CONFIG ? JSON.parse(readFileSync(CONFIG, 'utf8')) : { levels: '', tool: '', work: '' }) as Config;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
const report: string[] = [];
const say = (l: string) => {
  report.push(l);
  writeFileSync(`${cfg.work}/share-check.txt`, `${report.join('\n')}\n`);
};

async function shared(path: string, full: string): Promise<File> {
  const bytes = readFileSync(full);
  const f = new File([bytes], path.split('/').pop()!);
  Object.defineProperty(f, 'sharedPath', { value: path });
  Object.defineProperty(f, 'sharedHash', { value: sha(bytes) });
  return f;
}
const filesIn = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[]).filter((e) => e.isFile()).map((e) => `${e.parentPath}/${e.name}`.replace(/\\/g, '/').slice(dir.length + 1));

/** The name columns of a recording's table, every row, as the page's dataset has them. */
async function table(path: string): Promise<Dataset> {
  const file = new File([await openAsBlob(path)], path.split(/[\\/]/).pop()!);
  const files = isContainer(file.name) ? (await expandContainers([{ file, relativePath: '' }])).files.map((f) => f.file) : [file];
  const pq = files.find((f) => /\.parquet$/i.test(f.name))!;
  const want = /^(name|hero|agent|vehicle|unit|unit.?name|unit.?type|unit.?kind|model|type|class|kind|role|operator|pawn|primary.?class|side|stance|weapon)$/i;
  const { parquetMetadataAsync } = await import('hyparquet');
  const buffer = asyncBufferFromFile(pq);
  const meta = await parquetMetadataAsync(buffer);
  const columns = meta.schema.filter((s) => s.type === 'BYTE_ARRAY' && want.test(s.name)).map((s) => s.name);
  const rows = (await parquetReadObjects({ file: buffer, metadata: meta, columns, compressors: COMPRESSORS })) as Record<string, unknown>[];
  const attrs = columns.map((name) => {
    const at = new Map<string, number>();
    const data = Uint32Array.from(rows, (r) => {
      const v = r[name] == null ? '' : String(r[name]);
      let i = at.get(v);
      if (i === undefined) at.set(v, (i = at.size));
      return i;
    });
    return { name, kind: 'category', data, min: 0, max: at.size - 1, categories: [...at.keys()] };
  });
  return { attrs, count: rows.length, teamLabels: [], personLabels: [] } as unknown as Dataset;
}

afterEach(() => removeFigurePack(CATALOG, FIGURES));

describe.skipIf(!CONFIG)('real packs, shared for real recordings', () => {
  for (const c of cfg.cars ?? [])
    it(
      `${c.file}: each car the laps are drawn as is the host's`,
      async () => {
        const host = await readCarPack(await openAsBlob(`${cfg.levels}/${c.file}`));
        // A lap's car is told by its file and folder: the shapes of the laps themselves play no part here.
        const seen = new Map<string, LapTrace>();
        for (const f of filesIn(c.laps)) {
          if (!/\.json$/i.test(f) || /course\.json$/i.test(f) || seen.size >= (c.limit ?? 1e9)) continue;
          const car = { ...carFromPath(f) } as LapTrace['car'];
          const text = readFileSync(`${c.laps}/${f}`, 'utf8').slice(0, 4000);
          const ordinal = /"(?:car_?)?ordinal"\s*:\s*(\d+)/i.exec(text)?.[1];
          if (ordinal) car.ordinal = Number(ordinal);
          const name = /"carName"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
          if (name) car.name = JSON.parse(name) as string;
          if (car.name || car.ordinal !== undefined) seen.set(JSON.stringify(car), { car, game: host.game } as LapTrace);
        }
        const laps = [...seen.values()];
        expect(laps.length).toBeGreaterThan(0);
        const needs = carNeedsOf(laps, [host]);
        const ids = [...(needs.byGame.get(host.game) ?? [])];
        const out = `${cfg.work}/cars`;
        rmSync(out, { recursive: true, force: true });
        mkdirSync(out, { recursive: true });
        writeFileSync(`${cfg.work}/ids.txt`, ids.join('\n'));
        const listing = JSON.parse(execFileSync(cfg.tool, [cfg.levels, c.file, out, `${cfg.work}/ids.txt`], { maxBuffer: 1 << 30 }).toString()) as PackListing;
        expect(listing.units).toHaveLength(host.cars.length);
        const files = await Promise.all(filesIn(out).map((f) => shared(f, `${out}/${f}`)));
        useRaceStore.setState({ carPacks: [] });
        await installSharedPack('cars', '', files);
        const packs = useRaceStore.getState().carPacks;
        const here = packs[0].cars.filter((x) => !x.absent);
        expect(here.map((x) => x.key.toLowerCase()).sort()).toEqual([...ids].sort());
        const plain = (x: PackCar) => ({ ...x, dataAt: 0, images: x.images?.map((i) => ({ ...i, at: 0 })) });
        let images = 0;
        for (const x of here) {
          const own = host.cars.find((y) => y.key === x.key)!;
          expect(plain(x), x.key).toEqual(plain(own));
          expect(sha(new Uint8Array(await readPackCarData(packs[0], x))), x.key).toBe(sha(new Uint8Array(await readPackCarData(host, own))));
          for (const [i, im] of (x.images ?? []).entries()) {
            const o = own.images![i];
            expect(sha(new Uint8Array(await packs[0].blob!.slice(im.at, im.at + im.bytes).arrayBuffer())), `${x.key} image ${i}`).toBe(sha(new Uint8Array(await host.blob!.slice(o.at, o.at + o.bytes).arrayBuffer())));
            images++;
          }
        }
        // Every lap drawn as the car the host draws it as.
        for (const lap of laps) {
          const a = carBody({ ...lap }, [host]);
          const b = carBody({ ...lap }, packs);
          expect([b.match.kind, b.match.car?.key, b.model?.name], JSON.stringify(lap.car)).toEqual([a.match.kind, a.match.car?.key, a.model?.name]);
        }
        const sent = files.reduce((n, f) => n + f.size, 0);
        say(`${c.file}: ${laps.length} different cars in the laps, ${here.length} of ${host.cars.length} cars shared (${images} images compared), ${needs.standIns.length} drawn as the viewer's own; whole ${mb(statSync(`${cfg.levels}/${c.file}`).size)} -> ${mb(sent)}`);
      },
      900_000,
    );

  for (const p of cfg.people ?? [])
    it(
      `${p.pack}: each unit the recordings are drawn with is the host's`,
      async () => {
        const dir = `${cfg.levels}/model-packs/${p.pack}`;
        const doc = JSON.parse(readFileSync(`${dir}/model-pack.json`, 'utf8')) as { game: string; units: Record<string, PackFileEntry> };
        const game = packGameName(doc.game);
        const units: Record<string, ModelPackUnit> = {};
        for (const [id, e] of Object.entries(doc.units)) if (packEntryServable(e)) units[id.toLowerCase()] = { tag: id, ...packIndexUnit(e) };
        installModelPackIndex(CATALOG, { version: 1, packs: [{ game, units }] }, FIGURES, ALIASES);
        const need = new Set<string>();
        const stand = new Set<string>();
        for (const f of p.data) {
          const d = await table(f);
          const n = modelNeedsOf(d);
          for (const u of n.byGame.get(game) ?? []) need.add(u);
          for (const s of n.standIns) stand.add(s);
          say(`  ${p.pack}: ${d.count} rows, ${n.byGame.get(game)?.size ?? 0} units`);
        }
        expect(need.size).toBeGreaterThan(0);
        const entry = (id: string) => Object.entries(doc.units).find(([k]) => k.toLowerCase() === id)![1];
        const paths = ['model-pack.json', ...new Set([...need].map((id) => entry(id).file!))];
        const files = await Promise.all(paths.map((f) => shared(f, `${dir}/${f}`)));
        const member = (await modelPackOf(game, files))!;
        expect(Object.keys(member.units).filter((u) => need.has(u)).sort()).toEqual([...need].sort());
        let rigs = 0;
        for (const id of need) {
          const { tag, at, ...unit } = member.units[id];
          const { tag: _tag, ...own } = units[id];
          expect(unit, id).toEqual(own);
          if (own.rig) rigs++;
          // Its model names no file outside itself: its textures and buffers came with it.
          const glb = readFileSync(`${dir}/${entry(id).file}`);
          expect(at, id).toBe(`shared:${sha(glb)}:${(doc as { scale?: number }).scale ?? 1}`);
          const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString()) as { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
          for (const x of [...(json.buffers ?? []), ...(json.images ?? [])]) expect(x.uri === undefined || x.uri.startsWith('data:'), id).toBe(true);
          expect(tag).toHaveLength(16);
        }
        const all = filesIn(dir).reduce((n, f) => n + statSync(`${dir}/${f}`).size, 0);
        say(`${p.pack}: ${need.size} of ${Object.keys(units).length} units shared (${rigs} with joints), ${stand.size} stand-ins; whole ${mb(all)} -> ${mb(files.reduce((n, f) => n + f.size, 0))}`);
      },
      900_000,
    );
});
