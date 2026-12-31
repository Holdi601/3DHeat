/**
 * Rendered check of units a ship sends out (World of Warships squadrons and
 * torpedoes, and what is dropped): the squadron is drawn where its own track
 * puts it while its carrier stays on its own positions, the torpedo runs,
 * a bomb is drawn falling and nothing is left in the air after its burst,
 * the squadron is drawn as its planes (six, two of them shot down later),
 * a shell flies to its aim point and is gone after, and each kind's switch
 * in the legend (`team.unitsHidden`) hides that kind only. On both track paths (CPU figures, GPU tracks) and, with --webgpu, on
 * both backends.
 *
 * Synthetic data only, shaped as the converter writes it once loaded (each
 * unit a track of its own: `data/unitTracks.ts`): a carrier steaming east,
 * its dive bomber squadron climbing out and dropping a bomb at 20 s, a
 * destroyer's torpedo from 12 s to 22 s. Starts its own dev server on port
 * 5296 and renders in software (SwiftShader).
 *
 *   node tools/check-wows-units.mjs                 WebGL2
 *   node tools/check-wows-units.mjs --webgpu        also WebGPU
 *   --url=http://127.0.0.1:5296/   against a server already running
 *   --port=<n>                     its own server on another port
 *   --shot=<dir>                   save the frames looked at
 *
 * The pure half (the split, figures, ends, switches, drops) is src/data/unitTracks.test.ts.
 */
import { spawn } from 'node:child_process';
import { chromium } from './browser-guard.mjs';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const PORT = Number(opt('port') ?? 5296);
const backends = argv.includes('--webgpu') ? ['webgl2', 'webgpu'] : ['webgl2'];

let server = null;
let base = opt('url');
if (!base) {
  base = `http://127.0.0.1:${PORT}/`;
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (b) => (log += b));
  server.stderr.on('data', (b) => (log += b));
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(base)).ok) {
        await new Promise((r) => setTimeout(r, 1000));
        if (server.exitCode === null) break;
        console.log(`port ${PORT} is taken by another server; pass --port`);
        process.exit(2);
      }
    } catch {
      // Not up yet.
    }
    if (Date.now() > until || server.exitCode !== null) {
      console.log(`dev server on ${PORT} did not start:\n${log}`);
      process.exit(2);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}
process.on('exit', () => {
  if (server && server.exitCode === null) server.kill();
});

const results = [];
function report(setting, pass, detail) {
  results.push(pass);
  console.log(`  ${pass === null ? 'info' : pass ? 'ok  ' : 'FAIL'} units / ${setting}: ${detail}`);
}

