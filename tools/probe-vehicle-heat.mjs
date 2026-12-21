/**
 * Frame times of the Vehicles tab's hit analysis with many hits on one vehicle (docs/vehicle-hits.md, "Speed"):
 * made-up War Thunder-like matches whose hits all land on one vehicle - points sampled on the vehicle's own
 * surface as the page draws it (its armour plates from the local model pack, else the built-in figure), a third
 * of them bunched on the front - are loaded through the panel; the vehicle is shown, the turntable turns it (every
 * frame draws), and the page's frame intervals are measured (p50, p99, max) for each hit count. Then a filter is
 * changed and the time until the view shows it is measured (the heat and the legend at once).
 *
 *   node tools/probe-vehicle-heat.mjs [--target webgpu|webgl2|app] [--hits 1330,10000,100000]
 *        [--vehicle germ_pzkpfw_vi_ausf_h1_tiger] [--seconds 8] [--url http://127.0.0.1:5273/]
 *        [--exe <target>/release/3dheat-app.exe] [--out <folder>] [--strict]
 *
 * Then the distance slider's upper handle is dragged for 4 s, the frames measured, the hits left counted against the
 * distances written.
 *
 * `--strict` fails (exit 1) when a count's frame p99 is over `--p99 <ms>` (default 25) or its max over
 * `--max <ms>` (default 100), or when a filter's answer takes longer than `--answer <ms>` (default 1500); while the
 * slider is dragged, when a frame takes over `--drag-max <ms>` (33) or the heat follows under `--heats` (10) times a second.
 * The app (`--target app`) is started hidden (`HEAT3D_HIDDEN_WINDOW`), its page served by the dev server it was
 * built for; hold the GPU lock (agent rules). Synthetic data only; the files go to `--out` (default the temp folder).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parquetWriteBuffer } from 'hyparquet-writer';
import { writeContainer } from './container.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const TARGET = arg('target', 'webgpu');
const URL = arg('url', 'http://127.0.0.1:5273/');
const COUNTS = arg('hits', '1330,10000,100000').split(',').map(Number).filter((n) => n > 0);
const VEHICLE = arg('vehicle', 'germ_pzkpfw_vi_ausf_h1_tiger');
const SECONDS = Number(arg('seconds', '8'));
const OUT = path.resolve(arg('out', path.join(process.env.TEMP ?? '.', 'probe-vehicle-heat')));
const STRICT = process.argv.includes('--strict');
const P99 = Number(arg('p99', '25'));
const MAX = Number(arg('max', '100'));
const ANSWER = Number(arg('answer', '1500'));
const HEATS = Number(arg('heats', '10'));
const DRAG_MAX = Number(arg('drag-max', '33'));
const EXE = arg('exe', path.join(process.env.CARGO_TARGET_DIR ?? 'native/target', 'release', '3dheat-app.exe'));
const PORT = Number(arg('cdp-port', '9341'));
/** An error of a measured run stays here: the page finds no report address to send it to. */
const NO_REPORTS = '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

let seed = 11;
const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const COLS = {
  time: 'DOUBLE', event: 'STRING', player: 'STRING', team: 'STRING', life: 'STRING', Vehicle: 'STRING', ai: 'BOOLEAN',
  x: 'FLOAT', y: 'FLOAT', z: 'FLOAT', other: 'STRING', otherVehicle: 'STRING', otherLife: 'STRING',
  targetX: 'FLOAT', targetY: 'FLOAT', targetZ: 'FLOAT', hitLocalX: 'FLOAT', hitLocalY: 'FLOAT', hitLocalZ: 'FLOAT',
  hitDirX: 'FLOAT', hitDirY: 'FLOAT', hitDirZ: 'FLOAT', hitOutcome: 'STRING', calibre: 'FLOAT', ammoType: 'STRING', ammoName: 'STRING',
};
const SHELLS = [
  ['APHE', '88mm_test_aphe', 88],
  ['APCR', '76mm_test_apcr', 76],
  ['HEAT', '105mm_test_heat', 105],
  ['HE', '122mm_test_he', 122],
  ['AP', '57mm_test_ap', 57],
];
const SHOOTERS = ['ussr_t_34_85_zis_53', 'us_m4a3_76w_sherman', 'uk_a34_comet', 'ussr_is_2_1944'];

