/**
 * The match replay's figures on a real recording (kept local), in Edge on this machine's graphics
 * card (WebGPU, or WebGL2 with --webgl): played from its middle with figures on, it says
 *
 * - boxes: units drawn as plain boxes although figures are on (FB12-M2), each frame, and which
 *   units they are (no figure for their names, or their figure still being made);
 * - detail: how far off the full (detailed) builds start - the CPU placing's threshold after the
 *   run (`figures/detail.ts` governFull, FB12-M1) and how many units are in each build;
 * - frame intervals: median, p99, max while it plays (and the camera circles).
 *
 * Fails (exit 1) when boxes are left once the figures had time to arrive, the full builds'
 * threshold stays raised past `FULL_PX_MAX` with the figures light, or p99 > 50 ms.
 *
 * `--figure-cache-mb=N`: the figure memory (`figures/meshBudget.ts`) held to N MB, so models are let go
 * while it plays: the same checks then hold under eviction, and the cache must stay within about
 * its budget (what is drawn is never let go, so a budget below the view's own models is exceeded).
 *
 *   node tools/probe-match-figures.mjs --data=<file.3dheat|parquet> [--url=http://127.0.0.1:5273/] [--webgl] [--headful] [--figure-cache-mb=N]
 */

import { chromium } from './browser-guard.mjs';
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opt = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const DATA = opt('data');
const base = opt('url') ?? 'http://127.0.0.1:5273/';
if (!DATA) {
  console.log('give --data=<a recording>');
  process.exit(2);
}
const body = readFileSync(DATA);
const name = DATA.split(/[\\/]/).pop();
const webgl = argv.includes('--webgl');

const browser = await chromium.launch({
  channel: 'msedge',
  headless: !argv.includes('--headful'),
  args: ['--enable-unsafe-webgpu', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log('  pageerror:', e.message));
await page.routeWebSocket(/./, () => {});
const cacheMb = Number(opt('figure-cache-mb')) || 0;
if (cacheMb) await page.addInitScript((mb) => localStorage.setItem('heat3d.figureCacheMB', String(mb)), cacheMb);
await page.route(`**/__matchprobe/${name}`, (r) => r.fulfill({ body, contentType: 'application/octet-stream' }));
await page.goto(base + (webgl ? '?backend=webgl2' : ''), { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
await page.waitForTimeout(1500);

const out = await page.evaluate(async (file) => {
  const h = globalThis.__3dheat;
  const e = globalThis.__3dheat_engine;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  await h.loadUrls([`/__matchprobe/${file}`]);
  const st = h.useStore;
  st.getState().setMode('team');
  st.getState().patchTeam({ figures: true, trailSeconds: 0 });
  const d = st.getState().dataset;
  const at = (f) => d.timeRange[0] + (d.timeRange[1] - d.timeRange[0]) * f;
  st.getState().seek(at(0.45));
  st.getState().patchTimeline({ mode: 'play', window: 'cumulative', playing: true, speed: 2 });
  // The figures and the pack models arrive.
  for (let i = 0; i < 900; i++) await raf();
  const fr = e.figureReplay;
  const survey = () => {
    const c = e.cursor;
    const rows = c?.cubeRows;
    const n = e.liveTracks?.length ?? 0;
    const unknown = new Map();
    const pending = new Map();
    let units = 0;
    for (let i = 0; i < n; i++) {
      const row = e.liveTracks[i].row;
      if (row < 0) continue;
      units++;
      const kind = fr.kindOf(d, row);
      const text = fr.typeText(d, row) || '(no name)';
      if (!kind) unknown.set(text, (unknown.get(text) ?? 0) + 1);
      else if (!fr.madeKinds.has(kind)) pending.set(kind, (pending.get(kind) ?? 0) + 1);
    }
    return { units, boxes: fr.restCount, unknown: [...unknown], pending: [...pending], rows: !!rows };
  };
  const levels = () => {
    const by = [0, 0, 0, 0, 0];
    for (const v of fr.detailHeld.values()) by[v & 4 ? 4 : v & 3]++;
    return { finest: by[4], full: by[0], coarse: by[1], far: by[2], tiny: by[3] };
  };
  // The frames while it plays and the camera circles the middle of the action.
  const gaps = [];
  let maxBoxes = 0;
  let last = performance.now();
  for (let i = 0; i < 900; i++) {
    await raf();
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    maxBoxes = Math.max(maxBoxes, fr.restCount);
  }
  return {
    path: e.gpuTracksParams ? 'gpu-tracks' : 'cpu',
    renderer: e.renderer?.constructor?.name ?? '?',
    rows: d.count,
    persons: d.personLabels.length,
    survey: survey(),
    maxBoxes,
    levels: levels(),
    cpuFullPx: e.cpuFullPx,
    finePx: e.finePx,
    figureVertices: e.figureVertices,
    cache: (await h.modules['figures/meshBudget']()).figureCacheState(),
    gaps,
  };
}, name);
await browser.close();

const s = [...out.gaps].sort((a, b) => a - b);
const pct = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
const stats = { median: pct(0.5), p99: pct(0.99), max: s[s.length - 1] };
console.log(`${name}: ${out.rows.toLocaleString()} rows, ${out.persons} units, ${out.renderer}, ${out.path} placing`);
console.log(`  boxes now ${out.survey.boxes} of ${out.survey.units} live units, most in a frame ${out.maxBoxes}`);
for (const [t, n] of out.survey.unknown) console.log(`    no figure: ${t} x${n}`);
for (const [k, n] of out.survey.pending) console.log(`    still being made: ${k} x${n}`);
console.log(`  builds: ${JSON.stringify(out.levels)}; full from ${out.cpuFullPx?.toFixed?.(0)} px, finest from ${out.finePx?.toFixed?.(0)} px; ${(out.figureVertices / 1e6).toFixed(2)} M vertices`);
console.log(`  frames: median ${stats.median.toFixed(1)} ms, p99 ${stats.p99.toFixed(1)} ms, max ${stats.max.toFixed(1)} ms`);
if (out.cache) console.log(`  figure memory: models ${out.cache.models.mb}/${out.cache.models.budgetMb} MB (${out.cache.models.n}, ${out.cache.models.evicted} let go), finest ${out.cache.fine.mb}/${out.cache.fine.budgetMb} MB (${out.cache.fine.evicted} let go)`);
const fails = [];
if (out.path === 'cpu' && out.survey.boxes > 0) fails.push(`${out.survey.boxes} units drawn as boxes`);
if (out.path === 'cpu' && out.cpuFullPx > 160 && out.figureVertices < 45e6 / 8) fails.push(`full builds only from ${out.cpuFullPx.toFixed(0)} px with ${(out.figureVertices / 1e6).toFixed(1)} M vertices`);
if (stats.p99 > 50) fails.push(`p99 ${stats.p99.toFixed(1)} ms`);
// Within the budget once let go (a little over is what is drawn now and cannot go: a third more is allowed).
if (cacheMb && out.cache.models.mb > out.cache.models.budgetMb * 1.34 && out.cache.models.evicted === 0) fails.push(`figure memory ${out.cache.models.mb} MB over its ${out.cache.models.budgetMb} MB budget, nothing let go`);
console.log(fails.length ? `FAIL: ${fails.join('; ')}` : 'PASS');
process.exit(fails.length ? 1 : 0);
