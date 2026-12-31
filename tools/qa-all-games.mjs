/**
 * The whole-product sweep a first-time user makes, game by game, without Claude (user 2026-12-21: "self check that
 * things are usable and look good in all games"). For each game: load the data (and its level), fly the camera, play,
 * play backwards and scrub, click a unit (its card and damage window), draw a mark, switch the heat outputs (spots,
 * surface, cloud, bars), look at the Vehicles and Race tabs. Each step is judged by numbers, never by eye:
 *
 *   first      the time bar's controls are not covered on the first screen
 *   drawn      units and heat are really in the picture before it is judged (an empty view never flickers)
 *   errors     no page error and no console error while the game is on screen
 *   assets     every unit has a figure (FigureReplay.kindOf) - a unit without one is drawn as nothing or a box
 *   level      (real data) the data's level came by itself and is drawn
 *   flicker    a still camera on a paused match draws the same picture frame after frame: pixels that change and
 *              change back (A, B, A) are flicker (z-fighting floors, heat that re-bins, figures that drop out)
 *   jitter     a playing unit's screen position and heading stay on the smooth path between its neighbours
 *              (the frame before and after, by the playhead): deviation p99 in pixels and degrees
 *   frames     frame times (wall p50/p99/max between frames, the engine's smoothed work) while flying, playing,
 *              scrubbing and in every heat output; judged on a real GPU only (software runs report them)
 *   reverse    backwards playback moves the playhead backwards; scrubbing lands where asked
 *   click      a click on a unit's figure opens its card, the card's Damage button its damage window
 *   mark       B and a drag draws one stroke
 *
 * Synthetic data by default (CI: native.yml, software WebGL2): four made-up matches shaped as the converters write
 * them (people on foot, ships with a torpedo and a squadron, tanks and aircraft with hits, race cars). With
 * `--manifest FILE` (a local JSON list, never in the repository) the real converted matches of each game too:
 *
 *   [{ "game": "warthunder", "file": "Z:/.../x.3dheat", "level": true, "tabs": ["vehicle"] }, ...]
 *
 * The dev server is started on port 5299 with `HEAT3D_LEVELS` from `--levels` (the levels folder with the model
 * packs). Results: `<out>/qa-report.json` and `qa-report.md` (game x check), pictures with `--shots`.
 *
 *   node tools/qa-all-games.mjs --software                               synthetic, SwiftShader (CI)
 *   node tools/qa-all-games.mjs --manifest games.json --levels <dir> --out <dir> --shots    real data, the GPU
 *   --only=<game,...>   only these games; --no-synthetic   only the manifest's; --url=<dev server>   one running
 *   --backend=webgl2|webgpu
 *   --profile           what the worst frame of each motion step spent its time on (the CPU profile's top functions)
 *
 * Exit 0: every check passed; 1: a check failed (listed); 2: the run could not judge (no server, no page).
 * Hold the GPU lock (agent rules) for a run on the GPU.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { pageSource } from './qa-metrics.mjs';

const argv = process.argv.slice(2);
const opt = (name, def = null) => {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes(`--${name}`);
const SOFTWARE = has('software');
const OUT = resolve(opt('out', join(process.env.TEMP ?? '.', 'heat3d-qa-all-games')));
const SHOTS = has('shots');
const PROFILE = has('profile');
const ONLY = opt('only')?.split(',') ?? null;
const PORT = Number(opt('port', 5299));
const BACKEND = opt('backend', SOFTWARE ? 'webgl2' : null);
const W = 1280;
const H = 720;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Software rendering takes a large part of a second a frame: fewer frames a step there (CI).
const NF = (n) => (SOFTWARE ? Math.max(12, Math.round(n / 4)) : n);

// Thresholds. Frame times only on a real GPU: software rendering takes whole seconds a frame.
const LIMIT = {
  flickerFrac: 0.002, // of the picture's pixels flipping and back on a still, paused view
  flickerMatch: 0.005, // the same with figures in it: rotors turn and people breathe by the clock, paused too
  jitterPx: 2.5, // p99 off the smooth path, pixels
  jitterDeg: 4, // p99 heading off the smooth path, degrees
  missingFrac: 0.2, // units without a figure
  heatFrac: 0.0005, // of the picture that the heat must colour, or nothing was judged
  // ms between frames, p99 under motion (GPU). At 60 Hz one missed refresh is 33 to 36 ms by the page's clock, two are 50.
  wallP99: Number(opt('p99', 40)),
  wallMax: Number(opt('max', 100)), // ms, the worst frame under motion (GPU)
};

// ------------------------------------------------------------------ server

let server = null;
let base = opt('url');
if (!base) {
  base = `http://127.0.0.1:${PORT}/`;
  const env = { ...process.env };
  if (opt('levels')) env.HEAT3D_LEVELS = resolve(opt('levels'));
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'], env });
  let log = '';
  server.stdout.on('data', (b) => (log += b));
  server.stderr.on('data', (b) => (log += b));
  for (const until = Date.now() + 90_000; ; ) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > until || server.exitCode !== null) {
      console.log(`dev server on ${PORT} did not start:\n${log}`);
      process.exit(2);
    }
    await sleep(300);
  }
}
process.on('exit', () => {
  if (server && server.exitCode === null) server.kill();
});

// ------------------------------------------------------------------ results

const rows = []; // { game, check, state: 'ok' | 'issue' | 'info' | 'n/a', detail, shot }
function note(game, check, state, detail, shot = '') {
  rows.push({ game, check, state, detail, shot });
  console.log(`  ${state === 'issue' ? 'FAIL' : state.padEnd(4)} ${game} / ${check}: ${detail}${shot ? ` (${shot})` : ''}`);
}
const judge = (game, check, ok, detail, shot) => note(game, check, ok ? 'ok' : 'issue', detail, shot);

// ------------------------------------------------------------------ browser

async function open() {
  // At the display's rate, as a user has it: without a frame limit the queue to the card fills and stalls on its own.
  const args = SOFTWARE
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-webgpu', '--use-angle=d3d11'];
  const browser = await chromium.launch({ channel: 'chromium', args: ['--renderer-process-limit=2', '--num-raster-threads=2', ...args] });
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => {
    // Missing optional routes (a pack, a level the folder lacks) answer 404 in the console; those are judged by
    // the assets and level checks, not as errors.
    if (m.type() === 'error' && !/Failed to load resource|404|net::ERR_/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`);
  });
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => {
    try {
      localStorage.clear();
      // The first-start tour and welcome cards would sit over the view.
      localStorage.setItem('heat3d.tour.done', '1');
    } catch {
      // A private context: the defaults anyway.
    }
  });
  await page.goto(`${base}${BACKEND ? `?backend=${BACKEND}` : ''}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.evaluate(pageSource);
  await page.evaluate(() => {
    // Where the rows are: their median and the 10-90 % spread (a map's bounds hold one aircraft far off too).
    let kept = null;
    globalThis.__qaFocus = () => {
      const d = globalThis.__3dheat.useStore.getState().dataset;
      if (kept?.d === d) return kept;
      const step = Math.max(1, Math.floor(d.count / 20_000));
      const axis = (a) => {
        const v = [];
        for (let i = 0; i < d.count; i += step) if (Number.isFinite(a[i])) v.push(a[i]);
        v.sort((x, y) => x - y);
        return [v[Math.floor(v.length * 0.1)] ?? 0, v[v.length >> 1] ?? 0, v[Math.floor(v.length * 0.9)] ?? 0];
      };
      const [x, y, z] = [axis(d.px), axis(d.py), axis(d.pz)];
      kept = { d, c: [x[1], y[1], z[1]], radius: Math.max(5 / (d.metresPerUnit ?? 1), Math.hypot(x[2] - x[0], z[2] - z[0]) / 2) };
      return kept;
    };
    globalThis.__qaAim = (yaw, pitch, k) => {
      const { c, radius } = globalThis.__qaFocus();
      const cam = globalThis.__3dheat_engine.camera;
      cam.setOrientationDegrees(yaw, pitch);
      const f = cam.forward(cam.position.clone());
      cam.position.set(c[0] - f.x * radius * k, c[1] - f.y * radius * k, c[2] - f.z * radius * k);
      cam.moved = true;
    };
  });
  await sleep(1500);
  return { browser, page, errors };
}

// ------------------------------------------------------------------ synthetic matches

/**
 * In the page: a made-up match of `shape` handed to the store as a loaded dataset. Units move on smooth curves
 * (any jitter is the viewer's), the way the converters write them: positions, a few events.
 */