/** `n` hits as rows, spread over files of 5,000: points and inward ways from `surface` (triangles, normals). */
let distances = [];
async function writeSet(n, surface) {
  distances = [];
  const dir = path.join(OUT, `set-${n}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, '.tmp'), { recursive: true });
  const { tris, area } = surface;
  const total = area.reduce((a, b) => a + b, 0);
  const cum = [];
  let acc = 0;
  for (const a of area) cum.push((acc += a));
  // The front's triangles (largest x) take a third of the hits: a hot spot the heat must show.
  const front = area.map((_, i) => i).filter((i) => (tris[i * 9] + tris[i * 9 + 3] + tris[i * 9 + 6]) / 3 > surface.frontX);
  const tri = () => {
    if (front.length && R() < 0.33) return front[Math.floor(R() * front.length)];
    const u = R() * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cum[m] < u) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const perFile = 5000;
  for (let f = 0, left = n; left > 0; f++, left -= perFile) {
    const k = Math.min(perFile, left);
    const rows = [];
    rows.push({ time: 0, event: 'position', player: 'victim', team: '1', life: '1#1', Vehicle: VEHICLE, ai: false, x: 0, y: 0, z: 0 });
    for (let s = 0; s < 4; s++) rows.push({ time: 0, event: 'position', player: `s${s}`, team: '2', life: `${10 + s}#1`, Vehicle: SHOOTERS[s], ai: false, x: 600 + s * 80, y: 0, z: 200 });
    for (let h = 0; h < k; h++) {
      const t = tri();
      let a = R(), b = R();
      if (a + b > 1) (a = 1 - a), (b = 1 - b);
      const p = [0, 1, 2].map((c) => tris[t * 9 + c] + a * (tris[t * 9 + 3 + c] - tris[t * 9 + c]) + b * (tris[t * 9 + 6 + c] - tris[t * 9 + c]));
      const nx = surface.normals[t * 3], ny = surface.normals[t * 3 + 1], nz = surface.normals[t * 3 + 2];
      const s = Math.floor(R() * 4);
      // Fired from 100 to 2,000 m; one in thirty without the shooter's place (distance unknown).
      const from = R() < 1 / 30 ? null : 100 + R() * 1900;
      if (from !== null) distances.push(Math.hypot(from, 1));
      const [type, name, cal] = SHELLS[Math.floor(R() * SHELLS.length)];
      const pen = R() < 0.45;
      const out = pen ? (R() < 0.15 ? 'kill' : R() < 0.35 ? 'critical' : 'penetration') : 'nonpenetration';
      rows.push({
        time: 1 + h * 0.05, event: 'shot', player: `s${s}`, team: '2', life: `${10 + s}#1`, Vehicle: SHOOTERS[s], ai: false, x: from, y: from === null ? null : 0, z: from === null ? null : 0,
        other: 'victim', otherVehicle: VEHICLE, otherLife: '1#1', targetX: 0, targetY: 1, targetZ: 0,
        hitLocalX: p[0], hitLocalY: p[1], hitLocalZ: p[2], hitDirX: -nx, hitDirY: -ny, hitDirZ: -nz,
        hitOutcome: out, calibre: cal, ammoType: type, ammoName: name,
      });
    }
    const columnData = Object.entries(COLS).map(([name, type]) => ({ name, type, data: rows.map((r) => r[name] ?? null) }));
    const stem = `test_map_RB_${String(f).padStart(4, '0')}`;
    const file = path.join(dir, '.tmp', `${stem}.parquet`);
    writeFileSync(file, Buffer.from(parquetWriteBuffer({ columnData })));
    await writeContainer(path.join(dir, `${stem}.3dheat`), [{ file, role: 'table' }], {
      game: 'warthunder', match: stem, map: f % 2 ? 'test_map' : 'test_map_b', mode: 'RB ground',
      started: new Date(Date.UTC(2026, 10, 1 + (f % 20), 12)).toISOString(), converter: { name: 'probe', version: '0.3.0' },
    });
  }
  rmSync(path.join(dir, '.tmp'), { recursive: true, force: true });
  return readdirSync(dir).filter((x) => x.endsWith('.3dheat')).map((x) => path.join(dir, x));
}

