/**
 * A ship's turrets on a real World of Warships recording (kept local), in Edge on this machine's graphics card:
 * played around its busiest firing, with figures on, it says
 *
 * - turret parts: how many turrets are drawn as parts of their own (`FigureMesh.parts`, `figures/mounts.ts`), and
 *   the share of them turned off the way they rest (each by its own `turret` rows);
 * - whether they turn: the share of turret parts whose yaw changed between two moments ten seconds apart;
 * - muzzle flashes: the most drawn in a frame (`gunfire` rows, at the firing turret's muzzle);
 * - frame intervals: median, p99, max while it plays.
 *
 * Fails (exit 1) when no turret is drawn as a part, fewer than a fifth are turned, none turns between the two
 * moments, no flash is drawn while it plays through the firing, or p99 > 50 ms. Screenshots of a ship followed
 * close go to `--out` (default tools/.shots/ship-turrets) for a look; nothing of the recording goes in the repo.
 *
 * With `--gputracks` the units are placed by the GPU, as in loads of thousands (`render/gpuTracks/`): there it
 * fails when no ship's turrets are looked up by their own rows, or no shot or flash is under way while it plays.
 *
 *   node tools/probe-ship-turrets.mjs --match=<recording.parquet> [--url=http://127.0.0.1:5273/] [--webgl] [--gputracks] [--out=DIR]
 *
 * The recording's `.match.json` beside it is loaded too. Needs the dev server (with the World of Warships model
 * pack in its levels folder). Hold the GPU lock (agent-rules) while it runs.
 */

import { chromium } from './browser-guard.mjs';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, d = null) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const MATCH = opt('match');
const base = opt('url', 'http://127.0.0.1:5273/');
const webgl = argv.includes('--webgl');
const gpuTracks = argv.includes('--gputracks');
const OUT = resolve(opt('out', 'tools/.shots/ship-turrets'));
/** How far behind the followed ship the camera sits (data units). */
const FOLLOW = Number(opt('follow', '60'));
if (!MATCH) {
  console.log('give --match=<recording.parquet>');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });
