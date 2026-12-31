/**
 * How different the bars' heights are, against the rows under them.
 *
 * The report (2026-12-06): "the bar heights were not all that different, it all looked more or less the same".
 * This loads data, shows it as bars, lets the exposure meter it as a user's first look does, and reads every
 * bar's value back from the GPU (the bars' meter). It prints, per dataset:
 *
 * - rows: the rows a bar's footprint holds (counted here from the dataset), tallest / median bar, p98 / median;
 * - heights: each bar's height as the shader makes it (0..1 of the tallest possible), tallest / median, the share
 *   of bars at the top, and a histogram;
 * - for the synthetic sets, the measured contrast between their known parts (hotspot vs background, the
 *   gradient's ends).
 *
 *   node tools/probe-bar-heights.mjs [--url URL] [--webgl2] [--style hexagons|columns] [--shots DIR]
 *                                    [--synthetic] [--files <a> <b> ...] [--folder DIR [--limit N]]
 *
 * With no data argument the three synthetic sets are measured (no files needed).
 */
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const url = opt('--url', 'http://127.0.0.1:5273/');
const style = opt('--style', 'hexagons');
const shots = opt('--shots', '');
const webgl2 = args.includes('--webgl2');
const heatOver = JSON.parse(opt('--heat', '{}'));