async function openBrowser() {
  const { chromium } = await import('playwright');
  // Full Chromium (not the headless shell): the real GPU. `--enable-gpu` stops Dawn's D3D12 device here, so WebGPU goes without it.
  const gpu = TARGET === 'webgpu' ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist', '--enable-gpu'];
  const browser = await chromium.launch({ channel: 'chromium', args: [...gpu, '--renderer-process-limit=2', '--num-raster-threads=2', NO_REPORTS] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  await page.goto(`${URL}${URL.includes('?') ? '&' : '?'}backend=${TARGET}`, { waitUntil: 'domcontentloaded' });
  return { page, close: () => browser.close().catch(() => {}) };
}

async function quietCdp(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)));
  const t = {
    send(m) {
      if (m.method === 'Network.enable' || m.method === 'Network.disable') {
        queueMicrotask(() => t.onmessage?.({ id: m.id, ...(m.sessionId ? { sessionId: m.sessionId } : {}), result: {} }));
        return;
      }
      ws.send(JSON.stringify(m));
    },
    close: () => ws.close(),
  };
  ws.onmessage = (e) => t.onmessage?.(JSON.parse(e.data));
  ws.onclose = () => t.onclose?.();
  return t;
}

async function openApp() {
  const data = path.join(OUT, 'app-data');
  rmSync(data, { recursive: true, force: true });
  const app = spawn(EXE, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} "${NO_REPORTS}"`,
      HEAT3D_HIDDEN_WINDOW: '1',
      HEAT3D_NO_UPDATE: '1',
      HEAT3D_DATA_DIR: path.join(data, 'data'),
      WEBVIEW2_USER_DATA_FOLDER: path.join(data, 'webview2'),
      APPDATA: path.join(data, 'appdata'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  app.stdout.on('data', (d) => (log += d));
  app.stderr.on('data', (d) => (log += d));
  const { chromium } = await import('playwright');
  let browser;
  for (const until = Date.now() + 120_000; !browser && Date.now() < until;) {
    try {
      browser = await chromium.connectOverCDP(await quietCdp(PORT));
    } catch {
      await sleep(250);
    }
  }
  if (!browser) throw new Error(`no DevTools port: ${log.slice(-2000)}`);
  let page;
  for (let i = 0; i < 600 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|127\.0\.0\.1/.test(p.url()));
    if (!page) await sleep(100);
  }
  return { page, close: async () => (await browser.close().catch(() => {}), app.kill(), await sleep(2000)), log: () => log };
}

const results = [];
let failed = 0;
const verdict = (ok, line) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

const T0 = Date.now();
const stage = (what) => console.log(`  [${((Date.now() - T0) / 1000).toFixed(0)} s] ${what}`);
const s = TARGET === 'app' ? await openApp() : await openBrowser();
const { page } = s;
// The page's errors, for a run that stalls (the first few only).
let told = 0;
page.on('pageerror', (e) => told++ < 10 && console.log(`  page error: ${String(e).slice(0, 300)}`));
page.on('console', (m) => m.type() === 'error' && told++ < 10 && console.log(`  console: ${m.text().slice(0, 300)}`));
try {
  stage(`page ${page.url()}`);
  await page.waitForFunction(() => !!globalThis.__3dheat_engine && !!globalThis.__3dheat, null, { timeout: 180_000 }).catch(async (e) => {
    const st = await page.evaluate(() => ({ title: document.title, engine: !!globalThis.__3dheat_engine, hooks: !!globalThis.__3dheat, native: !!globalThis.__heat3dNative, body: document.body?.innerText.slice(0, 120) })).catch((x) => String(x));
    console.log(`  no engine: ${JSON.stringify(st)}${TARGET === 'app' ? `\n  app log: ${s.log().slice(-1500)}` : ''}`);
    throw e;
  });
  stage('engine up');
  const native = await page.evaluate(() => !!globalThis.__heat3dNative);
  const live = await page.evaluate(() => ({ backend: globalThis.__3dheat_engine.live.backend, gpu: globalThis.__3dheat_engine.live.gpuName }));
  console.log(`target ${TARGET}${native ? ' (native viewport)' : ''} (${live.backend}, ${live.gpu}), vehicle ${VEHICLE}`);
  // The surface the hits are put on: the vehicle's plates (the local model pack), else the built-in figure's mesh.
  stage('surface');
  const surface = await page.evaluate(async (id) => {
    const M = globalThis.__3dheat.modules;
    const client = await M['vehicle/mass/client']();
    const scene = await M['vehicle/scene']();
    const plates = await M['vehicle/plates']();
    const fp = await M['figures/figurepack']();
    // The model pack's list first: before it, a vehicle gets the built-in figure (no plates).
    for (let k = 0; fp.modelPackIndexStamp() === 0 && k < 300; k++) await new Promise((r) => setTimeout(r, 100));
    const meta = client.metaOf(id);
    const figure = scene.figureOfVehicle({ id, name: meta?.name ?? id, kind: meta?.cls ?? 'tank' });
    const t0 = performance.now();
    if (fp.packFigurePending(figure)) await Promise.race([fp.loadPackFigures([figure]).catch(() => null), new Promise((r) => setTimeout(r, 30_000))]);
    const arrived = Math.round(performance.now() - t0);
    let list = plates.platesOf(figure);
    for (let k = 0; list === undefined && k < 400; k++) {
      await new Promise((r) => setTimeout(r, 50));
      list = plates.platesOf(figure);
    }
    const tris = [];
    if (list && list.length) for (const p of list) for (const v of p.tris) tris.push(v);
    else {
      const t = scene.templateOfFigure(figure);
      const m = t ? new scene.VehicleScene().mesh(figure) : null;
      if (m) for (let i = 0; i < m.count * 3; i++) tris.push(m.pos[i]);
    }
    return { figure, plates: !!(list && list.length), tris, arrived };
  }, VEHICLE);
  const nt = surface.tris.length / 9;
  const area = [], normals = [];
  let maxX = -Infinity, minX = Infinity;
  for (let t = 0; t < nt; t++) {
    const v = surface.tris.slice(t * 9, t * 9 + 9);
    const e1 = [v[3] - v[0], v[4] - v[1], v[5] - v[2]], e2 = [v[6] - v[0], v[7] - v[1], v[8] - v[2]];
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const l = Math.hypot(...c) || 1;
    area.push(l / 2);
    // Outward: away from the vehicle's middle (the plates' winding is not to be trusted).
    const mid = [(v[0] + v[3] + v[6]) / 3, (v[1] + v[4] + v[7]) / 3, (v[2] + v[5] + v[8]) / 3];
    const sgn = c[0] * mid[0] + c[1] * (mid[1] - 1) + c[2] * mid[2] < 0 ? -1 : 1;
    normals.push((sgn * c[0]) / l, (sgn * c[1]) / l, (sgn * c[2]) / l);
    maxX = Math.max(maxX, v[0], v[3], v[6]);
    minX = Math.min(minX, v[0], v[3], v[6]);
  }
  console.log(`surface: ${surface.figure}, ${nt} triangles (${surface.plates ? 'plates' : 'figure'})`);
  stage('surface read');
  // Asked for in a still view (nothing drawn yet): it once hung there until something moved.
  verdict(surface.arrived < 15_000, `the vehicle's model arrived in a still view in ${surface.arrived} ms`);
  const geo = { tris: surface.tris, area, normals, frontX: maxX - (maxX - minX) * 0.2 };

  await page.evaluate(async () => {
    const M = globalThis.__3dheat.modules;
    globalThis.__vh = (await M['vehicle/mass/client']()).useHitMass;
    (await M['state/raceStore']()).useRaceStore.getState().setTab('vehicle');
    (await M['state/vehicleStore']()).useVehicleStore.getState().patch({ turntable: true, spin: 20 });
  });
  // The app's first-start dialog (a fresh data folder: which maps folder) is closed.
  for (let i = 0; i < 5 && (await page.locator('.dialog-scrim').count()); i++) {
    await page.evaluate(() => document.querySelector('.dialog-scrim .dialog-head button')?.click());
    await sleep(300);
  }
  if (!(await page.locator('[data-vhits=enter]').count())) await page.getByText('Hits over many matches').first().click({ timeout: 60_000 });
  await page.locator('[data-vhits=enter]').first().click({ timeout: 30_000 });
  await page.waitForSelector('[data-vhits=files]', { state: 'attached', timeout: 30_000 });

  // The distance slider's upper handle dragged to a quarter and back to the middle over 4 s, with the page's frames measured.
  const dragSlider = async () => {
    const grip = page.locator('[data-vhits-range=distance] [data-grip=hi]').first();
    if (!(await grip.count())) return null;
    await grip.scrollIntoViewIfNeeded();
    const b = await grip.boundingBox();
    const track = await page.locator('[data-vhits-range=distance] .vhits-slider-track').first().boundingBox();
    const y = b.y + b.height / 2, x0 = b.x + b.width / 2;
    const watch = page.evaluate(async () => {
      const dts = [];
      let steps = 0, heats = 0, last = performance.now();
      const un = globalThis.__vh.subscribe((s, p) => (s.result !== p.result && steps++, s.heatMesh !== p.heatMesh && heats++));
      globalThis.__dragging = true;
      while (globalThis.__dragging) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        last = now;
        globalThis.__3dheat_engine.invalidate?.(1);
      }
      un();
      const t = dts.slice(3).sort((a, b) => a - b);
      return { p50: t[Math.floor(t.length * 0.5)], p99: t[Math.min(t.length - 1, Math.floor(t.length * 0.99))], max: t[t.length - 1], n: t.length, steps, heats };
    });
    await page.mouse.move(x0, y);
    await page.mouse.down();
    const t0 = Date.now();
    for (let u = 0; u < 1; ) {
      u = Math.min(1, (Date.now() - t0) / 4000);
      const at = u < 0.6 ? 1 - 0.75 * (u / 0.6) : 0.25 + 0.25 * ((u - 0.6) / 0.4);
      await page.mouse.move(track.x + track.width * at, y);
      await sleep(8);
    }
    const t1 = Date.now();
    await page.mouse.up();
    const end = await page.evaluate(async () => {
      const st = () => globalThis.__vh.getState();
      const from = st().result;
      for (let i = 0; i < 1000 && st().result.spans === from.spans; i++) await new Promise((r) => setTimeout(r, 5));
      globalThis.__dragging = false;
      return { kept: st().result.kept, unknown: st().result.spans.distance?.unknown ?? 0, range: st().filter.distance };
    });
    const settleMs = Date.now() - t1;
    const f = await watch;
    await page.screenshot({ path: path.join(OUT, `${TARGET}-drag.png`) }).catch(() => {});
    // The hits counted are the ones fired from within the ends (each distance is kept to a quarter metre).
    const [lo, hi] = [end.range?.[0] ?? -Infinity, end.range?.[1] ?? Infinity];
    const want = [0.2, -0.2].map((e) => distances.filter((d) => d >= lo - e && d <= hi + e).length);
    const outside = end.kept <= want[0] && end.kept >= want[1] ? 0 : end.kept - want[0];
    await page.evaluate(async () => (await globalThis.__3dheat.modules['vehicle/mass/client']()).patchFilter({ distance: undefined }));
    return { ...f, ...end, settleMs, outside };
  };

  for (const n of COUNTS) {
    const files = await writeSet(n, geo);
    stage(`${n} hits written`);
    const t0 = Date.now();
    await page.evaluate(() => globalThis.__vh.setState({ result: null }));
    await page.locator('[data-vhits=files]').setInputFiles(files);
    await page.waitForFunction(
      (want) => {
        const st = globalThis.__vh.getState();
        return st.stats && !st.stats.running && st.result && st.result.hits >= want * 0.99 && !st.platesPending;
      },
      n,
      { timeout: 600_000 },
    );
    const load = Date.now() - t0;
    stage('loaded');
    if (await page.evaluate((id) => globalThis.__vh.getState().vehicle !== id, VEHICLE)) {
      await page.evaluate(async (id) => (await globalThis.__3dheat.modules['vehicle/mass/client']()).patchHits({ vehicle: id }), VEHICLE);
      await page.waitForFunction((id) => globalThis.__vh.getState().result?.vehicle === id || globalThis.__vh.getState().vehicle === id, VEHICLE);
    }
    await sleep(1500);
    // Frames while the turntable turns the vehicle: every frame draws.
    const f = await page.evaluate(async (secs) => {
      const e = globalThis.__3dheat_engine;
      const dts = [];
      let last = performance.now();
      const until = last + secs * 1000;
      for (;;) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        dts.push(now - last);
        last = now;
        e.invalidate?.(1);
        if (now > until) break;
      }
      const t = dts.slice(3).sort((a, b) => a - b);
      return { p50: t[Math.floor(t.length * 0.5)], p99: t[Math.min(t.length - 1, Math.floor(t.length * 0.99))], max: t[t.length - 1], n: t.length };
    }, SECONDS);
    // A filter changed: how long until the view shows it.
    const answer = await page.evaluate(async () => {
      const c = await globalThis.__3dheat.modules['vehicle/mass/client']();
      const before = globalThis.__vh.getState().result;
      const t0 = performance.now();
      c.patchFilter({ ammoTypes: ['APHE', 'APCR'] });
      for (let i = 0; i < 2000 && globalThis.__vh.getState().result === before; i++) await new Promise((r) => setTimeout(r, 5));
      const ms = performance.now() - t0;
      c.patchFilter({ ammoTypes: null });
      return ms;
    });
    const drag = await dragSlider();
    const info = await page.evaluate(() => {
      const st = globalThis.__vh.getState();
      return { hits: st.result?.hits ?? 0, kept: st.result?.kept ?? 0, marks: st.drawn?.length ?? 0, plates: !!st.platesKey, heat: !!st.heatMesh };
    });
    await page.screenshot({ path: path.join(OUT, `${TARGET}-${n}.png`) }).catch(() => {});
    const r = { target: TARGET, hits: n, shown: info.hits, marks: info.marks, plates: info.plates, heat: info.heat, loadMs: load, frames: f, answerMs: answer, drag };
    results.push(r);
    const ok = f.p99 <= P99 && f.max <= MAX && answer <= ANSWER && (!drag || (drag.p99 <= P99 && drag.max <= DRAG_MAX && drag.heats >= HEATS * 4 && drag.outside === 0));
    verdict(!STRICT || ok, `${n} hits (${info.hits} on the vehicle, ${info.marks} marks, ${info.plates ? 'plates' : 'no plates'}${info.heat ? ', surface heat' : ''}): frames p50 ${f.p50.toFixed(1)} p99 ${f.p99.toFixed(1)} max ${f.max.toFixed(1)} ms over ${f.n}; filter answered in ${answer.toFixed(0)} ms; loaded in ${(load / 1000).toFixed(1)} s`);
    if (drag) console.log(`     distance slider dragged: frames p50 ${drag.p50.toFixed(1)} p99 ${drag.p99.toFixed(1)} max ${drag.max.toFixed(1)} ms over ${drag.n}; the view followed ${drag.steps} times, the heat ${drag.heats}; let go: ${drag.kept} of ${info.hits} hits, all shown after ${drag.settleMs.toFixed(0)} ms; ${drag.unknown} without a distance${drag.outside ? `; WRONG by ${drag.outside}` : ''}`);
  }
  writeFileSync(path.join(OUT, `results-${TARGET}.json`), JSON.stringify(results, null, 1));
} finally {
  await s.close();
}
process.exit(failed ? 1 : 0);