const files = [MATCH, MATCH.replace(/\.parquet$/i, '.match.json')].filter((f) => existsSync(f));

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.routeWebSocket(/./, () => {});
for (const f of files) {
  const body = readFileSync(f);
  await page.route(`**/__turretprobe/${basename(f)}`, (r) => r.fulfill({ body, contentType: 'application/octet-stream' }));
}
await page.goto(`${base}?gputracks=${gpuTracks ? 1 : 0}${webgl ? '&backend=webgl2' : ''}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 180_000 });
await page.waitForTimeout(1500);

const names = files.map((f) => basename(f));
const prep = await page.evaluate(async ([names, follow]) => {
  const h = globalThis.__3dheat;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  await h.loadUrls(names.map((n) => `/__turretprobe/${n}`));
  const st = h.useStore;
  st.getState().setMode('team');
  st.getState().patchTeam({ figures: true, trailSeconds: 0 });
  const d = st.getState().dataset;
  // The busiest ten seconds of gunfire, and the ship that fired most then.
  const ev = d.attrs.find((a) => a.kind === 'category' && /^event$/i.test(a.name));
  const fire = ev.categories.indexOf('gunfire');
  const times = [];
  for (let r = 0; r < d.count; r++) if (ev.data[r] === fire) times.push(r);
  times.sort((a, b) => d.time[a] - d.time[b]);
  let best = 0, at = d.timeRange[0];
  for (let i = 0, j = 0; i < times.length; i++) {
    while (d.time[times[i]] - d.time[times[j]] > 10) j++;
    if (i - j > best) {
      best = i - j;
      at = d.time[times[j]];
    }
  }
  const by = new Map();
  for (const r of times) if (d.time[r] >= at && d.time[r] <= at + 10) by.set(d.personId[r], (by.get(d.personId[r]) ?? 0) + 1);
  const ship = [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  st.getState().seek(at);
  st.getState().patchTimeline({ mode: 'play', window: 'cumulative', playing: false, speed: 1 });
  const rs = await h.modules['state/replayStore']();
  rs.useReplayStore.getState().followTo(ship);
  rs.useReplayStore.getState().setFollowDistance(follow);
  // The figures and the pack models arrive.
  for (let i = 0; i < 900; i++) await raf();
  return { at, gunfire: times.length, inWindow: best, ship, rows: d.count, persons: d.personLabels.length };
}, [names, FOLLOW]);
await page.screenshot({ path: join(OUT, 'before.png') });

const run = await page.evaluate(async (at) => {
  const h = globalThis.__3dheat;
  const e = globalThis.__3dheat_engine;
  const raf = () => new Promise((r) => requestAnimationFrame(r));
  const st = h.useStore;
  const fr = e.figureReplay;
  const RESTS = [0, Math.PI, -Math.PI, Math.PI / 2, -Math.PI / 2];
  /** Turret part instances now: their yaws by batch and slot, how many turned off a rest, the flashes. */
  const look = () => {
    const yaws = new Map();
    let parts = 0, turned = 0, flashes = 0;
    for (const b of fr.batches.list) {
      for (let i = 0; i < b.count; i++) {
        const o = i * 16;
        if (Math.abs(b.data[o + 12] - 1) < 1e-3 && Math.abs(b.data[o + 13] - 0.9) < 1e-3 && Math.abs(b.data[o + 14] - 0.55) < 1e-3) flashes++;
      }
      if (b.verts === undefined || b.first === 0) continue;
      for (let i = 0; i < b.count; i++) {
        const y = b.data[i * 16 + 11];
        parts++;
        if (!RESTS.some((r) => Math.abs(y - r) < 1e-3)) turned++;
        yaws.set(`${b.mesh.id}:${b.first}:${i}`, y);
      }
    }
    return { yaws, parts, turned, flashes };
  };
  // Once through first, so the models of what plays (their finest builds near the camera) are here; then measured.
  st.getState().patchTimeline({ playing: true, speed: 1 });
  for (const t1 = performance.now(); performance.now() - t1 < 10_000; ) await raf();
  st.getState().patchTimeline({ playing: false });
  st.getState().seek(at);
  for (let i = 0; i < 120; i++) await raf();
  st.getState().patchTimeline({ playing: true, speed: 1 });
  const gaps = [];
  let last = performance.now();
  let maxFlashes = 0, maxParts = 0, maxTurned = 0;
  // Placed by the GPU: the ships whose turrets have rows of their own (`FLAG_GUNS`), the events that may be under way.
  let ships = 0, eventsNow = 0;
  // Each turret part against itself half a second before (the same mesh, part and place in its batch).
  let both = 0, moved = 0, prev = null, frames = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < 10_000) {
    await raf();
    const now = performance.now();
    gaps.push(now - last);
    last = now;
    const gs = e.gpuTracksParams?.store;
    if (gs) {
      if (!ships && gs.guns) for (let i = 0; i < gs.tracks; i++) if (gs.trackData[i * 16 + 5] & 64) ships++;
      const ev = gs.events;
      if (ev) {
        const at = (t) => Math.max(0, Math.min(ev.starts.length - 1, Math.floor((t - ev.from) / ev.step)));
        const t = e.gpuTracksParams.t;
        eventsNow = Math.max(eventsNow, ev.starts[at(t) + 1] - ev.starts[at(t - ev.longest)]);
      }
    }
    const l = look();
    maxFlashes = Math.max(maxFlashes, l.flashes);
    if (l.parts > maxParts) {
      maxParts = l.parts;
      maxTurned = l.turned;
    }
    if (++frames % 30 === 0) {
      if (prev) {
        for (const [k, y] of prev) {
          const z = l.yaws.get(k);
          if (z === undefined) continue;
          both++;
          if (Math.abs(z - y) > 0.01) moved++;
        }
      }
      prev = l.yaws;
    }
  }
  st.getState().patchTimeline({ playing: false });
  return {
    path: e.gpuTracksParams ? 'gpu-tracks' : 'cpu',
    renderer: e.renderer?.constructor?.name ?? '?',
    parts: maxParts,
    turned: maxTurned,
    both,
    moved,
    maxFlashes,
    ships,
    eventsNow,
    now: st.getState().timeline?.time ?? null,
    gaps,
    steps: (globalThis.__heat3dSlices?.long ?? []).slice(-3).map((x) => `${x.ms.toFixed(0)} ms ${String(x.at).split('\n')[0].slice(0, 80)}`).join('; ') || 'none long',
  };
}, prep.at);
await page.screenshot({ path: join(OUT, 'after.png') });
await browser.close();

const s = [...run.gaps].sort((a, b) => a - b);
const pct = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
const stats = { median: pct(0.5), p99: pct(0.99), max: s[s.length - 1] };
console.log(`${basename(MATCH)}: ${prep.rows.toLocaleString()} rows, ${prep.persons} units, ${run.renderer}, ${run.path} placing`);
console.log(`  gunfire rows ${prep.gunfire}, busiest 10 s from ${prep.at.toFixed(1)} s with ${prep.inWindow}, following unit ${prep.ship}`);
console.log(`  turret parts drawn ${run.parts}, turned off their rest ${run.turned}; turned on within half a second: ${run.moved} of ${run.both} looks`);
console.log(`  muzzle flashes in a frame, most: ${run.maxFlashes}`);
if (run.path !== 'cpu') console.log(`  ships whose turrets each read their own rows on the GPU: ${run.ships}; shots, flashes and bursts under way, most: ${run.eventsNow}`);
console.log(`  frames: median ${stats.median.toFixed(1)} ms, p99 ${stats.p99.toFixed(1)} ms, max ${stats.max.toFixed(1)} ms`);
// Where in the 10 s the longest frames were, and the longest steps of the page's own sliced work (`data/slices.ts`).
let into = 0;
const worst = run.gaps.map((ms) => ({ ms, at: (into += ms) / 1000 })).sort((a, b) => b.ms - a.ms).slice(0, 5);
console.log(`  longest: ${worst.map((w) => `${w.ms.toFixed(0)} ms at ${w.at.toFixed(1)} s`).join(', ')}; sliced steps: ${run.steps}`);
for (const m of errors.slice(0, 5)) console.log(`  pageerror: ${m}`);
const fails = [];
if (run.path === 'cpu') {
  if (run.parts === 0) fails.push('no turret drawn as a part');
  else if (run.turned < run.parts / 5) fails.push(`only ${run.turned} of ${run.parts} turrets turned`);
  if (run.both === 0 || run.moved === 0) fails.push('no turret turned while it played');
  if (run.maxFlashes === 0) fails.push('no muzzle flash');
}
if (gpuTracks !== (run.path !== 'cpu')) fails.push(`placed by ${run.path}`);
if (run.path !== 'cpu') {
  if (!run.ships) fails.push('no ship with turrets of its own rows');
  if (!run.eventsNow) fails.push('no shot or flash under way');
}
if (stats.p99 > 50) fails.push(`p99 ${stats.p99.toFixed(1)} ms`);
if (errors.length) fails.push(`${errors.length} page errors`);
console.log(fails.length ? `FAIL: ${fails.join('; ')}` : 'PASS');
process.exit(fails.length ? 1 : 0);