function synthetic(shape) {
  const rows = [];
  const units = [];
  const unit = (label, team, type, vehicle, path, dt = 0.25, t0 = 0, t1 = 60) => {
    const p = units.push({ label, team }) - 1;
    for (let t = t0; t <= t1 + 1e-6; t += dt) {
      const [x, y, z, yaw] = path(t);
      rows.push({ p, t, ev: 'position', x, y, z, yaw, type, vehicle, other: '', hitOutcome: '', unit: '', unitKind: '' });
    }
    return p;
  };
  const ev = (p, t, ev, at, extra = {}) => rows.push({ p, t, ev, x: at[0], y: at[1], z: at[2], yaw: 0, type: '', vehicle: '', other: '', hitOutcome: '', unit: '', unitKind: '', ...extra });
  const circle = (cx, cz, r, w, ph = 0, y = 0) => (t) => [cx + r * Math.cos(w * t + ph), y, cz + r * Math.sin(w * t + ph), -(w * t + ph)];
  let mpu = 1;
  let bounds;
  if (shape === 'shooter') {
    for (let i = 0; i < 10; i++) unit(`player ${i + 1}`, i < 5 ? 0 : 1, 'soldier', i < 5 ? 'ak47' : 'm4a1', circle(i < 5 ? -15 : 15, (i % 5) * 6 - 12, 6, 0.25 + 0.03 * i, i), 1 / 16);
    ev(0, 20, 'hit', [15, 1.6, -12], { other: 'player 6', hitOutcome: 'chest' });
    ev(5, 20.1, 'hurt', [15, 1.6, -12], { other: 'player 1' });
    bounds = { minX: -30, minY: 0, minZ: -25, maxX: 30, maxY: 3, maxZ: 25 };
  } else if (shape === 'ships') {
    mpu = 15;
    unit('Carrier', 0, 'aircraft carrier', 'PASA104-Langley', (t) => [0.5 * t, 0, 0, Math.PI / 2], 0.2);
    unit('Destroyer', 1, 'destroyer', 'PASD005-Farragut', circle(120, 80, 30, 0.02), 0.27);
    unit('Cruiser', 1, 'cruiser', 'PASC006-Cleveland', (t) => [200 - 0.6 * t, 0, 40, -Math.PI / 2], 0.31);
    const tp = units.push({ label: 'Destroyer · torpedo 1', team: 1 }) - 1;
    for (let t = 12; t <= 22; t += 0.5) rows.push({ p: tp, t, ev: t === 12 ? 'unit_start' : t >= 22 ? 'unit_end' : 'unit', x: 120, y: -0.1, z: 75 - 2 * (t - 12), yaw: Math.PI, type: 'destroyer', vehicle: 'PASD005-Farragut', other: '', hitOutcome: '', unit: 'torpedo:1:1', unitKind: 'torpedo' });
    ev(1, 30, 'impact', [10, 0, 0], { other: 'Carrier', hitOutcome: 'penetration' });
    bounds = { minX: -5, minY: -1, minZ: -5, maxX: 260, maxY: 30, maxZ: 120 };
  } else if (shape === 'tanks') {
    unit('blue tank', 0, 'medium_tank', 'germ_pzkpfw_VI_ausf_h1_tiger', (t) => [-60 + 0.8 * t, 0, 10 * Math.sin(t / 15), Math.PI / 2], 0.1);
    unit('red tank', 1, 'medium_tank', 'ussr_t_34_1941', (t) => [60 - 0.7 * t, 0, -15, -Math.PI / 2], 0.1);
    unit('blue fighter', 0, 'fighter', 'bf-109f-4', circle(0, 0, 400, 0.05, 0, 300), 0.1);
    ev(0, 25, 'hit', [40, 1, -15], { other: 'red tank', hitOutcome: 'penetration' });
    ev(1, 25.05, 'hurt', [40, 1, -15], { other: 'blue tank' });
    bounds = { minX: -420, minY: 0, minZ: -420, maxX: 420, maxY: 320, maxZ: 420 };
  } else {
    // race: three cars on an oval, 1 km a lap.
    for (let i = 0; i < 3; i++)
      unit(`car ${i + 1}`, i, 'car', 'ks_porsche_911_gt3_r_2016', (t) => {
        const a = (t * (0.38 - 0.02 * i)) % (2 * Math.PI);
        return [250 * Math.cos(a), 0, 120 * Math.sin(a), -a - Math.PI / 2];
      }, 1 / 30);
    bounds = { minX: -260, minY: 0, minZ: -130, maxX: 260, maxY: 3, maxZ: 130 };
  }
  rows.sort((a, b) => a.t - b.t);
  const n = rows.length;
  const cat = (name, key) => {
    const labels = ['', ...new Set(rows.map((r) => r[key]).filter((v) => v !== ''))];
    return { name, kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r[key])), min: 0, max: labels.length - 1, categories: labels };
  };
  const teams = [...new Set(units.map((u) => u.team))];
  const s = globalThis.__3dheat.useStore.getState();
  s.setLevel?.(null);
  s.setDataset({
    id: `qa-${shape}`, name: `qa ${shape}`, count: n,
    px: Float32Array.from(rows, (r) => r.x), py: Float32Array.from(rows, (r) => r.y), pz: Float32Array.from(rows, (r) => r.z),
    time: Float32Array.from(rows, (r) => r.t), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
    yaw: Float32Array.from(rows, (r) => r.yaw), pitch: new Float32Array(n),
    personId: Uint32Array.from(rows, (r) => r.p), teamId: Uint16Array.from(rows, (r) => units[r.p].team),
    personLabels: units.map((u) => u.label), teamLabels: teams.map((t) => `team ${t + 1}`),
    sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
    personTeam: Uint16Array.from(units, (u) => u.team), personSlot: null, teamSizes: Uint32Array.from(teams, (t) => units.filter((u) => u.team === t).length),
    metresPerUnit: mpu,
    attrs: [cat('event', 'ev'), cat('type', 'type'), cat('vehicle', 'vehicle'), cat('other', 'other'), cat('hitOutcome', 'hitOutcome'), cat('unit', 'unit'), cat('unitKind', 'unitKind')],
    warnings: [],
    bounds,
    timeRange: [0, 60], timeSorted: true,
  });
  return n;
}