let files = [];
if (args.includes('--files')) {
  for (let i = args.indexOf('--files') + 1; i < args.length && !args[i].startsWith('--'); i++) files.push(args[i]);
}
const folder = opt('--folder', '');
if (folder) {
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.3dheat$|\.parquet$/i.test(n) && !/\.(events|packets|props|strings|view)\.parquet$/i.test(n)) files.push(p);
    }
  };
  walk(folder);
  files.sort();
  files = files.slice(0, Number(opt('--limit', 1e9)));
}

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
page.on('pageerror', (e) => console.log('  pageerror:', e.message));
await page.routeWebSocket(/./, () => {});
await page.addInitScript(() => {
  try {
    localStorage.clear();
  } catch {
    // The defaults are what a private context has anyway.
  }
});
await page.goto(`${url}?backend=${webgl2 ? 'webgl2' : 'webgpu'}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine), null, { timeout: 90_000 });
await page.waitForTimeout(1500);
console.log('backend', await page.evaluate(() => globalThis.__3dheat_engine.live.backend));

/** Bars on, the exposure metered as on a first look, then every bar's value and the rows under it. */
async function measure(name) {
  await page.evaluate(({ style, heatOver }) => {
    const s = globalThis.__3dheat.useStore.getState();
    s.setMode?.('heat-simple');
    s.patchTimeline({ mode: 'all', playing: false });
    s.patchHeat({ display: 'bars', barStyle: style, ...heatOver });
  }, { style, heatOver });
  // The grid is built a slice a frame, then folded, then the exposure is metered.
  const t0 = Date.now();
  let r = null;
  while (Date.now() - t0 < 120_000) {
    await page.waitForTimeout(1500);
    r = await page.evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      const w = eng.renderer?.world;
      const grid = w?.front?.grid;
      if (!grid || !w.published) return null;
      const st = globalThis.__3dheat.useStore.getState();
      const ds = st.dataset;
      const h = st.heat;
      const { barLayout, hexOf, BARS_MAX, BARS_MAX_GL } = await import('/src/render/worldBars.ts');
      const hex = h.barStyle === 'hexagons';
      const gl = !('device' in eng.renderer);
      const lay = barLayout(grid, h.radius, gl ? BARS_MAX_GL : BARS_MAX, hex);
      const vals = await eng.renderer.readHeatField(1e9);
      if (!vals || vals.length < lay.nx * lay.nz) return { wait: true, n: vals?.length ?? 0, want: lay.nx * lay.nz };
      // Rows a bar holds, from the dataset, footprints as the fold takes them (a field cell's middle).
      const counts = new Float64Array(lay.nx * lay.nz);
      for (let i = 0; i < ds.count; i++) {
        const fx = (ds.px[i] - grid.minX) / grid.cell;
        const fz = (ds.pz[i] - grid.minZ) / grid.cell;
        if (!(fx >= 0 && fz >= 0 && fx < grid.nx && fz < grid.nz)) continue;
        const cx = Math.floor(fx) + 0.5;
        const cz = Math.floor(fz) + 0.5;
        let bx, bz;
        if (hex) [bx, bz] = hexOf(cx, cz, lay.k, lay.nx, lay.nz);
        else [bx, bz] = [Math.min(lay.nx - 1, Math.floor(cx / lay.k)), Math.min(lay.nz - 1, Math.floor(cz / lay.k))];
        counts[bz * lay.nx + bx]++;
      }
      const gain = eng.frameGain ?? 1;
      return {
        nx: lay.nx, nz: lay.nz, k: lay.k, cell: grid.cell, ny: grid.ny, rows: ds.count, sat: h.saturation, gain,
        log: h.barHeightScale === 'log', oneRow: eng.barsOneRow ?? 0, vals: Array.from(vals.subarray(0, lay.nx * lay.nz)), counts: Array.from(counts),
        legend: document.querySelector('.heat-legend, [data-testid=heat-legend]')?.textContent ?? null,
      };
    });
    if (r && !r.wait) break;
  }
  if (!r || r.wait) {
    console.log(`${name}: no bars (${JSON.stringify(r)})`);
    return null;
  }
  // Settled: the exposure metered after the bars came up.
  await page.waitForTimeout(3000);
  const sat = await page.evaluate(() => globalThis.__3dheat.useStore.getState().heat.saturation);
  r.sat = sat;
  if (shots) {
    await page.evaluate(() => globalThis.__3dheat_engine.frameDataset?.(false));
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(shots, `${name.replace(/[^a-z0-9]+/gi, '-')}-${webgl2 ? 'gl' : 'gpu'}.png`) });
    // From well outside, above and to the side: the whole field of bars and how tall they stand.
    await page.evaluate(() => {
      const b = globalThis.__3dheat.useStore.getState().dataset.bounds;
      const cx = (b.minX + b.maxX) / 2;
      const cz = (b.minZ + b.maxZ) / 2;
      const w = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
      globalThis.__3dheat_engine.placeCamera({ x: cx, y: b.minY + w * 0.55, z: cz + w * 0.95 }, { x: cx, y: b.minY, z: cz });
    });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(shots, `${name.replace(/[^a-z0-9]+/gi, '-')}-${webgl2 ? 'gl' : 'gpu'}-far.png`) });
    await page.waitForTimeout(5000);
    await page.screenshot({ path: join(shots, `${name.replace(/[^a-z0-9]+/gi, '-')}-${webgl2 ? 'gl' : 'gpu'}-far2.png`) });
  }
  return r;
}

const q = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))];
function report(name, r, parts) {
  if (opt('--dump', '')) writeFileSync(join(opt('--dump', ''), `${name.replace(/[^a-z0-9]+/gi, '-')}.json`), JSON.stringify({ sat: r.sat, gain: r.gain, nx: r.nx, vals: r.vals, counts: r.counts }));
  const heightOf = (v) => {
    const k = Math.abs(v / r.gain) / Math.max(r.sat, 1e-6);
    // As the shaders (worldBars.ts barHeightOf); a build without the bar of one row had the 1..8 log.
    if (!r.log) return Math.min(1, k);
    if (r.oneRow === undefined) return Math.min(1, Math.max(0, Math.log2(1 + k * 7) / 3));
    const range = r.oneRow > 0 ? Math.max(1, r.sat / r.oneRow) : 1000;
    return Math.min(1, Math.log(1 + k * range) / Math.log(1 + range));
  };
  const lit = [];
  for (let i = 0; i < r.vals.length; i++) if (Math.abs(r.vals[i]) > 0) lit.push(i);
  const hs = lit.map((i) => heightOf(r.vals[i])).sort((a, b) => a - b);
  const cs = lit.map((i) => r.counts[i]).filter((c) => c > 0).sort((a, b) => a - b);
  const hist = new Array(10).fill(0);
  for (const h of hs) hist[Math.min(9, Math.floor(h * 10))]++;
  const top = hs.filter((h) => h >= 0.999).length / Math.max(1, hs.length);
  const f = (x) => (Number.isFinite(x) ? x.toFixed(2) : String(x));
  console.log(`\n== ${name}: ${r.rows} rows, ${lit.length} bars (grid ${r.nx}x${r.nz}, ${r.k} cells of ${f(r.cell)} a bar), saturation ${f(r.sat)}${r.log ? ', log' : ''}`);
  console.log(`  rows a bar:  tallest/median ${f(cs.at(-1) / q(cs, 0.5))}  p98/median ${f(q(cs, 0.98) / q(cs, 0.5))}  p90/median ${f(q(cs, 0.9) / q(cs, 0.5))}`);
  console.log(`  heights:     tallest/median ${f(hs.at(-1) / q(hs, 0.5))}  median ${f(q(hs, 0.5))}  p10 ${f(q(hs, 0.1))}  p90 ${f(q(hs, 0.9))}  at the top ${(top * 100).toFixed(1)}%`);
  if (r.oneRow > 0) {
    // The bar of one row against the rows counted: the heat a bar's rows add, over the heat one row would.
    const ratio = lit.filter((i) => r.counts[i] >= 5).map((i) => Math.abs(r.vals[i] / r.gain) / r.oneRow / r.counts[i]).sort((a, b) => a - b);
    console.log(`  heat / (rows x one row's heat): median ${f(q(ratio, 0.5))} (p10 ${f(q(ratio, 0.1))}, p90 ${f(q(ratio, 0.9))})`);
  }
  console.log(`  height histogram (0-0.1 .. 0.9-1): ${hist.map((n) => ((n / Math.max(1, hs.length)) * 100).toFixed(0) + '%').join(' ')}`);
  if (parts) {
    for (const [label, pick] of parts) {
      const sel = lit.filter((i) => pick(i % r.nx, Math.floor(i / r.nx), r));
      const mh = sel.map((i) => heightOf(r.vals[i])).sort((a, b) => a - b);
      const mc = sel.map((i) => r.counts[i]).sort((a, b) => a - b);
      console.log(`  ${label}: median height ${f(q(mh, 0.5))}, median rows ${f(q(mc, 0.5))} (${sel.length} bars)`);
    }
  }
  return { tallestOverMedian: hs.at(-1) / q(hs, 0.5), top };
}

