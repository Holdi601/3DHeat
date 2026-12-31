/**
 * Rendered check of near misses (docs/near-misses.md) on synthetic War Thunder-like battles: a red tank shot at by
 * a blue one 600 m away, 20 hits on the red tank and 120 near misses (two thirds passing 0.5-1.5 m under it, a
 * third landing 5-20 m short). Checks, with screenshots to `--shot`:
 *
 *   1. map heat, near misses on, at the target, at the shooter and at the impact: each draws (the heat's own count
 *      of rows drawn is the near misses), and the shooter's heat stands 600 m from the target's;
 *   2. the Vehicles tab with "Narrowly missed" and "Both": the scene has the misses' blobs (triangles) round the
 *      figure, and "How far shots pass by" says "Usually ... too low";
 *   3. frame times (p50, p99, max of the page's frame intervals) while the camera circles the map heat with near
 *      misses at the shooter: one match, and `--many` (default 2000) matches overlaid.
 *
 *   4. with `--data=<file>[,<file>...]` (or the paths in `<shot>/data.txt`) (converted recordings with `nearmiss` rows, kept local): each loaded through
 *      the app, the near misses read, the map heat at the target and at the shooter and the most-missed unit's
 *      misses shot, the sentence said, and the frame times while the camera circles.
 *
 *   node tools/check-near-misses.mjs [--shot=<dir>] [--many=2000] [--data=<files>] [--url=http://127.0.0.1:5296/] [--port=5296] [--strict]
 *
 * With `--ui=<dir>`: the near-miss parts of the side bar shot at 1366 and 1600 px wide (synthetic data): the
 * Heatmap's Filter page, the Vehicles tab's Display, Filter and Analyse pages, the replay with Display > Near misses.
 *
 * `--strict` fails (exit 1) when a check fails or a frame p99 is over 25 ms / a max over 100 ms. Starts its own dev
 * server unless `--url` is given; hold the GPU lock (agent rules) - it uses the graphics card, headless. The
 * browser is closed when its processes pass 10 GB. Synthetic data only.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from './browser-guard.mjs';

const argv = process.argv.slice(2);
const opt = (name, def = null) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const PORT = Number(opt('port', 5296));
const MANY = Number(opt('many', 2000));
const SHOT = opt('shot');
const UI = opt('ui');
if (UI) mkdirSync(UI, { recursive: true });
const STRICT = argv.includes('--strict');
/** Side-bar shots: added to each name (`--ui-suffix=-new`), the widths (`--widths=1366`), the language (`--lang=de`). */
const UI_SUFFIX = opt('ui-suffix', '');
const WIDTHS = (opt('widths') ?? '1366,1600').split(',').map(Number).filter((w) => w > 0);
const LANG = opt('lang');
/** Real recordings: `--data`, else one path a line in `<shot>/data.txt` (for a run queued before the files came). */
const listed = () => {
  try {
    return SHOT ? readFileSync(path.join(SHOT, 'data.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
};
const DATA = opt('data') ? opt('data').split(',').filter(Boolean) : listed();
if (SHOT) mkdirSync(SHOT, { recursive: true });

let server = null;
let base = opt('url');
if (!base) {
  base = `http://127.0.0.1:${PORT}/`;
  // A server already on the port is somebody else's (another checkout): its pages would be checked, not ours.
  const taken = await fetch(base).then(() => true, () => false);
  if (taken) {
    console.log(`port ${PORT} is already in use: pick another with --port`);
    process.exit(2);
  }
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const until = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > until || server.exitCode !== null) {
      console.log(`dev server on ${PORT} did not start`);
      process.exit(2);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}
const stopAll = () => {
  if (server && server.exitCode === null) server.kill();
};
process.on('exit', stopAll);

const results = [];
function report(name, pass, detail) {
  results.push(pass);
  console.log(`  ${pass === null ? 'info' : pass ? 'ok  ' : 'FAIL'} near misses / ${name}: ${detail}`);
}

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
});

const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log('  pageerror:', e.message));
await page.routeWebSocket(/./, () => {});
await page.addInitScript((lang) => {
  try {
    localStorage.clear();
    if (lang) localStorage.setItem('heat3d.language', lang);
  } catch {
    // Defaults then.
  }
}, LANG);
await page.goto(`${base}?backend=webgl2${UI ? '&layout=docks' : ''}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
await page.waitForTimeout(1500);
// The first-start notice over the bottom of the view: put away.
await page.getByRole('button', { name: 'OK', exact: true }).click({ timeout: 2000 }).catch(() => {});
await page.click('[data-testid="crash-first"] button, .crash-notice button', { timeout: 2000 }).catch(() => undefined);

/** `matches` battles overlaid, each the red tank, the blue one, 20 hits and 120 near misses; returns the row count. */
async function load(matches) {
  return page.evaluate((matches) => {
    let seed = 7;
    const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const rows = [];
    for (let m = 0; m < matches; m++) {
      // Each match's tanks a little elsewhere, so many overlaid make a field, not one spot.
      const ox = (R() - 0.5) * 400, oz = (R() - 0.5) * 400;
      const red = [20 + ox, 0, oz], blue = [-580 + ox, 2, 40 + oz];
      for (let t = 0; t <= 60; t += 2) {
        rows.push({ m, t, p: 1, ev: 'position', at: red });
        rows.push({ m, t, p: 0, ev: 'position', at: blue });
      }
      for (let i = 0; i < 20; i++) rows.push({ m, t: 5 + i * 2.5, p: 0, ev: 'shot', at: blue, hit: [R() * 3 - 1, 1 + R(), R() - 0.5] });
      for (let i = 0; i < 120; i++) {
        const short = i % 3 === 0;
        const d = short ? 5 + R() * 15 : 0.5 + R();
        rows.push({ m, t: 4 + i * 0.45, p: 1, ev: 'nearmiss', at: red, short, d, burst: Math.floor(i / 3), right: (R() - 0.5) * 1.2, fwd: short ? 3.5 + d : (R() - 0.5) * 2 });
      }
    }
    rows.sort((a, b) => a.m - b.m || a.t - b.t);
    const n = rows.length;
    const cat = (name, vals, of) => ({ name, kind: 'category', data: Uint32Array.from(rows, of), min: 0, max: vals.length - 1, categories: vals });
    const num = (name, of) => ({ name, kind: 'number', data: Float32Array.from(rows, of), min: 0, max: 1 });
    const nm = (r) => r.ev === 'nearmiss';
    const EV = ['position', 'shot', 'nearmiss'];
    const sessions = [];
    for (let m = 0; m < matches; m++) sessions.push(`match ${m}`);
    const sessionRows = new Uint32Array(matches);
    for (const r of rows) sessionRows[r.m]++;
    const s = globalThis.__3dheat.useStore.getState();
    s.setLevel?.(null);
    s.setDataset({
      id: `near-miss-check-${matches}`, name: 'near miss check', count: n,
      px: Float32Array.from(rows, (r) => r.at[0]), py: Float32Array.from(rows, (r) => r.at[1]), pz: Float32Array.from(rows, (r) => r.at[2]),
      time: Float32Array.from(rows, (r) => r.t), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
      yaw: Float32Array.from(rows, () => Math.PI / 2), pitch: new Float32Array(n),
      personId: Uint32Array.from(rows, (r) => r.p), teamId: Uint16Array.from(rows, (r) => r.p),
      personLabels: ['blue tank', 'red tank'], teamLabels: ['blue', 'red'],
      sessionId: Uint32Array.from(rows, (r) => r.m), sessionLabels: sessions, sessionRows,
      sessionStart: new Float32Array(matches), sessionEnd: new Float32Array(matches).fill(60),
      personTeam: Uint16Array.of(0, 1), personSlot: null, teamSizes: Uint32Array.of(1, 1),
      axes: { up: 'y', flipX: false, flipY: false, flipZ: false, scale: 1, game: 'warthunder' },
      attrs: [
        cat('event', EV, (r) => EV.indexOf(r.ev)),
        cat('Event type', ['position', 'fire', 'nearmiss'], (r) => EV.indexOf(r.ev)),
        cat('Vehicle', ['tank-blue', 'tank-red'], (r) => r.p),
        cat('vehicle', ['tank-blue', 'tank-red'], (r) => r.p),
        cat('other', ['', 'red tank', 'blue tank'], (r) => (r.ev === 'shot' ? 1 : nm(r) ? 2 : 0)),
        cat('otherVehicle', ['', 'tank-red'], (r) => (r.ev === 'shot' ? 1 : 0)),
        num('hitLocalX', (r) => (r.hit ? r.hit[0] : NaN)),
        num('hitLocalY', (r) => (r.hit ? r.hit[1] : NaN)),
        num('hitLocalZ', (r) => (r.hit ? r.hit[2] : NaN)),
        cat('weapon', ['', '88mm_gun'], (r) => (r.ev !== 'position' ? 1 : 0)),
        cat('missKind', ['', 'under', 'short'], (r) => (nm(r) ? (r.short ? 2 : 1) : 0)),
        cat('missRole', ['', 'target'], (r) => (nm(r) ? 1 : 0)),
        num('missDistance', (r) => (nm(r) ? r.d : NaN)),
        num('missRight', (r) => (nm(r) ? r.right : NaN)),
        num('missUp', (r) => (nm(r) ? -(1.2 + (r.short ? 0 : r.d)) : NaN)),
        num('missFwd', (r) => (nm(r) ? r.fwd : NaN)),
        num('fromX', (r) => (nm(r) ? r.at[0] - 600 : NaN)),
        num('fromY', (r) => (nm(r) ? 2 : NaN)),
        num('fromZ', (r) => (nm(r) ? r.at[2] + 40 : NaN)),
        num('impactX', (r) => (nm(r) && r.short ? r.at[0] - r.fwd : NaN)),
        num('impactY', (r) => (nm(r) && r.short ? 0 : NaN)),
        num('impactZ', (r) => (nm(r) && r.short ? r.at[2] : NaN)),
        num('burst', (r) => (nm(r) ? r.burst : NaN)),
        num('missCalc', (r) => (nm(r) ? 1 : NaN)),
      ],
      warnings: [],
      bounds: { minX: -900, minY: 0, minZ: -300, maxX: 300, maxY: 4, maxZ: 300 },
      timeRange: [0, 60], timeSorted: false,
    });
    s.setMode('heat');
    s.patchTimeline({ mode: 'all' });
    return n;
  }, matches);
}

const nmSet = (p) => page.evaluate(async (p) => (await globalThis.__3dheat.modules['state/nearMissStore']()).useNearMiss.getState().set(p), p);
const settle = (ms = 2500) => page.waitForTimeout(ms);
const shot = async (name) => SHOT && page.screenshot({ path: path.join(SHOT, `${name}.png`) });
const look = (from, at) => page.evaluate(({ from, at }) => globalThis.__3dheat_engine.placeCamera(from, at), { from, at });

/** The page's frame intervals while the camera circles `at` for `seconds`. */
async function circle(at, radius, seconds) {
  return page.evaluate(
    async ({ at, radius, seconds }) => {
      const eng = globalThis.__3dheat_engine;
      const gaps = [];
      let last = performance.now();
      const t0 = last;
      await new Promise((done) => {
        const step = (now) => {
          gaps.push(now - last);
          last = now;
          const a = ((now - t0) / 1000) * 0.6;
          eng.placeCamera({ x: at.x + Math.cos(a) * radius, y: radius * 0.6, z: at.z + Math.sin(a) * radius }, at);
          if (now - t0 < seconds * 1000) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
      gaps.splice(0, 5);
      const s = [...gaps].sort((a, b) => a - b);
      const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
      return { n: s.length, p50: q(0.5), p99: q(0.99), max: s[s.length - 1] };
    },
    { at, radius, seconds },
  );
}
const ms = (f) => `p50 ${f.p50.toFixed(1)} / p99 ${f.p99.toFixed(1)} / max ${f.max.toFixed(1)} ms (${f.n} frames)`;

try {
  // ---- 1. map heat at the three places.
  const rows = await load(1);
  await nmSet({ on: true, place: 'target', show: 'misses', count: 'situations', closer: 10 });
  await look({ x: -300, y: 500, z: 500 }, { x: -280, y: 0, z: 0 });
  await settle();
  await shot('map-target');
  const drawn = async () => page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    return { resident: e.live.residentRows, heatRows: e.heatRows?.count ?? null, place: e.heatRows?.px?.[0] };
  });
  const tgt = await drawn();
  // Only the rows that add to the heat are drawn (`heatView`): the near misses.
  report('map at target', tgt.heatRows === 120 && tgt.resident === tgt.heatRows, `${tgt.resident} rows on the GPU, ${tgt.heatRows} in the heat, ${rows} in the data`);
  const centre = async () => page.evaluate(() => {
    const e = globalThis.__3dheat_engine;
    const v = e.heatRows;
    const ev = v.attrs.find((a) => a.name.startsWith('\u0000nearmiss.weight'));
    let sx = 0, w = 0;
    for (let i = 0; i < v.count; i++) if (ev.data[i] > 0) (sx += v.px[i] * ev.data[i]), (w += ev.data[i]);
    return w ? sx / w : NaN;
  });
  const atTarget = await centre();
  await nmSet({ place: 'shooter' });
  await settle();
  await shot('map-shooter');
  const atShooter = await centre();
  report('map at shooter', Math.abs(atTarget - atShooter - 600) < 1, `heat centre moved ${(atTarget - atShooter).toFixed(1)} m towards the shooter (600 expected)`);
  await nmSet({ place: 'impact' });
  await look({ x: 0, y: 60, z: 60 }, { x: 10, y: 0, z: 0 });
  await settle();
  await shot('map-impact');
  const atImpact = await centre();
  report('map at impact', atImpact < atTarget && atTarget - atImpact < 25, `impacts ${(atTarget - atImpact).toFixed(1)} m in front of the target`);
  await nmSet({ place: 'target', show: 'share' });
  await look({ x: -300, y: 500, z: 500 }, { x: -280, y: 0, z: 0 });
  await settle();
  await shot('map-share');

  // ---- 2. the unit heat map.
  await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('vehicle'));
  await page.evaluate(async () => (await globalThis.__3dheat.modules['state/vehicleStore']()).useVehicleStore.getState().patch({ vehicle: 'tank-red', turntable: false }));
  await nmSet({ unitShow: 'both' });
  await settle(4000);
  await shot('unit-both');
  await nmSet({ unitShow: 'misses' });
  await settle(2500);
  await shot('unit-misses');
  const tris = await page.evaluate(() => globalThis.__3dheat_engine.vehicleStage?.scene?.frame?.tris?.count ?? -1);
  report('unit misses drawn', tris > 100 * 8 * 3 * 0.9, `${tris} vertices of triangles in the scene (120 misses x 8 triangles expected)`);
  const legend = await page.evaluate(() => [...document.querySelectorAll('[data-nearmiss="unit-legend"] > div')].map((d) => d.textContent?.trim() ?? ''));
  report('unit miss legend', legend.length >= 2 && legend.slice(1).every((l) => /\d/.test(l) || /\(/.test(l)), legend.join(' | ') || 'no legend over the view');
  // In the docks the sentence is on the Analyse page, shown one page at a time.
  if (UI) {
    await page.evaluate(async () => (await globalThis.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setPage('vehicle', 'analyse'));
    await settle(1500);
  }
  const text = await page.evaluate(() => document.body.innerText);
  report('how far shots pass by', /Usually [\d.]+ m too low/.test(text) || /% of the misses/.test(text), (text.match(/(Usually [^\n]*|\d+ % of the misses[^\n]*)/) ?? ['not found'])[0]);
  await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('heat'));

  // ---- the side bar's near-miss parts, for the designer.
  if (UI) {
    const tab = (t) => page.evaluate(async (t) => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab(t), t);
    const open = (t, p) => page.evaluate(async ({ t, p }) => (await globalThis.__3dheat.modules['ui/shell/shellStore']()).useShell.getState().setPage(t, p), { t, p });
    const uiName = (part, width) => path.join(UI, `nearmiss-${part}-${width}${LANG ? `-${LANG}` : ''}${UI_SUFFIX}.png`);
    const unitShots = [];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 768 });
      await nmSet({ on: true, place: 'target', show: 'misses', unitShow: 'hits', matchMarks: false });
      await tab('heat');
      await open('heat', 'filter');
      await settle(2500);
      await page.screenshot({ path: uiName('map-filter', width) });
      await tab('vehicle');
      await page.evaluate(async () => (await globalThis.__3dheat.modules['state/vehicleStore']()).useVehicleStore.getState().patch({ vehicle: 'tank-red', turntable: false }));
      await nmSet({ unitShow: 'both' });
      for (const p of ['display', 'filter', 'analyse']) {
        await open('vehicle', p);
        await settle(2500);
        unitShots.push(await page.screenshot({ path: uiName(`unit-${p}`, width) }));
      }
      await tab('heat');
      await nmSet({ on: false, unitShow: 'hits', matchMarks: true });
      await page.evaluate(() => {
        const s = globalThis.__3dheat.useStore.getState();
        s.setMode('team');
        s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false });
        s.seek(13);
      });
      await open('match', 'display');
      await look({ x: -200, y: 120, z: 160 }, { x: 10, y: 0, z: 0 });
      await settle(2500);
      await page.screenshot({ path: uiName('match-display', width) });
      await page.evaluate(() => globalThis.__3dheat.useStore.getState().setMode('heat'));
      await nmSet({ matchMarks: false });
    }
    await page.setViewportSize({ width: 1280, height: 760 });
    // Each Vehicles page its own picture: the same bytes twice means the page did not turn.
    const same = unitShots.filter((b, i) => unitShots.some((o, j) => j < i && o.equals(b))).length;
    report('side bar shots', same === 0, same ? `${same} of the Vehicles pages' pictures are the same as another` : `in ${UI}, every page its own`);
  }

  // ---- 3. frame times: one match, then many.
  await nmSet({ unitShow: 'hits', place: 'shooter', show: 'misses' });
  await settle();
  const one = await circle({ x: -280, y: 0, z: 0 }, 700, 6);
  report('frames, one match', !STRICT || (one.p99 <= 25 && one.max <= 100), ms(one));
  const manyRows = await load(MANY);
  await nmSet({ on: true, place: 'shooter' });
  await settle(6000);
  await shot('map-many-shooter');
  const many = await circle({ x: -280, y: 0, z: 0 }, 1200, 8);
  report(`frames, ${MANY} matches (${manyRows} rows)`, !STRICT || (many.p99 <= 25 && many.max <= 100), ms(many));

  // ---- 4. real recordings.
  for (let i = 0; i < DATA.length; i++) {
    const file = DATA[i];
    const ext = path.extname(file) || '.parquet';
    const body = readFileSync(file);
    await page.route(`**/__nmprobe/${i}${ext}`, (r) => r.fulfill({ body, contentType: 'application/octet-stream' }));
    await nmSet({ on: false, unitShow: 'hits', place: 'target', show: 'misses', closer: null });
    const info = await page.evaluate(async (url) => {
      const h = globalThis.__3dheat;
      const st = h.useStore;
      st.getState().setDataset?.(null);
      await h.loadUrls([url]);
      const t0 = performance.now();
      while (performance.now() - t0 < 240_000) {
        const s = st.getState();
        if (s.dataset && !s.load?.active) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      const d = st.getState().dataset;
      if (!d) return null;
      st.getState().setMode('heat');
      st.getState().patchTimeline({ mode: 'all' });
      const M = await h.modules['nearmiss/model']();
      let set = M.nearMissesOf(d);
      for (let k = 0; k < 60 && !set.misses.length && M.hasNearMisses(d); k++) {
        await new Promise((r) => setTimeout(r, 500));
        set = M.nearMissesOf(d);
      }
      const byVehicle = new Map();
      for (const m of set.misses) byVehicle.set(m.vehicle, (byVehicle.get(m.vehicle) ?? 0) + 1);
      const top = [...byVehicle].sort((a, b) => b[1] - a[1])[0];
      const kinds = {};
      for (const m of set.misses) kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
      let cx = 0, cz = 0;
      for (const m of set.misses) (cx += m.at[0]), (cz += m.at[2]);
      return { rows: d.count, game: set.game, misses: set.misses.length, situations: set.situations, limits: set.limits, kinds, hasFrom: set.hasFrom, hasImpact: set.hasImpact, hasLocal: set.hasLocal, top: top ?? null, centre: set.misses.length ? { x: cx / set.misses.length, z: cz / set.misses.length } : null };
    }, `/__nmprobe/${i}${ext}`);
    if (!info) {
      report(`real ${i + 1}`, false, 'did not load');
      continue;
    }
    report(`real ${i + 1} read`, info.misses > 0, `${info.rows} rows, game ${info.game}, ${info.misses} near misses in ${info.situations} situations, kinds ${JSON.stringify(info.kinds)}, near ${info.limits.near} m / far ${info.limits.far} m, shooter places ${info.hasFrom}, impacts ${info.hasImpact}, offsets ${info.hasLocal}`);
    if (!info.misses) continue;
    // "Under fire": the hits beside the misses, each once (nearmiss/hitSpots.ts), against the hit analysis' own count.
    const fire = await page.evaluate(async () => {
      const h = globalThis.__3dheat;
      const d = h.useStore.getState().dataset;
      const S = await h.modules['nearmiss/hitSpots']();
      const t0 = performance.now();
      let spots = null;
      while (!(spots = S.hitSpotsSoon(d)) && performance.now() - t0 < 120_000) await new Promise((r) => setTimeout(r, 300));
      if (!spots) return null;
      let placed = 0;
      for (let k = 0; k < spots.rows.length; k++) if (Number.isFinite(spots.xyz[k * 6])) placed++;
      return { hits: spots.rows.length, placed };
    });
    report(`real ${i + 1} under fire`, fire ? fire.hits > 0 : false, fire ? `${fire.hits} hits beside the misses, ${fire.placed} of them placed at their target` : 'hits not worked out in 2 min');
    await nmSet({ on: true, place: 'target' });
    await page.evaluate(() => globalThis.__3dheat_engine.frameAction?.());
    await settle(4000);
    await shot(`real-${i + 1}-target`);
    if (info.hasFrom) {
      await nmSet({ place: 'shooter' });
      await settle(4000);
      await shot(`real-${i + 1}-shooter`);
    }
    const f = info.centre ? await circle({ x: info.centre.x, y: 0, z: info.centre.z }, 400, 6) : null;
    if (f) report(`real ${i + 1} frames`, !STRICT || (f.p99 <= 25 && f.max <= 100), ms(f));
    await nmSet({ place: 'target' });
    const text = await page.evaluate(() => document.body.innerText);
    report(`real ${i + 1} sentence`, null, (text.match(/(Usually [^\n]*|\d+ % of the [^\n]*)/) ?? ['not shown'])[0]);
    if (info.hasLocal && info.top) {
      await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('vehicle'));
      await page.evaluate(async (v) => (await globalThis.__3dheat.modules['state/vehicleStore']()).useVehicleStore.getState().patch({ vehicle: v, turntable: false }), info.top[0]);
      await nmSet({ unitShow: 'both' });
      await settle(5000);
      await shot(`real-${i + 1}-unit`);
      const legend = await page.evaluate(() => [...document.querySelectorAll('[data-nearmiss="unit-legend"] > div')].map((d) => d.textContent?.trim() ?? ''));
      report(`real ${i + 1} unit legend`, legend.length > 1, legend.join(' | ') || 'none');
      await page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('heat'));
    }
  }
} catch (e) {
  report('run', false, String(e?.stack ?? e));
} finally {
  await browser.close().catch(() => {});
  stopAll();
}
const failed = results.filter((r) => r === false).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed && STRICT ? 1 : 0);