const SYNTHETIC = [
  { game: 'synthetic-shooter', shape: 'shooter', tabs: ['heat', 'match', 'vehicle'] },
  { game: 'synthetic-ships', shape: 'ships', tabs: ['heat', 'match', 'vehicle'] },
  { game: 'synthetic-tanks', shape: 'tanks', tabs: ['heat', 'match', 'vehicle'] },
  { game: 'synthetic-race', shape: 'race', tabs: ['heat', 'match', 'race'] },
];

// ------------------------------------------------------------------ real matches

async function loadFile(page, file) {
  // By its path through a file input: a body handed over the debugging link ends the browser above about 190 MB.
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.id = '__qa_file';
    i.style.display = 'none';
    document.body.append(i);
  });
  await page.setInputFiles('#__qa_file', file);
  await page.evaluate(() => {
    const i = document.querySelector('#__qa_file');
    const dt = new DataTransfer();
    dt.items.add(i.files[0]);
    i.remove();
    document.querySelector('.stage').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => {
    const b = document.querySelector('[data-testid=load-card-go]');
    return b && !b.disabled;
  }, null, { timeout: 300_000 });
  await page.evaluate(() => document.querySelector('[data-testid=load-card-go]').click());
  await page.waitForFunction(() => !!globalThis.__3dheat.useStore.getState().dataset, null, { timeout: 600_000 });
  // The renderer takes the rows up after the store has them.
  await page.waitForFunction(() => !globalThis.__3dheat_engine.renderer?.dataPending, null, { timeout: 300_000 }).catch(() => {});
  return page.evaluate(() => globalThis.__3dheat.useStore.getState().dataset.count);
}

// ------------------------------------------------------------------ in-page measures

/** In the page: frames for `n` rAFs while `step(i)` moves things; wall deltas and the engine's smoothed work. */
async function frames(page, n, kind, arg = null) {
  const stop = PROFILE && kind !== 'settle' ? await profile(page) : null;
  const f = await framesOf(page, n, kind, arg);
  if (stop) await stop(kind, f);
  return f;
}

/**
 * With `--profile`: the page's CPU profile over one step. The answer ends it and prints what the worst frame did
 * (self time by function; "(idle)" or "(program)": the time went to the graphics card or the browser, not to code).
 */
