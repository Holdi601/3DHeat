/**
 * Surface and volume heat (src/render/worldHeat.ts) and the bars (src/render/worldBars.ts) against the sprites.
 *
 *   node tools/probe-world-heat.mjs --shots [--port 5619] [--backend webgpu|webgl2]
 *       Screenshots of every heat kind (spots, wedges, lines, teams, difference) as sprites, painted and as a cloud,
 *       into --out (default: the system temp folder).
 *
 *   node tools/probe-world-heat.mjs --parity
 *       Ground-level synthetic rows seen from straight above in a parallel view: the painted field against the
 *       sprites' field, texel by texel (p50/p90/p99 of the lit texels, SSIM). Exits 1 past the gates.
 *
 *   node tools/probe-world-heat.mjs --perf [--rows 20]
 *       Frame times (p50/p99/max) while the camera orbits and zooms, per display and heat kind.
 *
 *   node tools/probe-world-heat.mjs --rest
 *       The heat at rest against the heat in motion over the same view, bars, cloud and paint: one picture.
 *       Exits 1 past the gate.
 *
 *   node tools/probe-world-heat.mjs --switch
 *       Every frame of a heat mode switch over the cloud, the paint and the bars against the pictures before and
 *       after: none may be far from both (no glitch). Exits 1 past the gate.
 *
 * Needs a dev server (npx vite --port 5619) and a real GPU.
 */
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (name) => process.argv.includes(`--${name}`);
const port = arg('port', '5619');
const backend = arg('backend', 'webgpu');
const out = arg('out', join(tmpdir(), 'world-heat-shots'));
const width = Number(arg('width', 1280));
const height = Number(arg('height', 800));
mkdirSync(out, { recursive: true });

async function open() {
  const browser = await chromium.launch({
    channel: 'chromium',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--js-flags=--max-old-space-size=16000', '--renderer-process-limit=2', '--num-raster-threads=2'],
  });
  const page = await browser.newPage({ viewport: { width, height } });
  await page.routeWebSocket(/./, () => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 600)}`);
  });
  await page.goto(`http://127.0.0.1:${port}/?backend=${backend}&gpuprof`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 90_000 });
  await page.waitForTimeout(2000);
  return { browser, page, errors };
}

/** Synthetic rows; `flat` puts them all on the ground (y = 0), `air` adds a layer of rows high above. */
async function load(page, rows, opts = {}) {
  return page.evaluate(
    async ({ rows, opts }) => {
      const H = globalThis.__3dheat;
      const s = H.useStore.getState();
      const ds = H.generateSynthetic({ ...H.DEFAULT_SYNTH, rows });
      if (opts.flat) ds.py.fill(0);
      if (opts.air) for (let i = 0; i < ds.count; i += 5) ds.py[i] = 400 + (i % 97);
      if (opts.flat || opts.air) {
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = 0; i < ds.count; i++) {
          lo = Math.min(lo, ds.py[i]);
          hi = Math.max(hi, ds.py[i]);
        }
        ds.bounds = { ...ds.bounds, minY: lo, maxY: hi };
      }
      // A value column, for weighing the heat by it (render/valueWeight.ts).
      const cost = new Float32Array(ds.count);
      for (let i = 0; i < ds.count; i++) cost[i] = (i * 7919) % 13;
      ds.attrs.push({ name: 'cost_probe', kind: 'number', data: cost, min: 0, max: 12 });
      s.setDataset(ds);
      const live = globalThis.__3dheat_engine.live;
      const until = performance.now() + 120_000;
      while (performance.now() < until && live.residentRows + live.droppedRows < ds.count) await new Promise((r) => requestAnimationFrame(r));
      globalThis.__3dheat_engine.frameDataset(true);
      await new Promise((r) => setTimeout(r, 800));
      return { rows: ds.count, bounds: ds.bounds, teams: ds.teamLabels.length };
    },
    { rows, opts },
  );
}

/** Set a heat kind and display, wait until the world grid (if any) is published and the view settled. */
async function show(page, kind, display) {
  const barStyle = arg('bar-style', 'peaks');
  // More bar settings as JSON, e.g. --bar-heat '{"barHeightScale":"log"}'.
  const barHeat = JSON.parse(arg('bar-heat', '{}'));
  await page.evaluate(
    async ({ kind, display, barStyle, barHeat }) => {
      const H = globalThis.__3dheat;
      const s = H.useStore.getState();
      const mode = kind === 'difference' || kind === 'rate' ? 'heat-difference' : kind === 'teams' ? 'heat-teams' : kind === 'lines' ? 'heat-lines' : 'heat-simple';
      s.setMode(mode);
      if (kind === 'lines') s.patchLines?.({ view: 'heat' });
      s.patchHeat({ display, wedgeOpening: kind === 'wedges' ? 90 : 360, dirField: kind === 'arrows' ? 'arrows' : 'off', splitRate: kind === 'rate', barStyle, ...barHeat });
      if (kind === 'rate') s.setTeamSplit([0, 1, 2, 3], [4, 5, 6, 7]);
      const live = globalThis.__3dheat_engine.live;
      const until = performance.now() + 60_000;
      await new Promise((r) => setTimeout(r, 300));
      while (performance.now() < until && display !== 'sprites' && !(live.worldHeat && live.worldHeat.ready && live.worldHeat.rows === 0)) {
        await new Promise((r) => requestAnimationFrame(r));
      }
      await new Promise((r) => setTimeout(r, 600));
    },
    { kind, display, barStyle, barHeat },
  );
}