async function open(backend, query) {
  const browser = await chromium.launch({
    ...(backend === 'webgpu' ? { channel: 'chromium' } : {}),
    args: [
      '--renderer-process-limit=2',
      '--num-raster-threads=2',
      ...(backend === 'webgpu'
        ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--disable-vulkan-surface', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist']
        : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    ],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('  console:', m.text().slice(0, 200));
  });
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => {
    try {
      localStorage.clear();
    } catch {
      // The defaults are what a private context has anyway.
    }
  });
  await page.goto(`${base}?backend=${backend}${query}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
  await page.waitForTimeout(1500);
  return { browser, page };
}

/** The data: persons 0 carrier, 1 destroyer, 2 the carrier's dive bombers, 3 the destroyer's torpedo. */
async function load(page) {
  return page.evaluate(() => {
    const rows = [];
    const add = (r) => rows.push({ unit: '', unitKind: '', unitType: '', vehicle: '', how: '', value: NaN, calibre: NaN, ammoType: '', reason: '', weapon: '', seconds: NaN, toX: NaN, toY: NaN, toZ: NaN, ...r });
    // At the converter's 15 m a unit: the carrier steams east at 7.5 m/s, the destroyer 2.2 km off.
    for (let t = 0; t <= 60; t += 0.5) {
      add({ p: 0, t, ev: 'position', x: 0.5 * t, y: 0, z: 0, type: 'aircraft carrier', vehicle: 'PASA104-Langley' });
      add({ p: 1, t, ev: 'position', x: 120, y: 0, z: 80, type: 'destroyer', vehicle: 'PASD005-Farragut' });
    }
    // The dive bombers from 10 s: 120 m/s east, climbing to 435 m.
    const sq = { p: 2, unit: 'plane:1', unitKind: 'aircraft', unitType: 'dive_bomber', vehicle: 'PAAD104_Langley_stock', type: 'aircraft carrier' };
    const air = (t) => ({ x: 10 + 8 * (t - 10), y: Math.min(27, 3 * (t - 10)) + 2, z: 0 });
    add({ ...sq, t: 10, ev: 'unit_start', ...air(10), how: 'flight', value: 6 });
    for (let i = 0, t = 10; t <= 30; t += i++ % 2 ? 0.2 : 0.3) add({ ...sq, t, ev: 'unit', ...air(t), how: 'flight' });
    add({ ...sq, t: 24, ev: 'plane_lost', ...air(24), value: 5 });
    add({ ...sq, t: 30, ev: 'unit_end', ...air(30), reason: 'removed' });
    // The destroyer's torpedo: 12 s to 22 s, 30 m/s south.
    const tp = { p: 3, unit: 'torpedo:1:1', unitKind: 'torpedo', calibre: 533, type: 'destroyer', vehicle: 'PASD005-Farragut' };
    add({ ...tp, t: 12, ev: 'unit_start', x: 120, y: -0.1, z: 75, how: 'launch' });
    add({ ...tp, t: 22, ev: 'unit_end', x: 120, y: -0.1, z: 55, reason: 'hit' });
    // A bomb let go at 20 s (the squadron at 90, 29, 0), down 3 s later at (93, 0, 4).
    add({ p: 0, t: 20, ev: 'drop', x: 93, y: 0, z: 4, ammoType: 'bomb', reason: 'bomb', weapon: 'aircraft', seconds: 3, type: 'aircraft carrier' });
    // A main gun's shell from the destroyer at 35 s, 1.5 km west: 1.76 s in the air at 850 m/s.
    add({ p: 1, t: 35, ev: 'shot', x: 120, y: 0.5, z: 80, weapon: 'main_gun', ammoType: 'AP', value: 850, toX: 20, toY: 0, toZ: 80, type: 'destroyer' });
    rows.sort((a, b) => a.t - b.t);
    const n = rows.length;
    const cat = (name, key) => {
      const labels = ['', ...new Set(rows.map((r) => r[key]).filter((v) => v !== ''))];
      return { name, kind: 'category', data: Uint32Array.from(rows, (r) => labels.indexOf(r[key])), min: 0, max: labels.length - 1, categories: labels };
    };
    const num = (name, key) => ({ name, kind: 'number', data: Float32Array.from(rows, (r) => r[key]), min: 0, max: 1 });
    const s = globalThis.__3dheat.useStore.getState();
    s.setLevel?.(null);
    s.setDataset({
      id: 'visual-wows-units', name: 'units check', count: n,
      px: Float32Array.from(rows, (r) => r.x), py: Float32Array.from(rows, (r) => r.y), pz: Float32Array.from(rows, (r) => r.z),
      time: Float32Array.from(rows, (r) => r.t), epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
      yaw: Float32Array.from(rows, () => Math.PI / 2), pitch: new Float32Array(n),
      personId: Uint32Array.from(rows, (r) => r.p), teamId: Uint16Array.from(rows, (r) => (r.p === 1 || r.p === 3 ? 1 : 0)),
      personLabels: ['Carrier', 'Destroyer', 'Carrier · dive bomber 1', 'Destroyer · torpedo 1'], teamLabels: ['ally', 'enemy'],
      sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
      personTeam: Uint16Array.of(0, 1, 0, 1), personSlot: null, teamSizes: Uint32Array.of(2, 2),
      metresPerUnit: 15,
      attrs: [
        cat('event', 'ev'), cat('type', 'type'), cat('vehicle', 'vehicle'), cat('unit', 'unit'), cat('unitKind', 'unitKind'), cat('unitType', 'unitType'),
        cat('how', 'how'), cat('ammoType', 'ammoType'), cat('reason', 'reason'), cat('weapon', 'weapon'),
        num('value', 'value'), num('calibre', 'calibre'), num('seconds', 'seconds'),
        num('toX', 'toX'), num('toY', 'toY'), num('toZ', 'toZ'),
      ],
      warnings: [],
      bounds: { minX: -5, minY: -1, minZ: -5, maxX: 260, maxY: 30, maxZ: 85 },
      timeRange: [0, 60], timeSorted: true,
    });
    s.setMode('team');
    s.patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
    // Every figure in its full build: software rendering is slow enough that the detail would follow the frame time.
    s.patchTeam({ trailSeconds: 0, figureScale: 1, figurePixels: 0, showLookDirection: false, weapons: true, unitsHidden: [], modelDetail: 'high' });
    if (globalThis.__3dheat.useStore.getState().showGrid) s.toggle('showGrid');
    globalThis.__3dheat_replay.getState().setDropLines?.(false);
  });
}

/** The frame at `t` seen from `eye` towards `at`, with the kinds `hidden` switched off: its pixels and points projected. */
async function frame(page, t, eye, at, hidden, points) {
  return page.evaluate(async ({ t, eye, at, hidden, points }) => {
    const eng = globalThis.__3dheat_engine;
    const st = globalThis.__3dheat.useStore;
    st.getState().patchTeam({ unitsHidden: hidden });
    st.getState().seek(t);
    eng.placeCamera({ x: eye[0], y: eye[1], z: eye[2] }, { x: at[0], y: at[1], z: at[2] });
    for (let i = 0; i < 12; i++) {
      eng.invalidate(2);
      await new Promise((r) => requestAnimationFrame(() => r()));
    }
    const f = await eng.captureFrame();
    if (!f) return null;
    const sx = f.width / eng.canvas.clientWidth;
    return { w: f.width, h: f.height, rgba: Array.from(f.rgba), pts: points.map((p) => {
      const q = eng.project(p[0], p[1], p[2]);
      return q ? [q.x * sx, q.y * sx] : null;
    }) };
  }, { t, eye, at, hidden, points });
}

/** Pixels a frame may differ by where nothing changed (software WebGL2 rasterises a few edge pixels differently). */
const NOISE = 8;

/** Pixels that differ between two frames within `r` of each point. */
function diffNear(a, b, r) {
  return a.pts.map((p) => {
    if (!p) return -1;
    let n = 0;
    for (let y = Math.max(0, Math.floor(p[1] - r)); y <= Math.min(a.h - 1, Math.ceil(p[1] + r)); y++) {
      for (let x = Math.max(0, Math.floor(p[0] - r)); x <= Math.min(a.w - 1, Math.ceil(p[0] + r)); x++) {
        const i = (y * a.w + x) * 4;
        if (Math.abs(a.rgba[i] - b.rgba[i]) + Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) + Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) > 40) n++;
      }
    }
    return n;
  });
}

/** The frame once two a second apart are the same: a model still on its way would count as what a switch took away. */
async function settled(page, t, eye, at, points) {
  let last = await frame(page, t, eye, at, [], points);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(1000);
    const now = await frame(page, t, eye, at, [], points);
    if (last && now && diffNear(now, last, 40).every((n) => n <= NOISE)) return now;
    last = now;
  }
  return last;
}

for (const backend of backends) {
  for (const path of ['cpu', 'gpu']) {
    const { browser, page } = await open(backend, `&gputracks=${path === 'gpu' ? 1 : 0}`);
    try {
      await load(page);
      await page.waitForTimeout(2500);
      const info = await page.evaluate(() => globalThis.__3dheat_engine.gpuTracksInfo());
      const name = `${backend} ${path === 'gpu' ? 'GPU tracks' : 'CPU figures'}`;
      if (path === 'gpu' && !info) {
        report(name, null, 'GPU tracks not active on this backend; skipped');
        continue;
      }
      // At 17 s, each seen from close by: the squadron at (66, 23, 0), the carrier at (8.5, 0, 0), the torpedo at (120, -0.1, 65).
      const views = {
        squadron: { eye: [58, 26, 12], at: [66, 23, 0], pt: [66, 23, 0] },
        carrier: { eye: [-12, 12, 30], at: [8.5, 0, 0], pt: [8.5, 0, 0] },
        torpedo: { eye: [131, 4, 68], at: [120, 0, 65], pt: [120, -0.1, 65] },
      };
      const got = {};
      for (const [k, v] of Object.entries(views)) {
        // Once first, for what streams in when first in view (a model, its textures).
        const all = await settled(page, 17, v.eye, v.at, [v.pt]);
        if (opt('shot')) await page.screenshot({ path: `${opt('shot')}/units-${backend}-${path}-${k}.png` });
        const noAir = await frame(page, 17, v.eye, v.at, ['dive_bomber'], [v.pt]);
        const noTorp = await frame(page, 17, v.eye, v.at, ['torpedo'], [v.pt]);
        got[k] = all && noAir && noTorp ? { air: diffNear(all, noAir, 40)[0], torp: diffNear(all, noTorp, 40)[0] } : null;
      }
      if (!got.squadron || !got.carrier || !got.torpedo) {
        report(name, false, 'no frame to read');
        continue;
      }
      report(`${name}, squadron at its own place`, got.squadron.air > 20 && got.carrier.air <= NOISE, `pixels the dive bomber switch takes away at the squadron ${got.squadron.air}, at the carrier ${got.carrier.air}`);
      report(`${name}, torpedo runs`, got.torpedo.torp > 20 && got.squadron.torp <= NOISE, `pixels the torpedo switch takes away at the torpedo ${got.torpedo.torp}, at the squadron ${got.squadron.torp}`);
      // The bomb half way down at 21.5 s (dropPoint: across straight, down as it falls), its burst over by 25.5 s.
      const bpt = [91.5, 29 - 29 * 0.25, 2];
      const beye = [97, 24, 9];
      const pts = [bpt, [93, 0.2, 4]];
      const falling = await frame(page, 21.5, beye, bpt, ['dive_bomber'], pts);
      if (opt('shot')) await page.screenshot({ path: `${opt('shot')}/units-${backend}-${path}-bomb.png` });
      const fallingOff = await frame(page, 21.5, beye, bpt, ['dive_bomber', 'bomb'], pts);
      const later = await frame(page, 28, beye, bpt, ['dive_bomber'], pts);
      const laterOff = await frame(page, 28, beye, bpt, ['dive_bomber', 'bomb'], pts);
      if (!falling || !fallingOff || !later || !laterOff) {
        report(name, false, 'no frame to read');
        continue;
      }
      const f = diffNear(falling, fallingOff, 40);
      const l = diffNear(later, laterOff, 80);
      report(`${name}, bomb falls and is gone after`, f[0] > 3 && l[0] + l[1] === 0, `bomb pixels while falling ${f[0]}, left after its burst ${l[0] + l[1]}`);
      // The squadron's first two wingmen, beside and behind the leader (`figures/formation.ts`), at 17 s and once five are shot down.
      const wings = async (t) => {
        const x = 10 + 8 * (t - 10);
        const y = Math.min(27, 3 * (t - 10)) + 2;
        const eye = [x - 1, y + 5, 0.01];
        const p = [[x, y, 0], [x - 0.85, y - 0.2, 1.15], [x - 0.85, y - 0.2, -1.15]];
        const on = await settled(page, t, eye, [x, y, 0], p);
        if (opt('shot')) await page.screenshot({ path: `${opt('shot')}/units-${backend}-${path}-planes-${t}.png` });
        const off = await frame(page, t, eye, [x, y, 0], ['dive_bomber'], p);
        return on && off ? diffNear(on, off, 45) : [-1, -1, -1];
      };
      const six = await wings(17);
      const one = await wings(26);
      report(`${name}, squadron flies as its planes`, six.every((v) => v > 20) && one[0] > 20 && one[1] <= NOISE && one[2] <= NOISE, `pixels at the leader and two wingmen ${six.join(' ')}, with five shot down ${one.join(' ')}`);
      // The shell half way at 35.88 s, and nothing there after it landed.
      const spt = [[70, 0.5, 80]];
      const seye = [70, 8, 95];
      await frame(page, 35.88, seye, spt[0], [], spt);
      const shell = await frame(page, 35.88, seye, spt[0], [], spt);
      if (opt('shot')) await page.screenshot({ path: `${opt('shot')}/units-${backend}-${path}-shell.png` });
      const before = await frame(page, 34, seye, spt[0], [], spt);
      const after = await frame(page, 40, seye, spt[0], [], spt);
      const sh = shell && before && after ? [diffNear(shell, before, 60)[0], diffNear(after, before, 60)[0]] : [-1, -1];
      report(`${name}, shell flies to its aim point`, sh[0] > 8 && sh[1] === 0, `pixels half way ${sh[0]}, after it landed ${sh[1]}`);
    } finally {
      await browser.close();
    }
  }
}
const failed = results.filter((r) => r === false).length;
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
