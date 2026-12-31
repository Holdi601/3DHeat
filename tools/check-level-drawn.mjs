/**
 * Level gate: the desktop app draws the level of a match (2026-12-31: a build that showed no level at all passed
 * every other check, none of them had a level in it).
 *
 * A made-up match (`.3dheat`, game and map named, ten people walking) is opened in an app with a levels folder of its
 * own that holds that map (`make-town-level.mjs`: ground, a hall, placed houses, trees and fences), so the app has to
 * find and load the level by itself, as for a user. The app's own picture (`captureFrame`: the native viewport's) is
 * taken of the heat, of the match's units and from between the houses; then the level is taken out of the view and
 * the same three pictures are taken again. Where the level is drawn most of the picture differs.
 *
 *   node tools/check-level-drawn.mjs --target app --exe <3dheat-app.exe> [--hidden] [--out DIR] [--dir DIR] [--shots]
 *     --out    verdict.txt, level-drawn.json and with --shots the pictures (default: %TEMP%\heat3d-level-drawn)
 *     --dir    the app's own data folder, emptied at the start (default: <out>\data)
 *     --break  the level is taken out before the first pictures: the gate has to fail (proof that it sees it)
 *
 * Exit 0: the level is drawn in all three; 1: it is missing in one, or never came; 2: the run could not judge (the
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
const LEAST = { heat: 35, units: 35, inside: 35 };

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

const verdict = (code, text, result = null) => {
  writeFileSync(join(OUT, 'verdict.txt'), `${text}\n`);
  writeFileSync(join(OUT, 'level-drawn.json'), JSON.stringify({ code, text, views: result }, null, 1));
  say(`${['PASS', 'FAIL', 'NOT JUDGED'][code]}: ${text}`);
  process.exitCode = code;
};

const levels = join(OUT, 'levels');
rmSync(levels, { recursive: true, force: true });
mkdirSync(join(levels, 'synthgame', 'synthtown'), { recursive: true });
writeFileSync(join(levels, 'synthgame', 'synthtown', 'synthtown.glb'), townLevel({ size: 300, houses: 100, trees: 100, fences: 40 }));
const match = join(OUT, 'made-up.3dheat');
await writeMatch(match);

let app = null;
try {
  app = await openAppPage({ exe: resolve(opt('exe')), dir: DIR, env: { HEAT3D_LEVELS: levels } });
  const { page } = app;
  say('app open');
  await page.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 20_000 });
  await dropInApp(page, [match]);
  const until = Date.now() + 25_000;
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
    if (has('break')) await page.evaluate(() => globalThis.__3dheat_engine.renderer.setLevel(null));
    const VIEWS = [['heat', 'heat', [90, 80, 90], [0, 0, 0]], ['units', 'match', [90, 80, 90], [0, 0, 0]], ['inside', 'match', [55, 2, 40], [0, 4, 0]]];
    const pictures = async (tag) => {
      const got = {};
      for (const [name, tab, from, at] of VIEWS) {
        await page.evaluate((w) => document.querySelector(`[data-usage="ws:${w}"]`)?.click(), tab);
        await sleep(700);
        const f = await page.evaluate(async ([from, at]) => {
          const e = globalThis.__3dheat_engine, v = ([x, y, z]) => ({ x, y, z });
          e.placeCamera(v(from), v(at));
          e.invalidate(20);
          await new Promise((r) => setTimeout(r, 700));
          e.placeCamera(v(from), v(at));
          e.invalidate(20);
          await new Promise((r) => setTimeout(r, 200));
          const f = await e.captureFrame();
          if (!f) return null;
          const x = new Uint8Array(f.rgba.buffer, f.rgba.byteOffset, f.rgba.byteLength);
          let s = '';
          for (let i = 0; i < x.length; i += 32768) s += String.fromCharCode(...x.subarray(i, i + 32768));
          return { width: f.width, height: f.height, b64: btoa(s) };
        }, [from, at]);
        if (!f) throw new Error(`no picture (${name})`);
        const rgba = Buffer.from(f.b64, 'base64');
        got[name] = { width: f.width, height: f.height, rgba };
        if (has('shots')) writeFileSync(join(OUT, `${name}-${tag}.png`), png(f.width >> 1, f.height >> 1, (x, y) => { const i = (y * 2 * f.width + x * 2) * 4; return [rgba[i], rgba[i + 1], rgba[i + 2], 255]; }));
      }
      return got;
    };
    const withIt = await pictures('level');
    await page.evaluate(() => globalThis.__3dheat_engine.renderer.setLevel(null));
    const without = await pictures('empty');
    const views = Object.fromEntries(VIEWS.map(([n]) => [n, { changed: Math.round(changedShare(withIt[n], without[n]) * 10) / 10, least: LEAST[n] }]));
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