const KINDS = ['spots', 'wedges', 'lines', 'teams', 'difference'];
const DISPLAYS = ['sprites', 'surface', 'volume', 'bars'];

/** Over the level (or the data), looking down at it, so the heat fills the view as it would for someone reading it. */
async function reframe(page) {
  await page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    const s = globalThis.__3dheat.useStore.getState();
    eng.camera.setOrientationDegrees(30, globalThis.__probePitch ?? -55);
    if (s.level && s.level.bounds) eng.camera.frame(eng.toDisplay(s.level.bounds), s.camera.fov, true);
    else eng.frameDataset(true);
    eng.camera.moved = true;
    eng.invalidate(4);
    await new Promise((r) => setTimeout(r, 1500));
  });
}

async function listed() {
  const { readFileSync } = await import('node:fs');
  const list = arg('list', null);
  return list ? readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean).map((f) => f.replace(/^\/([a-z])\//, (_, d) => `${d.toUpperCase()}:/`)) : [];
}

async function shots() {
  const { browser, page, errors } = await open();
  const files = await listed();
  const info = files.length ? await loadFiles(page, files) : await load(page, Number(arg('rows', 2)) * 1e6, { air: has('air') });
  console.log('loaded', JSON.stringify(info));
  for (const kind of arg('kinds', KINDS.join(',')).split(',')) {
    for (const display of arg('displays', DISPLAYS.join(',')).split(',')) {
      await show(page, kind, display);
      await reframe(page);
      const live = await page.evaluate(() => ({ ...(globalThis.__3dheat_engine.live.worldHeat ?? {}), bytes: globalThis.__3dheat_engine.live.worldBytes, memoryLine: [...document.querySelectorAll('[data-testid=memory-panel] .hint')].map((e) => e.textContent).find((x) => /grid/i.test(x)) ?? null }));
      const file = join(out, `${kind}-${display}.png`);
      await page.screenshot({ path: file });
      console.log(kind, display, JSON.stringify(live), file);
    }
  }
  if (errors.length) console.log('console:\n' + [...new Set(errors)].slice(0, 30).join('\n'));
  await browser.close();
}

/** Files from disk through the viewer's own import (preview, column guess, ingest), and the level it finds. */
async function loadFiles(page, files) {
  await page.evaluate(() => {
    const i = document.createElement('input');
    i.type = 'file';
    i.multiple = true;
    i.id = 'probe-files';
    i.style.display = 'none';
    document.body.appendChild(i);
  });
  await page.setInputFiles('#probe-files', files);
  return page.evaluate(async ({ game, map, radius, pitch }) => {
    if (map) (await import('/src/ui/panels/autoLevel.tsx')).noteWantedLevel(game, map);
    const { loader } = await import('/src/data/loader.ts');
    const { autoMap } = await import('/src/data/automap.ts');
    const H = globalThis.__3dheat;
    H.useStore.getState().patchBudget({ gpuBudgetBytes: 10 * 1024 ** 3 });
    const files = [...document.getElementById('probe-files').files];
    const preview = await loader.preview(files[0]);
    const mapping = autoMap({ columns: preview.columns, rows: preview.rows, numeric: preview.numeric, logicalTypes: preview.logicalTypes, hints: preview.hints, constant: preview.constant, fileCount: files.length });
    const size = await loader.measure(files);
    const ds = await loader.ingest(files, mapping, preview.columns, 'probe', 1, size.rows, () => {}, { threads: 4, ram: H.useStore.getState().budgets.ram });
    const { prepareUnits } = await import('/src/ui/replay/units.ts');
    await prepareUnits(ds);
    H.useStore.getState().setDataset(ds);
    const live = globalThis.__3dheat_engine.live;
    const until = performance.now() + 600_000;
    while (performance.now() < until && live.residentRows + live.droppedRows < ds.count) await new Promise((r) => setTimeout(r, 200));
    // The level the data names, from the levels folder, when there is one.
    if (map) {
      const al = await import('/src/ui/panels/autoLevel.tsx');
      const item = (await al.catalogItems()).find((i) => i.kind === 'level' && i.name === map && (!game || i.game === game));
      if (item) await al.loadCatalogLevel(item, true);
    }
    const lvUntil = performance.now() + (map ? 300_000 : 1000);
    while (performance.now() < lvUntil && !H.useStore.getState().level) await new Promise((r) => setTimeout(r, 500));
    await new Promise((r) => setTimeout(r, 3000));
    globalThis.__3dheat_engine.frameDataset(true);
    const s = H.useStore.getState();
    if (radius) s.patchHeat({ radius });
    globalThis.__probePitch = pitch;
    return { rows: ds.count, level: s.level ? s.level.name ?? s.level.kind : null, radius: s.heat.radius, bounds: ds.bounds };
  }, { game: arg('game', null), map: arg('map', null), radius: Number(arg('radius', 0)), pitch: Number(arg('pitch', -55)) });
}

/** Frame times while the camera orbits, then zooms, with the world grid built. */
async function motion(page, secs) {
  return page.evaluate(async (secs) => {
    const eng = globalThis.__3dheat_engine;
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    if (!eng.__timed) {
      const orig = eng.frame.bind(eng);
      eng.__cpu = [];
      eng.frame = (now) => {
        const t = performance.now();
        orig(now);
        eng.__cpu.push(performance.now() - t);
      };
      eng.__timed = true;
    }
    const q = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
    const run = async (step) => {
      for (let i = 0; i < 30; i++) {
        step(i);
        await raf();
      }
      const dts = [];
      const heat = [];
      eng.__cpu.length = 0;
      let last = performance.now();
      const until = last + secs * 1000;
      for (let i = 30; performance.now() < until; i++) {
        step(i);
        await raf();
        const now = performance.now();
        dts.push(now - last);
        last = now;
        const g = (eng.renderer.gpuPassMs ?? {}).heatLast;
        if (g !== undefined) heat.push(g);
      }
      dts.sort((a, b) => a - b);
      heat.sort((a, b) => a - b);
      const cpu = eng.__cpu.slice(0).sort((a, b) => a - b);
      return { p50: q(dts, 0.5), p99: q(dts, 0.99), max: dts[dts.length - 1], heat50: q(heat, 0.5), heat99: q(heat, 0.99), heatMax: heat[heat.length - 1], cpu99: q(cpu, 0.99), frames: dts.length };
    };
    const out = {};
    out.orbit = await run(() => {
      eng.camera.setOrientationDegrees(eng.camera.yawDegrees + 0.3, eng.camera.pitchDegrees);
    });
    out.zoom = await run((i) => {
      const f = eng.camera.forward(eng.camera.position.clone());
      const step = (Math.floor(i / 90) % 2 ? -1 : 1) * eng.camera.position.length() * 0.004;
      eng.camera.position.addScaledVector(f, step);
      eng.camera.moved = true;
      eng.invalidate(2);
    });
    return out;
  }, secs);
}

/** A build from scratch: how long until the field is shown, and the worst frame meanwhile. */
async function buildTime(page) {
  return page.evaluate(async () => {
    const eng = globalThis.__3dheat_engine;
    const s = globalThis.__3dheat.useStore.getState();
    const r0 = s.heat.radius;
    s.patchHeat({ radius: r0 * 1.0001 });
    const t0 = performance.now();
    let last = t0;
    let worst = 0;
    let frames = 0;
    while (performance.now() - t0 < 60_000) {
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      frames++;
      const w = eng.live.worldHeat;
      if (frames > 3 && w && w.ready && w.rows === 0) break;
    }
    return { ms: performance.now() - t0, worst, frames, cells: eng.live.worldHeat?.cells ?? 0 };
  });
}

async function perf() {
  const { readdirSync } = await import('node:fs');
  const dir = arg('dir', null);
  const re = new RegExp(arg('match', '.'));
  const limit = Number(arg('limit', 1000));
  const { readFileSync } = await import('node:fs');
  const list = arg('list', null);
  const files = list
    ? readFileSync(list, 'utf8').split(/\r?\n/).filter(Boolean).map((f) => f.replace(/^\/([a-z])\//, (_, d) => `${d.toUpperCase()}:/`)).slice(0, limit)
    : dir
      ? readdirSync(dir, { recursive: true }).map(String).filter((f) => re.test(f)).slice(0, limit).map((f) => join(dir, f))
      : [];
  const { browser, page, errors } = await open();
  const info = files.length ? await loadFiles(page, files) : await load(page, Number(arg('rows', 20)) * 1e6);
  console.log('loaded', files.length, 'files', JSON.stringify(info));
  const kinds = arg('kinds', KINDS.join(',')).split(',');
  const displays = arg('displays', DISPLAYS.join(',')).split(',');
  const secs = Number(arg('seconds', 5));
  const f = (v) => (v === null || v === undefined ? '-' : v.toFixed(1));
  for (const kind of kinds) {
    for (const display of displays) {
      await show(page, kind, display);
      const b = display === 'sprites' ? null : await buildTime(page);
      await reframe(page);
      await page.screenshot({ path: join(out, `perf-${kind}-${display}.png`) });
      const r = await motion(page, secs);
      for (const [k, v] of Object.entries(r)) {
        console.log(`${kind} ${display} ${k}: frames p50 ${f(v.p50)} p99 ${f(v.p99)} max ${f(v.max)} ms, heat GPU p50 ${f(v.heat50)} p99 ${f(v.heat99)} max ${f(v.heatMax)}, CPU p99 ${f(v.cpu99)}${b ? `, build ${f(b.ms)} ms (worst frame ${f(b.worst)}, ${b.cells} cells)` : ''}`);
      }
    }
  }
  if (errors.length) console.log('console:\n' + [...new Set(errors)].slice(0, 30).join('\n'));
  await browser.close();
}

// ---------------------------------------------------------------- parity (the field compare of probe-heat-binning.mjs)

function quantile(sorted, q) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;
}

/** Mean SSIM over 8x8 windows (stride 4) that hold any heat, of `t = v / (v + k)`: the field as the ramp shows it. */
function ssim(a, b, w, h, k) {
  const map = (v) => {
    const x = Math.abs(v);
    return x / (x + k);
  };
  const C1 = 0.01 ** 2;
  const C2 = 0.03 ** 2;
  let sum = 0;
  let n = 0;
  for (let y = 0; y + 8 <= h; y += 4) {
    for (let x = 0; x + 8 <= w; x += 4) {
      let ma = 0, mb = 0, any = false;
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
        const p = (y + j) * w + x + i;
        const va = map(a[p]);
        const vb = map(b[p]);
        if (va > 0 || vb > 0) any = true;
        ma += va;
        mb += vb;
      }
      if (!any) continue;
      ma /= 64;
      mb /= 64;
      let sa = 0, sb = 0, sab = 0;
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
        const p = (y + j) * w + x + i;
        const da = map(a[p]) - ma;
        const db = map(b[p]) - mb;
        sa += da * da;
        sb += db * db;
        sab += da * db;
      }
      sa /= 63;
      sb /= 63;
      sab /= 63;
      sum += ((2 * ma * mb + C1) * (2 * sab + C2)) / ((ma * ma + mb * mb + C1) * (sa + sb + C2));
      n++;
    }
  }
  return n ? sum / n : 1;
}