/** The synthetic sets: a known distribution each, over a 1200 x 1200 m square. */
async function synthetic(kind) {
  await page.evaluate((kind) => {
    let seed = 777;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const n = 600_000;
    const px = new Float32Array(n);
    const py = new Float32Array(n);
    const pz = new Float32Array(n);
    const time = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let x = (rnd() - 0.5) * 1200;
      let z = (rnd() - 0.5) * 1200;
      if (kind === 'gradient') {
        // Density rising linearly from the west edge (none) to the east edge.
        x = (Math.sqrt(rnd()) - 0.5) * 1200;
      } else if (kind === 'hotspot') {
        // A disc 100 m across 10x as dense as the rest: its share of the rows is 10 x its share of the area.
        const area = (Math.PI * 50 * 50) / (1200 * 1200);
        if (rnd() < (10 * area) / (1 + 9 * area)) {
          const a = rnd() * 2 * Math.PI;
          const r = 50 * Math.sqrt(rnd());
          x = 200 + r * Math.cos(a);
          z = 200 + r * Math.sin(a);
        }
      }
      px[i] = x;
      pz[i] = z;
      time[i] = i / 1000;
    }
    const s = globalThis.__3dheat.useStore.getState();
    s.setLevel?.(null);
    s.setDataset({
      id: `bars-${kind}`, name: `bars ${kind}`, count: n, px, py, pz,
      time, epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null,
      yaw: null, pitch: null, personId: null, teamId: null,
      personLabels: [], teamLabels: [],
      sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
      personTeam: null, personSlot: null, teamSizes: null, attrs: [], warnings: [],
      bounds: { minX: -600, minY: 0, minZ: -600, maxX: 600, maxY: 1, maxZ: 600 },
      timeRange: [0, (n - 1) / 1000], timeSorted: true,
    });
  }, kind);
  await page.waitForTimeout(1500);
}

async function loadFiles(list) {
  page.once('filechooser', (fc) => void fc.setFiles(list).catch((e) => console.log('setFiles', e.message)));
  await page.getByRole('button', { name: /^Open files/ }).first().click();
  const go = page.locator("[data-testid=load-card-go], .sidebar button.primary:text-matches(\"^Load\")").first();
  await go.waitFor({ timeout: 240_000 });
  await go.click();
  const t0 = Date.now();
  while (Date.now() - t0 < 10 * 60_000) {
    await page.waitForTimeout(1000);
    const s = await page.evaluate(() => {
      const st = globalThis.__3dheat.useStore.getState();
      return { active: st.load.active, rows: st.dataset?.count ?? 0, error: st.load.error };
    });
    if (s.error) throw new Error(s.error);
    if (!s.active && s.rows > 0) return s.rows;
  }
  throw new Error('load did not finish');
}

const summary = [];
try {
  if (files.length) {
    const rows = await loadFiles(files);
    const name = `${files.length} file(s)`;
    console.log(`loaded ${files.length} files, ${rows} rows`);
    const r = await measure(name);
    if (r) summary.push([name, report(name, r)]);
  } else {
    const half = (r) => r.nx * 0.5;
    for (const kind of ['hotspot', 'gradient', 'uniform']) {
      await synthetic(kind);
      const r = await measure(`synthetic ${kind}`);
      if (!r) continue;
      // Bar coordinates back to metres for the known parts (hexagon rows are 0.866 of a bar apart).
      const at = (bx, bz, r) => {
        const w = r.k * r.cell;
        const rowStep = style === 'hexagons' ? 0.8660254 * w : w;
        return [-600 + (bx + 0.5) * w, -600 + (bz + 0.5) * rowStep];
      };
      const parts =
        kind === 'hotspot'
          ? [
              ['hotspot (10x)', (bx, bz, r) => Math.hypot(...at(bx, bz, r).map((v) => v - 200)) < 30],
              ['background', (bx, bz, r) => Math.hypot(...at(bx, bz, r).map((v) => v - 200)) > 150 && Math.abs(at(bx, bz, r)[0]) < 500 && Math.abs(at(bx, bz, r)[1]) < 500],
            ]
          : kind === 'gradient'
            ? [
                ['west quarter', (bx, bz, r) => at(bx, bz, r)[0] < -300 && Math.abs(at(bx, bz, r)[1]) < 500],
                ['middle', (bx, bz, r) => Math.abs(at(bx, bz, r)[0]) < 75 && Math.abs(at(bx, bz, r)[1]) < 500],
                ['east quarter', (bx, bz, r) => at(bx, bz, r)[0] > 300 && at(bx, bz, r)[0] < 560 && Math.abs(at(bx, bz, r)[1]) < 500],
              ]
            : null;
      void half;
      summary.push([kind, report(`synthetic ${kind}`, r, parts)]);
    }
  }
} finally {
  await browser.close();
}
