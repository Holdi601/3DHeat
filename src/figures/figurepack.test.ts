import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { ALIASES, CATALOG, FIGURES } from './catalog';
import { installFigurePack, installFigurePackIndex, loadPackFigures, PACK_FETCHES_AT_ONCE, setPackDataRoom, packFigureData, packFigureFailure, packFigureReason, packFigureLoaded, removeFigurePack, type FigurePack } from './figurepack';
import { decodePackFigure, encodePackFigure, lodWords } from './figurepackBin';
import { figureForName } from './match';
import { syntheticGlb } from './syntheticGlb';
import type { MeshFigureData } from './meshfig';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** A one-box hull, packed as the packer does (u16 part count, vertex and triangle counts, positions over box, indices). */
function boxFigure(): MeshFigureData {
  const p = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1].map((v) => v * 65535);
  const t = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];
  const u = new Uint16Array([1, 8, 12, ...p, ...t]);
  const b64 = Buffer.from(u.buffer).toString('base64');
  return { anchor: 'ground', box: [-2, 0, -1, 2, 2, 1], parts: [{ name: 'hull', pivot: [0, 0, 0] }], lods: [b64, b64, b64] };
}

describe('the local figure pack', () => {
  it('replaces the figures it names while installed and puts them back', () => {
    const name = 'tiger-i-e';
    const before = CATALOG[name].build();
    const pack: FigurePack = { version: 1, figures: { [name]: boxFigure(), 'no-such-figure': boxFigure() } };
    expect(installFigurePack(CATALOG, pack, FIGURES)).toBe(1);
    try {
      const t = CATALOG[name].build();
      expect(t.max[0] - t.min[0]).toBeCloseTo(4, 2);
      expect(t.triangles).toBe(12);
      expect(FIGURES[name]().triangles).toBe(12);
    } finally {
      removeFigurePack(CATALOG, FIGURES);
    }
    expect(CATALOG[name].build().triangles).toBe(before.triangles);
  });

  it('draws a unit of another shape as its own variant while installed', () => {
    const name = 'tiger-i-e';
    const variant = `${name}@test-unit`;
    const pack: FigurePack = { version: 1, figures: { [variant]: boxFigure() }, units: { 'Test_Unit_X': variant, 'test_unit_y': 'no-such@figure' } };
    expect(installFigurePack(CATALOG, pack, FIGURES, ALIASES)).toBe(1);
    try {
      expect(CATALOG[variant].domain).toBe(CATALOG[name].domain);
      expect(CATALOG[variant].build().triangles).toBe(12);
      expect(figureForName('test_unit_x')).toBe(variant);
      expect(ALIASES['test_unit_y']).toBeUndefined();
    } finally {
      removeFigurePack(CATALOG, FIGURES);
    }
    expect(CATALOG[variant]).toBeUndefined();
    expect(FIGURES[variant]).toBeUndefined();
    expect(ALIASES['test_unit_x']).toBeUndefined();
  });

  it('sends a figure binary and gets the same figure back', () => {
    const m = boxFigure();
    const back = decodePackFigure(encodePackFigure(m)) as MeshFigureData;
    expect(back.box).toEqual(m.box);
    expect(back.parts).toEqual(m.parts);
    for (let i = 0; i < m.lods.length; i++) expect(Array.from(lodWords(back.lods[i]))).toEqual(Array.from(lodWords(m.lods[i])));
    // Two parts, positions jumping across the whole range and indices going back and forth: still bit for bit.
    const words = [2, 3, 1, 2, 2, 0, 65535, 1, 65535, 0, 40000, 7, 7, 7, 2, 0, 1, 12, 65535, 0, 0, 65535, 9, 0, 1, 1, 0, 1, 1];
    const odd = { ...m, lods: [new Uint16Array(words)] };
    expect(Array.from(lodWords(decodePackFigure(encodePackFigure(odd))!.lods[0]))).toEqual(words);
    expect(decodePackFigure(new Uint8Array(16))).toBeNull();
  });

  it('takes a figure from an index only once its data is fetched', async () => {
    const name = 'tiger-i-e';
    const variant = `${name}@test-lazy`;
    const before = CATALOG[name].build().triangles;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(encodePackFigure(boxFigure()).slice().buffer, { status: 200 });
    });
    try {
      expect(installFigurePackIndex(CATALOG, { version: 1, figures: { [name]: 'a1', [variant]: 'b2' }, units: { test_lazy_unit: variant } }, FIGURES, ALIASES)).toBe(2);
      expect(figureForName('test_lazy_unit')).toBe(variant);
      expect(asked).toEqual([]);
      // Not here yet: the catalogue's own figure (the variant its kin's), and the data is asked for.
      expect(CATALOG[variant].build().triangles).toBe(before);
      await loadPackFigures([name, variant, 'not-in-the-index']);
      expect(packFigureLoaded(name) && packFigureLoaded(variant)).toBe(true);
      expect(asked.length).toBe(2);
      expect(asked.every((u) => /\/f\/.+\?v=(a1|b2)$/.test(u))).toBe(true);
      expect(CATALOG[name].build().triangles).toBe(12);
      expect(CATALOG[variant].build().triangles).toBe(12);
      await loadPackFigures([name]);
      expect(asked.length).toBe(2);
    } finally {
      removeFigurePack(CATALOG, FIGURES);
      vi.unstubAllGlobals();
    }
    expect(CATALOG[name].build().triangles).toBe(before);
    expect(CATALOG[variant]).toBeUndefined();
    expect(packFigureLoaded(name)).toBe(false);
  });

  it("takes a figure as the app's window server sends it: the pack file's JSON, packed here", async () => {
    const name = 'tiger-i-e';
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(boxFigure()), { status: 200, headers: { 'content-type': 'application/json' } }));
    try {
      installFigurePackIndex(CATALOG, { version: 1, figures: { [name]: 'a1' } }, FIGURES, ALIASES);
      await loadPackFigures([name]);
      expect(packFigureLoaded(name)).toBe(true);
      expect(CATALOG[name].build().triangles).toBe(12);
      // The same words as the development server's binary form gives.
      const same = decodePackFigure(encodePackFigure(boxFigure()))!;
      expect(packFigureData(name)!.lods.map((l) => Array.from(lodWords(l)))).toEqual(same.lods.map((l) => Array.from(lodWords(l))));
    } finally {
      removeFigurePack(CATALOG, FIGURES);
      vi.unstubAllGlobals();
    }
  });

  it('says why a figure is not to be had, never a silent stand-in', async () => {
    const [refused, unread, absent] = ['tiger-i-e', 't-72b3', 'm1a2-sep'];
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.includes(absent)) return new Response(null, { status: 404 });
      // A model of an unknown layout, as the app's window server sends it: its parts have names the reader does not know.
      if (url.includes(refused)) return new Response(syntheticGlb({ limb: { lo: [0, 0, 0], hi: [1, 1, 1] } }).slice().buffer, { status: 200, headers: { 'content-type': 'model/gltf-binary' } });
      return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      installFigurePackIndex(CATALOG, { version: 1, figures: { [refused]: 't', [unread]: 't', [absent]: 't' } }, FIGURES, ALIASES);
      await loadPackFigures([refused, unread, absent]);
      expect([refused, unread, absent].map(packFigureFailure)).toEqual(['gone', 'gone', 'gone']);
      expect(packFigureReason(refused)).toBe('no geometry');
      expect(packFigureReason(unread)).not.toBe('no data');
      expect(packFigureReason(absent)).toBe('the server answered 404');
    } finally {
      removeFigurePack(CATALOG, FIGURES);
      vi.unstubAllGlobals();
    }
  });

  it('fetches a few models at a time, says which failures are worth another try, and fetches those again', async () => {
    const names = ['tiger-i-e', 'leopard-2a6', 't-72b3', 'm1a2-sep', 'challenger-2', 'leclerc'].filter((n) => CATALOG[n]);
    expect(names.length).toBeGreaterThan(PACK_FETCHES_AT_ONCE);
    let running = 0;
    let most = 0;
    const status = new Map<string, number>([[names[0], 503], [names[1], 404]]);
    vi.stubGlobal('fetch', async (url: string) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      const name = decodeURIComponent(/\/f\/([^?]+)/.exec(url)![1]);
      const s = status.get(name) ?? 200;
      if (s === 0) throw new TypeError('network');
      return new Response(s === 200 ? encodePackFigure(boxFigure()).slice().buffer : null, { status: s });
    });
    try {
      installFigurePackIndex(CATALOG, { version: 1, figures: Object.fromEntries(names.map((n) => [n, 't'])) }, FIGURES, ALIASES);
      await loadPackFigures(names);
      expect(most).toBeLessThanOrEqual(PACK_FETCHES_AT_ONCE);
      expect(packFigureFailure(names[0])).toBe('retry');
      expect(packFigureFailure(names[1])).toBe('gone');
      expect(names.slice(2).every((n) => packFigureLoaded(n) && packFigureFailure(n) === undefined)).toBe(true);
      // The busy server answers now: asked again, it is here.
      status.set(names[0], 200);
      await loadPackFigures([names[0]]);
      expect(packFigureLoaded(names[0])).toBe(true);
      expect(packFigureFailure(names[0])).toBeUndefined();
      // A dropped line is worth another try too.
      status.set(names[1], 0);
      await loadPackFigures([names[1]]);
      expect(packFigureFailure(names[1])).toBe('retry');
    } finally {
      removeFigurePack(CATALOG, FIGURES);
      vi.unstubAllGlobals();
    }
  });

  it('keeps only the models read last in a worker, and reads one let go again', async () => {
    const names = ['room-a', 'room-b', 'room-c'];
    for (const n of names) (CATALOG as Record<string, unknown>)[n] = { ...CATALOG[Object.keys(CATALOG)[0]] };
    const asked: string[] = [];
    vi.useFakeTimers({ now: 0, toFake: ['performance', 'setTimeout', 'setInterval', 'clearInterval', 'clearTimeout'] });
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(encodePackFigure(boxFigure()).slice().buffer, { status: 200 });
    });
    try {
      installFigurePackIndex(CATALOG, { version: 1, figures: Object.fromEntries(names.map((n) => [n, 't'])) }, FIGURES, ALIASES);
      setPackDataRoom(1);
      for (const n of names) {
        await loadPackFigures([n]);
        // The one just read stays: its build comes next.
        expect(packFigureLoaded(n)).toBe(true);
        vi.advanceTimersByTime(30_000);
      }
      expect(names.map(packFigureLoaded)).toEqual([false, false, false]);
      await loadPackFigures([names[0]]);
      expect([packFigureLoaded(names[0]), asked.length]).toEqual([true, 4]);
    } finally {
      setPackDataRoom(Infinity);
      vi.useRealTimers();
      vi.unstubAllGlobals();
      removeFigurePack(CATALOG, FIGURES);
      for (const n of names) delete (CATALOG as Record<string, unknown>)[n];
    }
  });

  it('ignores what is not a pack', () => {
    expect(installFigurePack(CATALOG, { version: 2, figures: {} } as unknown as FigurePack)).toBe(0);
    expect(installFigurePack(CATALOG, { version: 1, figures: { 'tiger-i-e': { anchor: 'ground' } } } as unknown as FigurePack)).toBe(0);
  });

  it('never enters the repository', () => {
    // The ignore rules guard the pack's usual names, and no tracked file is one (or holds a carved figure).
    const ignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');
    for (const rule of ['local-pack/', 'figure-pack*.json', '*.figpack.json']) expect(ignore).toContain(rule);
    let files: string[];
    try {
      files = execFileSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
    } catch {
      return; // not a git checkout: nothing tracked to look at
    }
    expect(files.filter((f) => /(^|\/)local-pack\/|figure-pack[^/]*\.json$|\.figpack\.json$/i.test(f))).toEqual([]);
    // A carved figure's mark in any tracked source or data file: one `git grep` (reading every file here took
    // seconds under a full test run). Exit 1 is "none found".
    const run = () => spawnSync('git', ['grep', '-l', '-E', '"carved"[[:space:]]*:[[:space:]]*true', '--', '*.json', '*.ts', '*.js', ':!exporters/'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 26 });
    let grep = run();
    // A process the machine could not start just then (no status) is tried once more.
    if (grep.status === null) grep = run();
    expect(grep.status === 0 || grep.status === 1, `git grep: status ${grep.status}, ${grep.error ?? ''} ${grep.stderr}`).toBe(true);
    expect(grep.stdout.split('\n').filter(Boolean)).toEqual([]);
    // Two git processes: room for them while the whole suite runs.
  }, 30_000);
});