function compare(ref, got, w, h, ch) {
  // Channel 0, the density, in every mode; the group colour sums too where there are four.
  const out = {};
  for (let c = 0; c < ch; c++) {
    const a = new Float32Array(w * h);
    const b = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      a[i] = ref[i * ch + c];
      b[i] = got[i * ch + c];
    }
    const lit = [];
    const litB = [];
    let ta = 0, tb = 0;
    for (let i = 0; i < a.length; i++) {
      ta += a[i];
      tb += b[i];
      if (a[i] !== 0) {
        lit.push(Math.abs(a[i]));
        litB.push(Math.abs(b[i]));
      }
    }
    lit.sort((x, y) => x - y);
    litB.sort((x, y) => x - y);
    const rel = (x, y) => (x === 0 && y === 0 ? 0 : Math.abs(y - x) / Math.max(1e-30, Math.abs(x)));
    const q = (p) => ({ ref: quantile(lit, p), got: quantile(litB, p), err: rel(quantile(lit, p), quantile(litB, p)) });
    const p90 = quantile(lit, 0.9);
    out[c] = { p50: q(0.5), p90: q(0.9), p99: q(0.99), total: rel(ta, tb), ssim: ssim(a, b, w, h, Math.max(1e-30, p90)), lit: lit.length };
  }
  return out;
}

