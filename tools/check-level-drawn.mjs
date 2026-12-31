/**
 * Level gate: the desktop app draws the level of a match (2026-12-31: a build that showed no level at all passed
 * every other check, none of them had a level in it).
 *
 * A made-up match (`.3dheat`, game and map named, ten people walking) is opened in an app with a levels folder of its
 * own that holds that map (`make-town-level.mjs`: ground, a hall, placed houses, trees and fences), so the app has to
 * find and load the level by itself, as for a user. The app's own picture (`captureFrame`: the native viewport's) is
 * taken of the heat, of the match's units and from between the houses; then the level is taken out of the view and
 * the same pictures are taken again. Where the level is drawn most of the picture differs.
 *
 * Before them one picture of a view nobody touches (`still`): the level opened once more while the heat has long
 * settled. Every other picture moves the camera first, and that alone brought back a level that came after the last
 * scene was drawn: until then a user saw none. The same once more with a big map that goes on the card in slabs, one
 * a scene (`big`), as War Thunder's do half a minute after the match was opened.
 *
 *   node tools/check-level-drawn.mjs --target app --exe <3dheat-app.exe> [--hidden] [--out DIR] [--dir DIR] [--shots]
 *     --out    verdict.txt, level-drawn.json and with --shots the pictures (default: %TEMP%\heat3d-level-drawn)
 *     --dir    the app's own data folder, emptied at the start (default: <out>\data)
 *     --slow   waits this many times as long (a PC that draws without a graphics card: 4)
 *     --cdp    the page's DevTools port (default: a free one by chance)
 *     --break  the level is taken out before the first pictures: the gate has to fail (proof that it sees it)
 *
 * Exit 0: the level is drawn in every picture; 1: it is missing in one, or never came; 2: the run could not judge (the
 * app did not start, no match, no picture). Always hidden; hold the GPU lock (agent rules) while it runs.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { writeContainer } from './container.mjs';
import { changedShare } from './level-drawn.mjs';
import { townLevel } from './make-town-level.mjs';
import { dropInApp, openAppPage } from './release-app-page.mjs';
import { png } from './synthetic-cars.mjs';

const opt = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1]; };
const has = (n) => process.argv.includes(`--${n}`);
const SLOW = Number(opt('slow') ?? 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SLOW));
if ((opt('target') ?? 'app') !== 'app' || !opt('exe')) {
  console.log('usage: node tools/check-level-drawn.mjs --target app --exe <3dheat-app.exe> [--hidden] [--out DIR] [--dir DIR] [--shots] [--break]');
  process.exit(2);
}
const OUT = resolve(opt('out') ?? join(process.env.TEMP ?? '.', 'heat3d-level-drawn'));
const DIR = resolve(opt('dir') ?? join(OUT, 'data'));
mkdirSync(OUT, { recursive: true });
const t0 = Date.now();
const say = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${m}`);

/** The least share of the picture (%) that has to change with the level, per view: about half of what a good build has. */
const LEAST = { still: 25, big: 35, heat: 35, units: 35, inside: 35 };

/** Ten people walking the middle of the town for two minutes, and the map it was on. */
async function writeMatch(file) {
  const n = 10, steps = 480, names = ['time', 'match', 'track', 'player', 'team', 'event', 'x', 'y', 'z'];
  const c = Object.fromEntries(names.map((k) => [k, []]));
  for (let s = 0; s < steps; s++) {
    for (let u = 0; u < n; u++) {
      const a = s / 40 + (u * Math.PI * 2) / n, r = 30 + u * 6;
      const row = { time: s / 4, match: 'made-up', track: `p${u}`, player: `Player ${u}`, team: u % 2 ? 'Blue' : 'Red', event: s % 60 === 59 ? 'fire' : 'position', x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
      for (const k of names) c[k].push(row[k]);
    }
  }
  const hints = {
    version: 1, kind: 'synthetic', game: 'synthgame', axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1 },
    columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'track', teamId: 'team', sessionId: 'match', extra: ['event', 'player'] },
  };
  const table = `${file}.parquet`;
  const type = (k) => (['time', 'x', 'y', 'z'].includes(k) ? 'DOUBLE' : 'STRING');
  writeFileSync(table, Buffer.from(parquetWriteBuffer({ columnData: names.map((k) => ({ name: k, type: type(k), data: c[k] })), kvMetadata: [{ key: 'heat3d', value: JSON.stringify(hints) }] })));
  await writeContainer(file, [{ file: table, role: 'table' }], { game: 'synthgame', match: 'made-up', map: 'synthtown', mode: 'test' });
  rmSync(table);
}