async function profile(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await cdp.send('Profiler.start');
  const t0 = await page.evaluate(() => performance.now());
  return async (kind, f) => {
    const { profile: p } = await cdp.send('Profiler.stop');
    await cdp.detach();
    const byId = new Map(p.nodes.map((x) => [x.id, x]));
    const self = new Map();
    let t = 0;
    p.samples.forEach((id, k) => {
      t += p.timeDeltas[k] / 1000;
      const at = t0 + t;
      if (at < f.worstAt - f.max || at > f.worstAt) return;
      const c = byId.get(id).callFrame;
      const key = `${c.functionName || '(anonymous)'} ${c.url.split('/').pop().split('?')[0]}:${c.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + p.timeDeltas[k] / 1000);
    });
    const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 8);
    console.log(`       ${kind}: worst frame ${f.max.toFixed(1)} ms = ${top.map(([k, ms]) => `${k} ${ms.toFixed(1)}`).join(' | ') || 'no sample of the page in it'}`);
  };
}

async function framesOf(page, n, kind, arg) {
  return page.evaluate(
    async ([n, kind, arg]) => {
      const eng = globalThis.__3dheat_engine;
      const st = () => globalThis.__3dheat.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const d = st().dataset;
      const wall = [];
      const work = [];
      const seekAt = [];
      let last = performance.now();
      for (let i = 0; i < n; i++) {
        if (kind === 'orbit') globalThis.__qaAim(30 + (i * 240) / n, -35 + 10 * Math.sin(i / 20), 2.4 - Math.sin((i * Math.PI) / n));
        if (kind === 'scrub' && i % 15 === 0) {
          const [t0, t1] = d.timeRange;
          st().seek(t0 + (t1 - t0) * ((i * 0.37) % 1));
          seekAt.push(i);
        }
        await raf();
        const now = performance.now();
        wall.push(now - last);
        work.push(eng.live.frameMs);
        last = now;
      }
      const q = (a, p) => {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
      };
      const w = wall.slice(2); // the first frames carry the step's own set-up
      const worst = w.indexOf(Math.max(...w));
      const worstAt = last - w.slice(worst + 1).reduce((a, b) => a + b, 0);
      return { worstAt, p50: q(w, 0.5), p99: q(w, 0.99), max: Math.max(...w), work99: q(work.slice(2), 0.99), n: w.length, arg };
    },
    [n, kind, arg],
  );
}

/** In the page: `k` frames read back under a still camera; pixels that flip and flip back (A, B, A), of the picture. */
async function stillFlicker(page, name, limit = LIMIT.flickerFrac, k = 6) {
  // Heat still being built, or an exposure still gliding to its place, is no flicker: judged once both are at rest
  // (as `check-bars-cloud.mjs` does), or after 30 s as it is.
  await page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    const s = globalThis.__3dheat.useStore.getState();
    s.patchHeat({ followExposure: false });
    const heat = s.mode !== 'team' && s.heat.display !== 'sprites';
    let calm = 0;
    for (const until = performance.now() + 30_000; calm < 20 && performance.now() < until; ) {
      eng.camera.moved = true;
      await new Promise((r) => requestAnimationFrame(r));
      const w = eng.live.worldHeat;
      const busy = eng.renderer?.dataPending || eng.autoExposePending > 0 || eng.followMetering || (heat && !(w && w.ready && w.rows === 0));
      calm = busy ? 0 : calm + 1;
    }
  });
  const st = await page.evaluate(async ([k, limit]) => {
    const eng = globalThis.__3dheat_engine;
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    const shots = [];
    for (let i = 0; i < k; i++) {
      // The engine draws on demand: without this the same picture would be read back again and nothing could flicker.
      eng.camera.moved = true;
      await raf();
      eng.camera.moved = true;
      await raf();
      const f = await eng.captureFrame();
      if (!f) return null;
      shots.push(f);
    }
    const st = globalThis.__qa.flipStats(shots.map((f) => f.rgba));
    if (st.flipFrac <= limit) return st;
    // What flickers: two frames after another and the pixels that differ between them, one above the other.
    const { width: w, height: h } = shots[0];
    let [best, most] = [1, -1];
    const differ = (i, p) => Math.max(...[0, 1, 2].map((c) => Math.abs(shots[i].rgba[p + c] - shots[i - 1].rgba[p + c]))) > 24;
    for (let i = 1; i < shots.length; i++) {
      let n = 0;
      for (let p = 0; p < shots[i].rgba.length; p += 16) if (differ(i, p)) n++;
      if (n > most) [best, most] = [i, n];
    }
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h * 3;
    const g = cv.getContext('2d');
    const mask = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < mask.length; p += 4) mask.set(differ(best, p) ? [255, 60, 60, 255] : [20, 20, 20, 255], p);
    [shots[best - 1].rgba, shots[best].rgba, mask].forEach((px, row) => g.putImageData(new ImageData(new Uint8ClampedArray(px), w, h), 0, h * row));
    return { ...st, png: cv.toDataURL('image/png').split(',')[1] };
  }, [k, limit]);
  if (st?.png && SHOTS) writeFileSync(join(OUT, `${name}-flicker.png`), Buffer.from(st.png, 'base64'));
  return st;
}

/** In the page: the on-screen units (their figure under their own point), nearest the middle first. */
async function unitsOnScreen(page, max = 6) {
  return page.evaluate(async (max) => {
    const eng = globalThis.__3dheat_engine;
    const [w, h] = eng.viewSize();
    const n = globalThis.__3dheat.useStore.getState().dataset.personLabels.length;
    const out = [];
    // Where the graphics card places the units (3,000 and more), only who asks is told where they are.
    // (A paused replay draws on by itself until each has its place: not helped along here, a fault of that shows.)
    for (let k = 0; k < 12; k++) {
      eng.askAllTracks();
      await new Promise((r) => requestAnimationFrame(r));
    }
    const live = new Set(eng.liveTracks.map((t) => t.person));
    for (let person = 0; person < n; person++) {
      if (!live.has(person)) continue;
      const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
      if (!eng.unitFrame(person, fr)) continue;
      const p = eng.project(fr.x, fr.y, fr.z);
      if (!p || p.x < 60 || p.y < 80 || p.x > w - 60 || p.y > h - 120) continue;
      out.push({ person, x: p.x, y: p.y, hit: eng.figureAt(p.x, p.y) === person, d: Math.hypot(p.x - w / 2, p.y - h / 2) });
    }
    return out.sort((a, b) => Number(b.hit) - Number(a.hit) || a.d - b.d).slice(0, max);
  }, max);
}

/**
 * Frames the camera on a group of units as a user would before watching them: the unit nearest the middle of all
 * placed units, and those within 200 m of it, seen from 35 degrees above at a distance that shows them all.
 * Answers the units on screen afterwards.
 */
async function frameUnits(page) {
  let on = [];
  // The unit in the middle first, then others further out: one that has ended or is hidden shows nothing.
  for (const k of [0, 1, 3, 7, 15, 31, 63]) {
    // From 30 m, then further off: a ship fills the picture from there.
    for (const least of [30, 120, 400]) {
      if (!(await frameUnit(page, k, least))) return on;
      on = await unitsOnScreen(page);
      if (!(await page.evaluate(fillsPicture))) break;
    }
    if (on.some((u) => u.hit)) break;
  }
  return on;
}

/** In the page: whether one unit's figure covers the picture's middle half, corner to corner. */
function fillsPicture() {
  const eng = globalThis.__3dheat_engine;
  const [w, h] = eng.viewSize();
  const at = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75], [0.5, 0.5]].map(([x, y]) => eng.figureAt(x * w, y * h));
  return at.filter((p) => p !== null && p >= 0 && p === at[4]).length >= 3;
}

/** Frames the `k`-th placed unit from the middle with those round it; false when there are not so many. */
async function frameUnit(page, k, least) {
  const framed = await page.evaluate(async ([k, least]) => {
    const eng = globalThis.__3dheat_engine;
    const d = globalThis.__3dheat.useStore.getState().dataset;
    // A Source engine's unit is an inch, an Unreal one a centimetre: as the figures are scaled, never as metres.
    const { unitsPerMetreOf } = await import('/src/data/worldUnits.ts');
    const mpu = 1 / unitsPerMetreOf(d);
    // Only what is on the field now: a unit that has ended is held at its last place, with nothing drawn there.
    // Where the graphics card places the units (3,000 and more), only who asks is told where they are.
    // (A paused replay draws on by itself until each has its place: not helped along here, a fault of that shows.)
    for (let k = 0; k < 12; k++) {
      eng.askAllTracks();
      await new Promise((r) => requestAnimationFrame(r));
    }
    const live = new Set(eng.liveTracks.map((t) => t.person));
    const at = [];
    for (let p = 0; p < d.personLabels.length; p++) {
      const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
      if (!live.has(p)) continue;
      if (eng.unitFrame(p, fr)) at.push([fr.x, fr.y, fr.z]);
    }
    if (k >= at.length) return false;
    const med = (k) => [...at].sort((a, b) => a[k] - b[k])[at.length >> 1][k];
    const m = [med(0), med(1), med(2)];
    const anchor = [...at].sort((a, b) => Math.hypot(a[0] - m[0], a[2] - m[2]) - Math.hypot(b[0] - m[0], b[2] - m[2]))[k];
    const near = at.filter((a) => Math.hypot(a[0] - anchor[0], a[1] - anchor[1], a[2] - anchor[2]) * mpu < 200);
    const c = [0, 1, 2].map((k) => near.reduce((s, a) => s + a[k], 0) / near.length);
    const spread = Math.max(...near.map((a) => Math.hypot(a[0] - c[0], a[2] - c[2])));
    const dist = Math.max(spread * 2.2, least / mpu);
    eng.camera.setOrientationDegrees(40, -35);
    const f = eng.camera.forward(eng.camera.position.clone());
    eng.camera.position.set(c[0] - f.x * dist, c[1] - f.y * dist, c[2] - f.z * dist);
    eng.camera.moved = true;
    return true;
  }, [k, least]);
  if (!framed) return framed;
  await frames(page, NF(12), 'settle');
  // A real place's ground comes from the net a tile at a time: judged once it is there (10 s at most).
  await page.evaluate(async () => {
    const { worldStreamer } = await import('/src/world/stream.ts');
    const t0 = performance.now();
    for (let quiet = 0; quiet < 20 && performance.now() - t0 < 10_000; ) {
      await new Promise((r) => requestAnimationFrame(r));
      quiet = worldStreamer.stats.loading ? 0 : quiet + 1;
    }
  });
  return framed;
}

/** In the page: plays `n` frames under a still camera; per unit the screen point and heading off the smooth path. */
async function playJitter(page, persons, n = 150, seconds = 3) {
  const stop = PROFILE ? await profile(page) : null;
  const f = await page.evaluate(
    async ([persons, n, seconds]) => {
      const eng = globalThis.__3dheat_engine;
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const tracks = persons.map(() => []);
      const [vw, vh] = eng.viewSize();
      const wall = [];
      let last = performance.now();
      // At least `n` frames and `seconds` of play: without a frame limit 150 frames pass in a fifth of a second.
      const until = last + seconds * 1000;
      for (let i = 0; i < n || (performance.now() < until && i < 20_000); i++) {
        await raf();
        const now = performance.now();
        wall.push(now - last);
        last = now;
        const t = eng.live.playhead;
        persons.forEach((person, k) => {
          const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
          if (!eng.unitFrame(person, fr)) return;
          const p = eng.project(fr.x, fr.y, fr.z);
          // Judged where it is seen: one passing the camera close by is anywhere off the picture.
          if (!p || p.x < 0 || p.y < 0 || p.x > vw || p.y > vh) return;
          const q = eng.project(fr.x + fr.f[0], fr.y + fr.f[1], fr.z + fr.f[2]);
          tracks[k].push({ t, x: p.x, y: p.y, hd: q ? Math.atan2(q.y - p.y, q.x - p.x) : NaN, yaw: Math.atan2(fr.f[2], fr.f[0]) });
        });
      }
      const dev = globalThis.__qa.smoothDeviation(tracks);
      const w = wall.slice(2);
      const q = globalThis.__qa.quantile;
      const travel = Math.max(0, ...tracks.map((tr) => (tr.length ? Math.hypot(tr.at(-1).x - tr[0].x, tr.at(-1).y - tr[0].y) : 0)));
      const worst = w.indexOf(Math.max(...w));
      return { ...dev, travel, p50: q(w, 0.5), p99: q(w, 0.99), max: Math.max(...w), worstAt: last - w.slice(worst + 1).reduce((a, b) => a + b, 0) };
    },
    [persons, n, seconds],
  );
  if (stop) await stop('play', f);
  return f;
}

/** The share of the picture the heat colours: the view with every row, against the same view at the first moment. */
async function heatPixels(page) {
  return page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    const st = () => globalThis.__3dheat.useStore.getState();
    const look = async () => {
      for (let i = 0; i < 20; i++) {
        eng.camera.moved = true;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return eng.captureFrame();
    };
    const all = await look();
    st().patchTimeline({ mode: 'play', window: 'cumulative', playing: false });
    st().seek(st().dataset.timeRange[0]);
    const none = await look();
    st().patchTimeline({ mode: 'all' });
    if (!all || !none) return 0;
    let n = 0;
    for (let p = 0; p < all.rgba.length; p += 4)
      if (Math.max(Math.abs(all.rgba[p] - none.rgba[p]), Math.abs(all.rgba[p + 1] - none.rgba[p + 1]), Math.abs(all.rgba[p + 2] - none.rgba[p + 2])) > 24) n++;
    return n / (all.rgba.length / 4);
  });
}

/** Frame times while the view is dragged round with the mouse, as on the tabs with a view of their own. */
async function dragged(page, n) {
  const box = await page.locator('.stage').boundingBox();
  const x = box.x + box.width * 0.5;
  const y = box.y + box.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  let done = false;
  const measured = frames(page, n, 'drag').finally(() => (done = true));
  for (let i = 0; !done && i < 4000; i++) await page.mouse.move(x + 160 * Math.sin(i / 25), y + 50 * Math.sin(i / 40));
  await page.mouse.up();
  return measured;
}

const fmtF = (f) => `wall p50 ${f.p50.toFixed(1)} / p99 ${f.p99.toFixed(1)} / max ${f.max.toFixed(1)} ms${f.work99 !== undefined ? `, work p99 ${Number(f.work99).toFixed(1)} ms` : ''}`;
function judgeFrames(game, check, f) {
  if (SOFTWARE) return note(game, check, 'info', `${fmtF(f)} (software: reported only)`);
  judge(game, check, f.p99 <= LIMIT.wallP99 && f.max <= LIMIT.wallMax, fmtF(f));
}

// ------------------------------------------------------------------ one game

async function sweep(g) {
  const { game } = g;
  console.log(`\n== ${game}`);
  const shot = async (page, what) => {
    if (!SHOTS) return '';
    const p = join(OUT, `${game}-${what}.png`);
    await page.screenshot({ path: p }).catch(() => {});
    return p;
  };
  let ctx;
  try {
    ctx = await open();
  } catch (e) {
    note(game, 'open', 'issue', `the page did not open: ${String(e).slice(0, 200)}`);
    return;
  }
  const { browser, page, errors } = ctx;
  try {
    // 1. Load.
    const t0 = Date.now();
    const count = g.file ? await loadFile(page, g.file) : await page.evaluate(synthetic, g.shape);
    judge(game, 'load', count > 0, `${count} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    const missing = await page.evaluate(() => (globalThis.__3dheat.useStore.getState().dataset.said?.warnings ?? []).map((w) => w.key).filter((k) => /ingestFiles\.short/.test(k)));
    judge(game, 'rows', !missing.length, missing.length ? 'the panel warns that rows are missing' : 'no warning of missing rows');
    await page.evaluate(() => {
      const s = globalThis.__3dheat.useStore.getState();
      globalThis.__3dheat.modules?.['state/raceStore']?.().then((m) => m.useRaceStore.getState().setTab('match'));
      s.setMode('team');
      s.patchTeam?.({ figures: true });
      const d = s.dataset;
      s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1, reverse: false });
      s.seek(d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * 0.4);
    });
    // The level: the data's own, by itself (real data only).
    if (g.file && g.level !== false) {
      const lv = await page
        .waitForFunction(() => globalThis.__3dheat_engine.live.levelBytes > 0, null, { timeout: 120_000 })
        .then(() => page.evaluate(() => globalThis.__3dheat_engine.live.levelBytes))
        .catch(() => 0);
      judge(game, 'level', lv > 0, lv > 0 ? `${(lv / 2 ** 20).toFixed(1)} MiB drawn` : 'no level came with the data');
    }
    await sleep(2500);

    const placed = Date.now();
    const units = await page
      .waitForFunction(() => {
        const fr = { x: 0, y: 0, z: 0, f: [1, 0, 0], u: [0, 1, 0], scale: 1 };
        const n = globalThis.__3dheat.useStore.getState().dataset.personLabels.length;
        for (let p = 0; p < n; p++) if (globalThis.__3dheat_engine.unitFrame(p, fr)) return true;
        return false;
      }, null, { timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    judge(game, 'units placed', units, units ? `after ${((Date.now() - placed) / 1000).toFixed(1)} s` : 'no unit is placed 30 s after the load');
    // The first screen: nothing lies over the time bar's controls (the first-start notice did, 2026-12-21).
    const covered = await page.evaluate(() =>
      [...document.querySelectorAll('.timeline-bar button, .timeline-bar input, .timeline-bar select')]
        .map((b) => ({ b, r: b.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0)
        .filter(({ b, r }) => {
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !top || !(b === top || b.contains(top) || top.contains(b));
        })
        .map(({ b }) => (b.getAttribute('aria-label') || b.title || b.textContent || b.tagName).trim().slice(0, 30)),
    );
    judge(game, 'first screen', covered.length === 0, covered.length ? `controls of the time bar covered: ${covered.join(', ')}` : 'the time bar is free', await shot(page, 'first'));
    await page.locator('.crash-first button').first().click({ timeout: 1000 }).catch(() => {});

    // 2. Assets: every unit has a figure.
    const assets = await page.evaluate(async () => {
      const { FigureReplay } = await import('/src/figures/replay.ts');
      const { personRows } = await import('/src/data/flight.ts');
      const d = globalThis.__3dheat.useStore.getState().dataset;
      const fr = new FigureReplay();
      const pr = d.personId && fr.namesUnits(d) ? personRows(d) : null;
      if (!pr) return null;
      let units = 0;
      const kinds = {};
      const missing = {};
      const evCol = d.attrs.find((a) => /^event$/i.test(a.name) && a.kind === 'category');
      const pawnCol = d.attrs.find((a) => /^pawn$/i.test(a.name) && a.kind === 'category');
      const typeCol = d.attrs.find((a) => /^(type|vehicle|unitType|class)$/i.test(a.name) && a.kind === 'category');
      for (let p = 0; p + 1 < pr.start.length; p++) {
        if (pr.start[p + 1] <= pr.start[p]) continue;
        const row = pr.rows[pr.start[p]];
        // A placed gadget is drawn by its own layer (gadgetLayer.ts), not as a unit's figure.
        if (evCol && /^gadget/i.test(evCol.categories[evCol.data[row]] ?? '')) continue;
        if (pawnCol && /^(gadget|mark)/i.test(pawnCol.categories[pawnCol.data[row]] ?? '')) continue;
        const kind = fr.kindOf(d, row);
        units++;
        if (kind) kinds[kind] = (kinds[kind] ?? 0) + 1;
        else {
          const t = typeCol ? typeCol.categories[typeCol.data[row]] || '(no type)' : '(no type)';
          missing[t] = (missing[t] ?? 0) + 1;
        }
      }
      return { units, kinds, missing };
    });
    if (!assets) note(game, 'assets', 'n/a', 'the data names no units');
    else {
      const miss = Object.values(assets.missing).reduce((a, b) => a + b, 0);
      const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ');
      const detail = `${assets.units - miss}/${assets.units} units with a figure (${top(assets.kinds)})${miss ? `; none: ${top(assets.missing)}` : ''}`;
      if (!miss) note(game, 'assets', 'ok', detail);
      else judge(game, 'assets', miss / Math.max(1, assets.units) <= LIMIT.missingFrac, detail);
    }

    // 3. Fly the camera (paused).
    judgeFrames(game, 'fly', await frames(page, NF(240), 'orbit'));
    const sFly = await shot(page, 'match-fly');

    // 4. A still camera on a paused match: nothing flickers.
    let on = await frameUnits(page);
    judge(game, 'units on screen', on.some((u) => u.hit), `${on.length} units in view, ${on.filter((u) => u.hit).length} drawn under their own point`, await shot(page, 'match-units'));
    await frames(page, NF(30), 'settle');
    const fl = await stillFlicker(page, `${game}-match`, LIMIT.flickerMatch);
    if (!fl) note(game, 'flicker', 'n/a', 'no picture read back');
    else judge(game, 'flicker (still, paused)', fl.flipFrac <= LIMIT.flickerMatch, `${(fl.flipFrac * 100).toFixed(3)} % pixels flip and back, ${(fl.changedFrac * 100).toFixed(3)} % change`, sFly);

    // 5. Play: jitter and frame times; the camera framed on the units.
    await page.evaluate(() => globalThis.__3dheat.useStore.getState().patchTimeline({ playing: true, speed: 1, reverse: false }));
    const jit = on.length ? await playJitter(page, on.map((u) => u.person), NF(150)) : null;
    if (!jit || !jit.samples) note(game, 'jitter (playing)', 'issue', 'no unit on screen while playing: nothing judged');
    else if (jit.travel < 1) note(game, 'jitter (playing)', 'n/a', 'the units in view stood still');
    else
      judge(
        game,
        'jitter (playing)',
        jit.px99 <= LIMIT.jitterPx && jit.deg99 <= LIMIT.jitterDeg,
        `p99 ${jit.px99.toFixed(2)} px, heading p99 ${jit.deg99.toFixed(2)} deg over ${jit.samples} samples of ${on.length} units, moved up to ${jit.travel.toFixed(0)} px`,
      );
    if (jit) judgeFrames(game, 'play', jit);
    const sPlay = await shot(page, 'match-play');

    // 6. Backwards, then scrub.
    const back = await page.evaluate(async () => {
      const s = globalThis.__3dheat.useStore.getState();
      const eng = globalThis.__3dheat_engine;
      s.patchTimeline({ playing: true, reverse: true, speed: 1 });
      await new Promise((r) => requestAnimationFrame(r));
      const a = eng.live.playhead;
      await new Promise((r) => setTimeout(r, 1500));
      const b = eng.live.playhead;
      s.patchTimeline({ playing: false, reverse: false });
      return { a, b };
    });
    judge(game, 'play backwards', back.b < back.a - 0.3, `playhead ${back.a.toFixed(2)} -> ${back.b.toFixed(2)} s in 1.5 s`);
    judgeFrames(game, 'scrub', await frames(page, NF(120), 'scrub'));
    const land = await page.evaluate(async () => {
      const s = globalThis.__3dheat.useStore.getState();
      const d = s.dataset;
      // Inside the time bar's own ends: a load of several rounds plays one round at a time.
      const bar = document.querySelector('.timeline-bar input[type=range]');
      const [t0, t1] = bar && Number(bar.max) > Number(bar.min) ? [Number(bar.min), Number(bar.max)] : d.timeRange;
      const want = t0 + (t1 - t0) * 0.5;
      s.seek(want);
      for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
      return { want, got: globalThis.__3dheat_engine.live.playhead };
    });
    judge(game, 'scrub lands', Math.abs(land.got - land.want) < 0.5, `asked ${land.want.toFixed(2)}, playhead ${land.got.toFixed(2)} s`);

    // 7. Click a unit: its card, then the damage window.
    on = await frameUnits(page);
    const target = on.find((u) => u.hit);
    if (!target) note(game, 'click unit', 'issue', `no unit under its own figure on screen (${on.length} unit points on screen)`);
    else {
      const box = await page.locator('canvas').first().boundingBox();
      await page.mouse.click(box.x + target.x, box.y + target.y);
      const card = await page.locator('.unit-card').first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
      let dmg = 'no Damage button';
      if (card && (await page.locator('.unit-card .uc-dmg').count())) {
        await page.locator('.unit-card .uc-dmg').first().click();
        dmg = (await page.locator('.dmg-window').first().waitFor({ timeout: 5000 }).then(() => true).catch(() => false)) ? 'damage window opens' : 'damage window did not open';
      }
      if (dmg === 'damage window opens') {
        // Read in slices while the window is open: what it says once it is done.
        const said = async () => (await page.locator('.dmg-window').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
        const t1 = Date.now();
        let text = await said();
        while (/Reading the damage/.test(text) && Date.now() - t1 < 15_000) {
          await page.waitForTimeout(250);
          text = await said();
        }
        const enemies = /By enemy (.*?)(Timeline|Every event|$)/i.exec(text)?.[1] ?? '';
        judge(game, 'damage', !/Reading the damage/.test(text) && !/^0 /.test(enemies), `read after ${((Date.now() - t1) / 1000).toFixed(1)} s; by enemy: ${enemies.slice(0, 160) || 'none'}`);
      }
      const sCard = await shot(page, 'unit-card');
      judge(game, 'click unit', card && dmg !== 'damage window did not open', card ? `card shown; ${dmg}` : 'no card after the click', sCard);
      await page.keyboard.press('Escape');
      await page.locator('.dmg-window .dmg-close, .dmg-window button[aria-label=Close]').first().click({ timeout: 1000 }).catch(() => {});
    }

    // 8. Draw a mark.
    const mark = await (async () => {
      const box = await page.locator('canvas').first().boundingBox();
      await page.evaluate(() => globalThis.__3dheat_engine.canvas.focus());
      const before = await page.evaluate(async () => (await globalThis.__3dheat.modules['session/marks']()).useMarks.getState().doc.strokes.length);
      await page.keyboard.press('KeyB');
      const x = box.x + box.width * 0.4;
      const y = box.y + box.height * 0.45;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * 8, y + i * 4);
      await page.mouse.up();
      const after = await page.evaluate(async () => (await globalThis.__3dheat.modules['session/marks']()).useMarks.getState().doc.strokes.length);
      return { before, after };
    })().catch((e) => ({ error: String(e).slice(0, 160) }));
    if (mark.error) note(game, 'draw mark', 'issue', mark.error);
    else judge(game, 'draw mark', mark.after === mark.before + 1, `${mark.after - mark.before} stroke(s) drawn`, await shot(page, 'mark'));
    await page.evaluate(async () => (await globalThis.__3dheat.modules['session/marks']()).useMarks.getState().setBar(false));

    // 9. Heat outputs on the Heatmap tab.
    await page.evaluate(async () => {
      const s = globalThis.__3dheat.useStore.getState();
      (await globalThis.__3dheat.modules['state/raceStore']?.())?.useRaceStore.getState().setTab('heat');
      s.setMode('heat-simple');
      s.patchTimeline({ mode: 'all', playing: false });
    });
    // In software every kind of heat once, on the first match: a cloud frame takes a second there.
    for (const display of SOFTWARE && g !== games[0] ? ['sprites'] : ['sprites', 'surface', 'volume', 'bars']) {
      await page.evaluate((display) => globalThis.__3dheat.useStore.getState().patchHeat({ display }), display);
      const f = await frames(page, NF(120), 'orbit');
      await page.evaluate(() => globalThis.__qaAim(30, -45, 1.8));
      await frames(page, NF(40), 'settle');
      const fh = await stillFlicker(page, `${game}-heat-${display}`);
      const sh = await shot(page, `heat-${display}`);
      const lit = await heatPixels(page);
      judge(game, `heat ${display} drawn`, lit > LIMIT.heatFrac, `${(lit * 100).toFixed(2)} % of the picture is heat`, sh);
      judgeFrames(game, `heat ${display} fly`, f);
      if (fh) judge(game, `heat ${display} flicker`, fh.flipFrac <= LIMIT.flickerFrac, `${(fh.flipFrac * 100).toFixed(3)} % flip and back`, sh);
    }

    // 10. The other tabs this game has.
    for (const tab of g.tabs ?? []) {
      if (tab === 'heat' || tab === 'match') continue;
      await page.evaluate(async (tab) => (await globalThis.__3dheat.modules['state/raceStore']?.())?.useRaceStore.getState().setTab(tab), tab);
      if (tab === 'race') {
        // A match is no lap: the tab's own demo laps.
        await page.getByText('Demo laps', { exact: true }).first().click({ timeout: 10_000 });
        const laps = await page
          .waitForFunction(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().laps.length, null, { timeout: 60_000 })
          .then(() => page.evaluate(async () => (await globalThis.__3dheat.modules['state/raceStore']()).useRaceStore.getState().laps.length));
        judge(game, 'race laps', laps >= 2, `${laps} demo laps loaded`);
      }
      await sleep(1500);
      const f = await dragged(page, NF(240));
      const sh = await shot(page, `tab-${tab}`);
      judgeFrames(game, `${tab} tab`, f);
      if (sh) note(game, `${tab} tab look`, 'info', 'picture saved', sh);
    }
    void sPlay;
  } catch (e) {
    note(game, 'run', 'issue', `stopped: ${String(e).split('\n')[0].slice(0, 240)}`);
  } finally {
    const errs = [...new Set(errors)];
    judge(game, 'errors', errs.length === 0, errs.length ? `${errs.length}: ${errs.slice(0, 3).join(' | ')}` : 'none');
    await browser.close().catch(() => {});
  }
}

// ------------------------------------------------------------------ run

const games = [];
if (!has('no-synthetic')) games.push(...SYNTHETIC);
const manifest = opt('manifest');
if (manifest) {
  if (!existsSync(manifest)) {
    console.log(`no manifest at ${manifest}`);
    process.exit(2);
  }
  for (const g of JSON.parse(readFileSync(manifest, 'utf8'))) if (existsSync(g.file)) games.push(g);
    else note(g.game, 'load', 'n/a', 'its data file is not on this machine');
}
/** Written after every game: a run cut off still leaves what it found. */
function save() {
  const checks = [...new Set(rows.map((r) => r.check))];
  const names = [...new Set(rows.map((r) => r.game))];
  const cell = (g, c) => {
    const r = rows.find((x) => x.game === g && x.check === c);
    return r ? (r.state === 'issue' ? `**issue**: ${r.detail}` : r.state === 'ok' ? 'ok' : `${r.state}: ${r.detail}`) : '';
  };
  const md = [`# qa-all-games ${new Date().toISOString()} (${SOFTWARE ? 'software' : 'GPU'})`, '', `| check | ${names.join(' | ')} |`, `|---|${names.map(() => '---').join('|')}|`, ...checks.map((c) => `| ${c} | ${names.map((g) => cell(g, c)).join(' | ')} |`)];
  writeFileSync(join(OUT, 'qa-report.md'), md.join('\n') + '\n');
  writeFileSync(join(OUT, 'qa-report.json'), JSON.stringify({ software: SOFTWARE, limits: LIMIT, rows }, null, 1));
}
for (const g of games)
  if (!ONLY || ONLY.some((o) => g.game.includes(o))) {
    await sweep(g);
    save();
  }
save();
const bad = rows.filter((r) => r.state === 'issue');
console.log(`\n${rows.length} checks, ${bad.length} failed; report ${join(OUT, 'qa-report.md')}`);
for (const r of bad) console.log(`  FAIL ${r.game} / ${r.check}: ${r.detail}`);
process.exit(bad.length ? 1 : 0);