/**
 * Rows all on the ground, seen from straight above in a parallel view: there the painted ground and the sprites
 * show one field, and any difference is the grid's (its cells, half a radius, and the trilinear read between them).
 */
async function parity() {
  const { browser, page, errors } = await open();
  await load(page, Number(arg('rows', 1)) * 1e6, { flat: true });
  let worst = 0;
  for (const kind of arg('kinds', KINDS.join(',')).split(',')) {
    const r = await page.evaluate(async ({ kind, zoom }) => {
      const H = globalThis.__3dheat;
      const eng = globalThis.__3dheat_engine;
      const st = H.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      st.patchBudget({ adaptive: false, exact: true, heatScale: 1 });
      st.patchCamera({ projection: 'orthographic' });
      st.patchHeat({ followExposure: false, groundProjected: false, hideBehindGround: false, occlusion: 0 });
      const mode = kind === 'difference' || kind === 'rate' ? 'heat-difference' : kind === 'teams' ? 'heat-teams' : kind === 'lines' ? 'heat-lines' : 'heat-simple';
      st.setMode(mode);
      if (kind === 'difference' || kind === 'rate') st.setTeamSplit([0, 1, 2, 3], [4, 5, 6, 7]);
      st.patchHeat({ splitRate: kind === 'rate', dirField: kind === 'arrows' ? 'arrows' : 'off' });
      // Every heat setting the spots take, one at a time (the user's list, 2026-11-28): paint must follow each.
      const base = { radius: st.heat.radius, falloff: 1.6, smoothRamp: true, useCurve: false, centerIntensity: 1, edgeIntensity: 0, weightBy: null };
      st.patchHeat(base);
      st.patchTimeline({ mode: 'all' });
      for (const k of Object.keys(st.teamVisibility)) st.toggleTeam(Number(k), true);
      const setting = {
        radius2: () => st.patchHeat({ radius: base.radius * 2 }),
        radiusHalf: () => st.patchHeat({ radius: base.radius * 0.5 }),
        falloff3: () => st.patchHeat({ falloff: 3 }),
        linearRamp: () => st.patchHeat({ falloff: 1, smoothRamp: false }),
        curve: () => {
          st.setCurve(H.CURVE_PRESETS.Plateau.map((q) => ({ ...q })));
          st.patchHeat({ useCurve: true });
        },
        edge: () => st.patchHeat({ centerIntensity: 2, edgeIntensity: 0.4 }),
        weight: () => {
          const a = st.dataset.attrs.find((c) => c.name === 'cost_probe') ?? st.dataset.attrs.find((c) => c.kind === 'number');
          if (a) st.patchHeat({ weightBy: a.name });
          return a ? a.name : 'none';
        },
        window: () => {
          const t = st.dataset.time;
          st.patchTimeline({ mode: 'play', window: 'fixed', windowSeconds: (t[t.length - 1] - t[0]) * 0.3, playing: false });
          st.seek(t[0] + (t[t.length - 1] - t[0]) * 0.6);
        },
        lifetime: () => {
          const t = st.dataset.time;
          st.patchTimeline({ mode: 'play', window: 'lifetime', fadeOut: 0.5, defaultLifetime: 30, playing: false });
          st.seek(t[0] + (t[t.length - 1] - t[0]) * 0.5);
        },
        teamsHidden: () => {
          st.toggleTeam(1, false);
          st.toggleTeam(2, false);
        },
      }[kind];
      const used = setting ? setting() : undefined;
      st.patchHeat({ wedgeOpening: kind === 'wedges' ? 120 : kind === 'disc' ? 359.5 : 360, projectDown: kind === 'down' });
      eng.camera.setOrientationDegrees(0, -89.99);
      // The data's middle, 1/zoom of it across: sprites many pixels wide, so the screen's own sampling of them is
      // not what is compared.
      const b = st.dataset.bounds;
      const cx = (b.minX + b.maxX) / 2;
      const cz = (b.minZ + b.maxZ) / 2;
      const hx = (b.maxX - b.minX) / 2 / zoom;
      const hz = (b.maxZ - b.minZ) / 2 / zoom;
      eng.camera.frame(eng.toDisplay({ minX: cx - hx, maxX: cx + hx, minY: b.minY, maxY: b.maxY, minZ: cz - hz, maxZ: cz + hz }), st.camera.fov, true);
      // Closer in: a quarter of the data across the view, the sprites well above their pixel clamps.
      eng.camera.moved = true;
      const field = async (display) => {
        st.patchHeat({ display });
        const until = performance.now() + 60_000;
        for (let i = 0; i < 10 || performance.now() < until; i++) {
          eng.camera.moved = true;
          eng.invalidate(2);
          await raf();
          const w = eng.live.worldHeat;
          if (i >= 10 && (display === 'sprites' || (w && w.ready && w.rows === 0))) break;
        }
        for (let i = 0; i < 20; i++) await raf();
        const f = await eng.renderer.readHeatField(0, true);
        return { f: Array.from(f), w: eng.renderer.heatWidth, h: eng.renderer.heatHeight };
      };
      const sprites = await field('sprites');
      const surface = await field('surface');
      st.patchHeat({ display: 'sprites' });
      st.patchHeat(base);
      st.patchTimeline({ mode: 'all' });
      for (const k of Object.keys(st.teamVisibility)) st.toggleTeam(Number(k), true);
      return { sprites, surface, radius: st.heat.radius, used };
    }, { kind, zoom: Number(arg('zoom', 6)) });
    const { w, h } = r.sprites;
    const ch = r.sprites.f.length / (w * h);
    const m = compare(r.sprites.f, r.surface.f, w, h, Math.min(ch, r.surface.f.length / (w * h)));
    const f = (v) => (v * 100).toFixed(1) + '%';
    for (const [k, v] of Object.entries(m)) {
      if (k !== '0' && v.lit === 0) continue;
      worst = Math.max(worst, v.p50.err, v.p90.err);
      console.log(`${kind}${r.used && r.used !== true ? ` (${r.used})` : ''} ch${k}: p50 ${f(v.p50.err)} p90 ${f(v.p90.err)} p99 ${f(v.p99.err)} total ${f(v.total)} SSIM ${v.ssim.toFixed(3)} (${v.lit} lit)`);
    }
  }
  if (errors.length) console.log('console:\n' + [...new Set(errors)].slice(0, 20).join('\n'));
  await browser.close();
  const gate = Number(arg('gate', 0.1));
  if (worst > gate) {
    console.log(`FAIL: worst p50/p90 error ${(worst * 100).toFixed(1)}% over ${(gate * 100).toFixed(0)}%`);
    process.exit(1);
  }
}