const save = (name, { width, height, rgba }) =>
  writeFileSync(join(OUT, `${name}.png`), png(width >> 1, height >> 1, (x, y) => { const i = (y * 2 * width + x * 2) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2], 255]; }));

const verdict = (code, text, result = null) => {
  writeFileSync(join(OUT, 'verdict.txt'), `${text}\n`);
  writeFileSync(join(OUT, 'level-drawn.json'), JSON.stringify({ code, text, views: result }, null, 1));
  say(`${['PASS', 'FAIL', 'NOT JUDGED'][code]}: ${text}`);
  process.exitCode = code;
};

/** Hills, a million triangles in one mesh: enough for a dozen slabs of 1 MB (`HEAT3D_LEVEL_SLAB_MB`). */
function hills(n = 700, size = 300) {
  const pos = new Float32Array(n * n * 3);
  for (let i = 0, o = 0; i < n; i++) for (let k = 0; k < n; k++) {
    pos[o++] = (k / (n - 1) - 0.5) * size;
    pos[o++] = 4 * Math.sin(k / 23) * Math.cos(i / 31) + 0.4 * Math.sin(k * 1.7) * Math.sin(i * 1.3) - 4.5;
    pos[o++] = (i / (n - 1) - 0.5) * size;
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  for (let i = 0, o = 0; i < n - 1; i++) for (let k = 0; k < n - 1; k++) {
    const a = i * n + k;
    idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], o);
    o += 6;
  }
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  let json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'ground:hills', mesh: 0 }],
    materials: [{ name: 'ground', pbrMetallicRoughness: { baseColorFactor: [0.42, 0.5, 0.32, 1], metallicFactor: 0 } }],
    meshes: [{ name: 'ground', primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n * n, type: 'VEC3', min: [-size / 2, -10, -size / 2], max: [size / 2, 1, size / 2] },
      { bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
  });
  json += ' '.repeat((4 - (json.length % 4)) % 4);
  const words = (...w) => Buffer.from(new Uint32Array(w).buffer);
  return Buffer.concat([words(0x46546c67, 2, 28 + json.length + bin.length), words(json.length, 0x4e4f534a), Buffer.from(json), words(bin.length, 0x004e4942), bin]);
}

const levels = join(OUT, 'levels');
rmSync(levels, { recursive: true, force: true });
mkdirSync(join(levels, 'synthgame', 'synthtown'), { recursive: true });
writeFileSync(join(levels, 'synthgame', 'synthtown', 'synthtown.glb'), townLevel({ size: 300, houses: 100, trees: 100, fences: 40 }));
mkdirSync(join(levels, 'synthgame', 'synthhills'), { recursive: true });
writeFileSync(join(levels, 'synthgame', 'synthhills', 'synthhills.glb'), hills());
const match = join(OUT, 'made-up.3dheat');
await writeMatch(match);