/**
 * Switching from the spots to paint or cloud: the picture's heat (how far each frame's pixels are from the scene
 * colour) frame by frame, so a blank between the two shows as a dip.
 */
async function transition() {
  const { browser, page, errors } = await open();
  await load(page, Number(arg('rows', 2)) * 1e6, { air: has('air') });
  for (const display of arg('displays', 'surface,volume').split(',')) {
    const r = await page.evaluate(async (display) => {
      const H = globalThis.__3dheat;
      const eng = globalThis.__3dheat_engine;
      const st = H.useStore.getState();
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      st.patchHeat({ display: 'sprites' });
      for (let i = 0; i < 90; i++) await raf();
      const heatOf = async () => {
        const f = await eng.renderer.captureFrame();
        if (!f) return null;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < f.rgba.length; i += 4 * 97) {
          sum += Math.max(f.rgba[i], f.rgba[i + 1], f.rgba[i + 2]);
          n++;
        }
        return sum / Math.max(1, n);
      };
      const before = await heatOf();
      st.patchHeat({ display });
      const series = [];
      const t0 = performance.now();
      while (performance.now() - t0 < 3000) {
        eng.invalidate(1);
        series.push(Math.round((await heatOf()) ?? -1));
      }
      return { before: Math.round(before ?? -1), series };
    }, display);
    const min = Math.min(...r.series);
    console.log(`${display}: before ${r.before}, frames ${r.series.length}, min ${min}, series ${r.series.join(' ')}`);
  }
  if (errors.length) console.log(['console:', ...[...new Set(errors)].slice(0, 20)].join(String.fromCharCode(10)));
  await browser.close();
}

/**
 * A three-storey building (floor at 0, floor at 4, roof at 8) with rows on each in a strip of its own: the paint
 * read where each surface is seen (the slice cutting away what is above), so rows on one storey must light that
 * storey and no other.
 */
async function storeys() {
  const { browser, page, errors } = await open();
  const r = await page.evaluate(async () => {
    const H = globalThis.__3dheat;
    const eng = globalThis.__3dheat_engine;
    const st = H.useStore.getState();
    const raf = () => new Promise((r) => requestAnimationFrame(r));
    const ds = H.generateSynthetic({ ...H.DEFAULT_SYNTH, rows: 600000 });
    // Strips: C on the ground floor (x -40..-15), A on the first floor (x -10..15), B on the roof (x 20..45).
    const strips = [[-40, -15, 0.5], [-10, 15, 4.5], [20, 45, 8.5]];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    for (let i = 0; i < ds.count; i++) {
      const [x0, x1, y] = strips[i % 3];
      ds.px[i] = x0 + rnd() * (x1 - x0);
      ds.pz[i] = -40 + rnd() * 80;
      ds.py[i] = y;
    }
    ds.bounds = { minX: -40, maxX: 45, minY: 0.5, maxY: 8.5, minZ: -40, maxZ: 40 };
    st.setDataset(ds);
    const live = eng.live;
    while (live.residentRows + live.droppedRows < ds.count) await raf();
    // The building: three slabs, structures (the slice cuts them), plus walls round it.
    const v = [];
    const quad = (a, b, c, d, n) => { for (const k of [a, b, c, a, c, d]) v.push(...k, ...n); };
    for (const y of [0, 4, 8]) quad([-50, y, -50], [50, y, -50], [50, y, 50], [-50, y, 50], [0, 1, 0]);
    quad([-50, 0, -50], [-50, 8, -50], [-50, 8, 50], [-50, 0, 50], [-1, 0, 0]);
    const tris = v.length / 18;
    st.setLevel({
      kind: 'model', name: 'storeys', vertices: new Float32Array(v), indices: new Uint32Array(0),
      structureIndices: new Uint32Array(Array.from({ length: tris * 3 }, (_, i) => i)),
      triangles: 0, structureTriangles: tris, sourceTriangles: tris, partNames: ['structure:storeys'], partClasses: ['structure'], partReasons: ['probe'],
      bounds: { minX: -50, minY: 0, minZ: -50, maxX: 50, maxY: 8, maxZ: 50 },
      opacity: 1, desaturate: 1, brightness: 0.9, wireframe: false, structureOpacity: 1, showStructureWire: false,
    });
    await new Promise((r) => setTimeout(r, 1500));
    st.setMode('heat-simple');
    st.patchHeat({ radius: 3, display: 'surface', followExposure: false, projectDown: false });
    st.patchCamera({ projection: 'orthographic' });
    eng.camera.setOrientationDegrees(0, -89.99);
    eng.camera.frame(eng.toDisplay({ minX: -55, maxX: 55, minY: 0, maxY: 8, minZ: -55, maxZ: 55 }), st.camera.fov, true);
    const read = async (slice, y) => {
      st.patchSlice(slice ? { enabled: true, axis: 'y', center: slice[0], thickness: slice[1], clipHeat: false, outsideOpacity: 0 } : { enabled: false });
      const until = performance.now() + 30000;
      for (let i = 0; i < 20 || performance.now() < until; i++) {
        eng.camera.moved = true;
        eng.invalidate(2);
        await raf();
        const w = eng.live.worldHeat;
        if (i >= 20 && w && w.ready && w.rows === 0) break;
      }
      for (let i = 0; i < 30; i++) await raf();
      const f = await eng.renderer.readHeatField(0, true);
      const W = eng.renderer.heatWidth;
      const Hh = eng.renderer.heatHeight;
      const ch = f.length / (W * Hh);
      const at = (x, z) => {
        let sum = 0;
        let n = 0;
        for (let dz = -20; dz <= 20; dz += 10) {
          const p = eng.project(x, y, z + dz);
          const hx = Math.floor((p.x / eng.canvas.clientWidth) * W);
          const hy = Math.floor((p.y / eng.canvas.clientHeight) * Hh);
          sum += f[(hy * W + hx) * ch];
          n++;
        }
        return sum / n;
      };
      return { ground: at(-27, 0), first: at(2, 0), roof: at(32, 0) };
    };
    const out = {
      roofSeen: await read(null, 8),
      firstSeen: await read([5.5, 3], 4),
      groundSeen: await read([1.5, 3], 0),
    };
    st.patchSlice({ enabled: false });
    return out;
  });
  const f = (o) => `ground strip ${o.ground.toFixed(2)}, first-floor strip ${o.first.toFixed(2)}, roof strip ${o.roof.toFixed(2)}`;
  console.log(`roof seen:        ${f(r.roofSeen)}`);
  console.log(`first floor seen: ${f(r.firstSeen)}`);
  console.log(`ground floor seen: ${f(r.groundSeen)}`);
  await page.screenshot({ path: join(out, 'storeys.png') });
  if (errors.length) console.log(['console:', ...[...new Set(errors)].slice(0, 20)].join(String.fromCharCode(10)));
  await browser.close();
}