let app = null;
try {
  app = await openAppPage({ exe: resolve(opt('exe')), dir: DIR, ...(opt('cdp') ? { cdp: Number(opt('cdp')) } : {}), env: { HEAT3D_LEVELS: levels, HEAT3D_LEVEL_SLAB_MB: '1' } });
  const { page } = app;
  say('app open');
  await page.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 20_000 });
  await dropInApp(page, [match]);
  const until = Date.now() + 25_000 * SLOW;
  let there = null;
  while (Date.now() < until && !there) {
    there = await page.evaluate(() => (globalThis.__heat3dSoak.state().rows > 0 && globalThis.__heat3dSoak.state().level && globalThis.__3dheat_engine.live.levelBytes > 0 ? globalThis.__heat3dSoak.state().level : null));
    if (!there) await sleep(200);
  }
  const state = await page.evaluate(() => globalThis.__heat3dSoak.state());
  if (!state.rows) verdict(2, `the match did not load (${state.error ?? 'no rows'})`);
  else if (!there) verdict(1, 'the level of the match never came: not found in the levels folder, or not read');
  else {
    say(`${state.rows} rows, level "${there}"`);
    await page.evaluate(() => { globalThis.__heat3dSoak.play(false); globalThis.__heat3dSoak.seek(0.5); });
    await sleep(1500);
    // Settled, then the level again, and nothing touched until the picture.
    const paths = await page.evaluate(() => globalThis.__heat3dSoak.levels());
    const openAgain = async (name) => {
      const path = paths.find((p) => p.includes(name));
      if (!path || !(await page.evaluate((p) => globalThis.__heat3dSoak.openLevel(p), path))) throw new Error(`${name} does not open`);
    };
    await openAgain('synthtown');
    await sleep(3500);
    if (has('break')) await page.evaluate(() => globalThis.__3dheat_engine.renderer.setLevel(null));
    const VIEWS = [['heat', 'heat', [90, 80, 90], [0, 0, 0]], ['units', 'match', [90, 80, 90], [0, 0, 0]], ['inside', 'match', [55, 2, 40], [0, 4, 0]]];
    const pictures = async (tag) => {
      const got = {};
      for (const [name, tab, from, at] of VIEWS) {
        await page.evaluate((w) => document.querySelector(`[data-usage="ws:${w}"]`)?.click(), tab);
        await sleep(700);
        const f = await page.evaluate(async ([from, at, slow]) => {
          const e = globalThis.__3dheat_engine, v = ([x, y, z]) => ({ x, y, z });
          e.placeCamera(v(from), v(at));
          e.invalidate(20);
          await new Promise((r) => setTimeout(r, 700 * slow));
          e.placeCamera(v(from), v(at));
          e.invalidate(20);
          await new Promise((r) => setTimeout(r, 200 * slow));
          const f = await e.captureFrame();
          if (!f) return null;
          const x = new Uint8Array(f.rgba.buffer, f.rgba.byteOffset, f.rgba.byteLength);
          let s = '';
          for (let i = 0; i < x.length; i += 32768) s += String.fromCharCode(...x.subarray(i, i + 32768));
          return { width: f.width, height: f.height, b64: btoa(s) };
        }, [from, at, SLOW]);
        if (!f) throw new Error(`no picture (${name})`);
        const rgba = Buffer.from(f.b64, 'base64');
        got[name] = { width: f.width, height: f.height, rgba };
        if (has('shots')) save(`${name}-${tag}`, got[name]);
      }
      return got;
    };
    const still = async () => {
      const b64 = await page.evaluate(async () => {
        const x = new Uint8Array(await globalThis.__TAURI_INTERNALS__.invoke('viewport_capture', { after: 0 }));
        let s = '';
        for (let i = 0; i < x.length; i += 32768) s += String.fromCharCode(...x.subarray(i, i + 32768));
        return btoa(s);
      });
      const d = Buffer.from(b64, 'base64');
      return { width: d.readUInt32LE(0), height: d.readUInt32LE(4), rgba: d.subarray(8) };
    };
    const eye = () => page.evaluate(() => { const c = globalThis.__3dheat_engine.camera; return [c.position.x, c.position.y, c.position.z, c.yaw, c.pitch]; });
    const at = await eye();
    const untouched = await still();
    const withIt = { still: untouched, ...(await pictures('level')) };
    /** The heat again, seen as at first. */
    const back = async () => {
      for (const look of [false, true]) {
        await page.evaluate(([at, look]) => {
          if (!look) document.querySelector('[data-usage="ws:heat"]')?.click();
          const c = globalThis.__3dheat_engine.camera;
          c.position.set(at[0], at[1], at[2]);
          c.yaw = at[3];
          c.pitch = at[4];
          c.moved = true;
          globalThis.__3dheat_engine.invalidate(20);
        }, [at, look]);
        await sleep(700);
      }
    };
    await back();
    await openAgain('synthhills');
    await sleep(6000);
    if (has('break')) await page.evaluate(() => globalThis.__3dheat_engine.renderer.setLevel(null));
    withIt.big = await still();
    await page.evaluate(() => globalThis.__3dheat_engine.renderer.setLevel(null));
    const without = await pictures('empty');
    await back();
    without.still = without.big = await still();
    if (has('shots')) for (const [n, p] of [['still-level', withIt.still], ['big-level', withIt.big], ['still-empty', without.still]]) save(n, p);
    const views = Object.fromEntries(['still', 'big', ...VIEWS.map(([n]) => n)].map((n) => [n, { changed: Math.round(changedShare(withIt[n], without[n]) * 10) / 10, least: LEAST[n] }]));
    for (const [n, v] of Object.entries(views)) say(`${n}: the level fills ${v.changed} % of the picture (at least ${v.least} %)`);
    const bad = Object.entries(views).filter(([, v]) => v.changed < v.least);
    if (bad.length) verdict(1, `the level is not drawn: ${bad.map(([n, v]) => `${n} ${v.changed} % of the picture, at least ${v.least} %`).join(', ')}`, views);
    else verdict(0, `the level is drawn (${Object.entries(views).map(([n, v]) => `${n} ${v.changed} %`).join(', ')})`, views);
  }
} catch (e) {
  verdict(2, `could not judge: ${e.message.slice(0, 400)}`);
} finally {
  await app?.close();
}
process.exit();