/**
 * Switching the heat mode over the cloud, the paint and the bars (user test 2026-12-12, H4: "the cloud glitches when
 * clicking Difference"): every frame of the switch, a few seconds of them, against the picture before and the one it
 * settles on. A frame far from both is a glitch - a field of two builds mixed, an old field in the new mode's colours.
 * Exits 1 when one is found.
 *
 *   node tools/probe-world-heat.mjs --rest
 *       The heat at rest against the heat in motion over the same view, bars, cloud and paint: one picture.
 *       Exits 1 past the gate.
 *
 *   node tools/probe-world-heat.mjs --switch [--displays volume,surface,bars] [--port 5619]
 */
async function switching() {
  const { browser, page, errors } = await open();
  await load(page, Number(arg('rows', 2)) * 1e6, { air: has('air') });
  const fails = [];
  for (const display of arg('displays', 'volume,surface,bars').split(',')) {
    await show(page, 'spots', display);
    await reframe(page);
    for (const mode of ['heat-difference', 'heat-teams', 'heat-simple']) {
      const r = await page.evaluate(async ({ mode }) => {
        const H = globalThis.__3dheat;
        const eng = globalThis.__3dheat_engine;
        const st = H.useStore.getState();
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        // Every 7th pixel's colour, a frame at a time.
        const grab = async () => {
          const f = await eng.renderer.captureFrame();
          if (!f) return null;
          const out = new Uint8Array(Math.floor(f.rgba.length / 28) * 3);
          for (let i = 0, o = 0; o + 3 <= out.length; i += 28, o += 3) {
            out[o] = f.rgba[i];
            out[o + 1] = f.rgba[i + 1];
            out[o + 2] = f.rgba[i + 2];
          }
          return out;
        };
        const dist = (a, b) => {
          let s = 0;
          for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
          return s / a.length;
        };
        // The exposure stays put through the switch: a re-metered scale is a change the user asked for, not a glitch.
        st.patchHeat({ exposureLocked: true, followExposure: false });
        for (let i = 0; i < 30; i++) await raf();
        const before = await grab();
        st.setMode(mode);
        const frames = [];
        const t0 = performance.now();
        while (performance.now() - t0 < 2500) {
          eng.invalidate(1);
          const f = await grab();
          if (f) frames.push(f);
        }
        // Settled.
        const until = performance.now() + 30_000;
        while (performance.now() < until && !(eng.live.worldHeat && eng.live.worldHeat.ready && eng.live.worldHeat.rows === 0)) await raf();
        for (let i = 0; i < 30; i++) await raf();
        const after = await grab();
        const span = dist(before, after);
        const worst = frames.reduce((w, f) => Math.max(w, Math.min(dist(f, before), dist(f, after))), 0);
        st.patchHeat({ exposureLocked: false });
        return { frames: frames.length, span, worst };
      }, { mode });
      // Between the two pictures (a fade passes half-way) is fine; further from both than half their difference is not.
      const limit = r.span * 0.55 + 2;
      const ok = r.worst <= limit;
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${display} -> ${mode}: ${r.frames} frames, before/after ${r.span.toFixed(2)}, worst frame off both ${r.worst.toFixed(2)} (limit ${limit.toFixed(2)})`);
      if (!ok) fails.push(`${display} ${mode}`);
    }
  }
  if (errors.length) console.log(['console:', ...[...new Set(errors)].slice(0, 20)].join(String.fromCharCode(10)));
  await browser.close();
  process.exit(fails.length ? 1 : 0);
}

/**
 * The heat at rest as it is in motion (user test 2026-12-12, H5: "bars drawn flat, as if from above; right only for a
 * moment while the camera moves"). Per display: a frame at rest, frames with the camera nudged a hair and back each
 * frame (moving, the same view), and a frame long at rest after (the exposure follower and the accumulation done).
 * The three must be the same picture; exits 1 when one is not.
 *
 *   node tools/probe-world-heat.mjs --rest [--displays bars,volume,surface] [--files a.parquet,b.parquet]
 */
async function resting() {
  const { browser, page, errors } = await open();
  const files = arg('files', '') ? arg('files', '').split(',') : await listed();
  const info = files.length ? await loadFiles(page, files) : await load(page, Number(arg('rows', 2)) * 1e6, { air: true });
  console.log('loaded', JSON.stringify(info));
  const fails = [];
  for (const display of arg('displays', 'bars,volume,surface').split(',')) {
    await show(page, 'spots', display);
    await reframe(page);
    const r = await page.evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const grab = async () => {
        const f = await eng.renderer.captureFrame();
        if (!f) return null;
        const out = new Uint8Array(Math.floor(f.rgba.length / 28) * 3);
        for (let i = 0, o = 0; o + 3 <= out.length; i += 28, o += 3) {
          out[o] = f.rgba[i];
          out[o + 1] = f.rgba[i + 1];
          out[o + 2] = f.rgba[i + 2];
        }
        return out;
      };
      const dist = (a, b) => {
        let s = 0;
        for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
        return s / a.length;
      };
      const rest = async (ms) => {
        const until = performance.now() + ms;
        while (performance.now() < until) await raf();
      };
      // Long enough for the follower to meter and glide, and the accumulation to settle.
      await rest(4000);
      const before = await grab();
      const cam = eng.camera;
      const yaw = cam.yawDegrees;
      const pitch = cam.pitchDegrees;
      const moving = [];
      for (let i = 0; i < 24; i++) {
        // A hair round and back: the camera moved this frame, the view the same.
        cam.setOrientationDegrees(yaw + (i % 2 ? 0 : 1e-4), pitch);
        eng.invalidate(1);
        await raf();
        if (i % 2) {
          const f = await grab();
          if (f) moving.push(f);
        }
      }
      await rest(4000);
      const after = await grab();
      return {
        moving: moving.length ? Math.max(...moving.map((f) => dist(f, before))) : -1,
        after: dist(after, before),
      };
    });
    const limit = Number(arg('limit', 3));
    const ok = r.moving >= 0 && r.moving <= limit && r.after <= limit;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${display}: moving vs rest ${r.moving.toFixed(2)}, rest again vs rest ${r.after.toFixed(2)} (limit ${limit})`);
    if (!ok) fails.push(display);
  }
  if (errors.length) console.log(['console:', ...[...new Set(errors)].slice(0, 20)].join(String.fromCharCode(10)));
  await browser.close();
  process.exit(fails.length ? 1 : 0);
}

async function main() {
  if (has('rest')) return resting();
  if (has('switch')) return switching();
  if (has('storeys')) return storeys();
  if (has('transition')) return transition();
  if (has('parity')) return parity();
  if (has('shots')) return shots();
  if (has('perf')) return perf();
  console.log('give --shots, --parity or --perf');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
