/**
 * Live view under a running feed: frames, smoothness, swaps and lag, with pass/fail thresholds.
 *
 *   node tools/probe-live.mjs [--url http://127.0.0.1:5273/] [--feed http://127.0.0.1:41980]
 *                             [--units 200] [--hz 5] [--seconds 30] [--backend webgpu|webgl2] [--sw]
 *
 * Without --feed a synthetic feed (tools/live-feed.mjs) runs here. The page connects as the Live button does,
 * watches the first session, and for `--seconds` each frame is timed and read: the frame interval, the
 * playhead (it must run at the wall clock's pace, not hop), the rows drawn (a dataset swap must never leave a
 * frame with nothing), and how far the playhead runs behind the newest row. On the graphics card, headless
 * (--sw: software rendering, frame times then mean nothing and only the other checks count). Hold the GPU lock
 * (work/gpu-lock.py) around it. Exit 1 when a check fails.
 *
 * `--ui`: a production build (`vite build`, then `vite preview`), as a person uses it: "Watch a game live" pressed
 * on the start screen (the Watcher's default address, so a running Watcher or tools/live_replay.py --watch feeds
 * it), frame times from the page's soak counters (`?soak`), the lag from the Live card.
 */
import { chromium } from './browser-guard.mjs';
import { startFeed } from './live-feed.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const url = opt('url', 'http://127.0.0.1:5273/');
const backend = opt('backend', 'webgpu');
const seconds = Number(opt('seconds', 30));
const sw = argv.includes('--sw');
const ui = argv.includes('--ui');
const feed = ui ? { url: 'http://127.0.0.1:41980', stop() {}, external: true } : opt('feed', null) ? { url: opt('feed'), stop() {}, external: true } : await startFeed({ units: Number(opt('units', 200)), hz: Number(opt('hz', 5)), backlogSeconds: Number(opt('backlog', 60)) });
console.log(`feed ${feed.url}${feed.external ? '' : ' (synthetic)'}`);

// On the graphics card through the installed Edge (Playwright's own Chromium lacks the D3D12 shader compiler WebGPU needs).
const browser = await chromium.launch({
  ...(sw ? {} : { channel: opt('channel', 'msedge') }),
  args: sw
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader']
    : ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
let failed = 0;
const check = (label, pass, detail) => {
  console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${label}${detail ? ` - ${detail}` : ''}`);
  if (!pass) failed++;
};
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('  console:', m.text().slice(0, 200));
  });
  if (ui) {
    await page.goto(`${url}${url.includes('?') ? '&' : '?'}backend=${backend}&soak`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!globalThis.__heat3dSoak, null, { timeout: 60_000 });
    const t0 = Date.now();
    await page.getByTestId('start-live').or(page.getByTestId('source-live')).first().click({ timeout: 60_000 });
    await page.getByTestId('live-badge').waitFor({ timeout: 120_000 });
    const firstMs = Date.now() - t0;
    // The level, the figures and the first datasets arrive first (once): then the steady live view is measured.
    await page.waitForTimeout(Number(opt('settle', 20)) * 1000);
    await page.evaluate(() => globalThis.__heat3dSoak.health());
    const lags = [];
    for (let i = 0; i < seconds; i++) {
      await page.waitForTimeout(1000);
      const txt = await page.getByTestId('live-card').innerText();
      const m = /([\d.,]+) s/.exec(txt);
      if (m) lags.push(Number(m[1].replace(',', '.')));
    }
    const h = await page.evaluate(() => globalThis.__heat3dSoak.health());
    const card = (await page.getByTestId('live-card').innerText()).replace(/\s+/g, ' ');
    console.log(`card: ${card.slice(0, 200)}`);
    console.log(`frames ${h.frames} in ${seconds} s, p50 ${h.p50.toFixed(1)} ms, p99 ${h.p99.toFixed(1)} ms, max ${h.maxGap.toFixed(1)} ms, long tasks ${h.longTasks} (longest ${h.longestTask.toFixed(0)} ms), rows ${h.rows}, backend ${h.backend}`);
    check('the first live picture comes quickly', firstMs < 30_000, `${(firstMs / 1000).toFixed(1)} s from the button to LIVE`);
    check('still live', await page.getByTestId('live-badge').isVisible());
    check('lag stays small', lags.length > 0 && Math.max(...lags) < 5, `behind ${lags.join(', ')} s`);
    check('no page errors', h.errors.length === 0, h.errors.slice(0, 3).join(' | '));
    if (!sw) {
      check('frame p99 under 25 ms', h.p99 < 25, `${h.p99.toFixed(1)} ms`);
      check('no frame over 50 ms', h.maxGap < 50, `${h.maxGap.toFixed(1)} ms`);
    }
    if (argv.includes('--shot')) await page.screenshot({ path: opt('shot', 'live.png') });
    await browser.close();
    console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
    process.exit(failed ? 1 : 0);
  }
  await page.goto(`${url}${url.includes('?') ? '&' : '?'}backend=${backend}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__heat3dSession?.client?.engine && globalThis.__3dheat?.modules), null, { timeout: 60_000 });
  const t0 = Date.now();
  await page.evaluate(async (feedUrl) => {
    const live = await globalThis.__3dheat.modules['live/live']();
    globalThis.__live = live;
    live.connect(feedUrl);
  }, feed.url);
  await page.waitForFunction(() => {
    const s = globalThis.__live?.useLive.getState();
    return !!s?.watching && s.shownRows > 0 && globalThis.__3dheat.useStore.getState().timeline.playing;
  }, null, { timeout: 60_000 });
  const firstMs = Date.now() - t0;
  check('the first live picture comes quickly', firstMs < 15_000, `${(firstMs / 1000).toFixed(1)} s from Live to the first dataset`);
  await page.waitForTimeout(3000);
  const r = await page.evaluate(
    (ms) =>
      new Promise((done) => {
        const e = globalThis.__heat3dSession.client.engine;
        const store = globalThis.__3dheat.useStore;
        const live = globalThis.__live.useLive;
        const frames = [];
        let lastDs = store.getState().dataset;
        let swaps = 0;
        let lastAt = -1;
        const t0 = performance.now();
        const step = () => {
          const now = performance.now();
          const at = e.live.playheadAt;
          if (at && at !== lastAt) {
            lastAt = at;
            const ds = store.getState().dataset;
            if (ds !== lastDs) {
              swaps++;
              lastDs = ds;
            }
            const st = live.getState();
            // Some of the data still on its way to the GPU: the heat drawn from part of it (a swap that thins it out).
            const partial = !!e.renderer?.dataPending;
            frames.push({ at, playhead: e.live.playhead, resident: e.live.residentRows, partial, rows: ds?.count ?? 0, newest: ds?.timeRange[1] ?? 0, delay: st.delay, following: st.following, swap: swaps });
          }
          if (now - t0 < ms) requestAnimationFrame(step);
          else {
            const st = live.getState();
            done({ frames, swaps, buildMs: st.buildMs, periodMs: st.periodMs, delay: st.delay, arrivalMs: st.arrivalMs, following: st.following, shownRows: st.shownRows, feed: st.feed.length });
          }
        };
        requestAnimationFrame(step);
      }),
    seconds * 1000,
  );
  const f = r.frames;
  const dts = [];
  const hops = [];
  let empty = 0;
  let partial = 0;
  for (let i = 1; i < f.length; i++) {
    const dt = f[i].at - f[i - 1].at;
    dts.push(dt);
    // The playhead runs with the wall clock: what it moved beyond the frame's time is a hop (catching up is gentle).
    hops.push(Math.abs(f[i].playhead - f[i - 1].playhead - dt / 1000));
    if (f[i].resident === 0 || f[i].rows === 0) empty++;
    if (f[i].partial) partial++;
  }
  const q = (a, p) => {
    const s = [...a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
  };
  const behind = f.map((x) => x.newest - x.playhead);
  console.log(
    `frames ${f.length} in ${seconds} s, swaps ${r.swaps}, rows ${r.shownRows}, build ${r.buildMs.toFixed(0)} ms, period ${r.periodMs.toFixed(0)} ms, delay ${r.delay.toFixed(2)} s, arrival ${r.arrivalMs} ms`,
  );
  console.log(`frame ms p50 ${q(dts, 0.5).toFixed(1)} p99 ${q(dts, 0.99).toFixed(1)} max ${Math.max(...dts).toFixed(1)}; playhead hop p99 ${(q(hops, 0.99) * 1000).toFixed(1)} ms max ${(Math.max(...hops) * 1000).toFixed(1)} ms; behind the newest row p50 ${q(behind, 0.5).toFixed(2)} s max ${Math.max(...behind).toFixed(2)} s`);
  check('datasets keep coming', r.swaps >= Math.min(10, seconds / 3), `${r.swaps} swaps`);
  check('no frame without data drawn (no flicker on a swap)', empty === 0, `${empty} empty frames`);
  check('no frame with part of the data drawn (a swap never thins the heat out)', partial === 0, `${partial} frames`);
  check('still following the live edge', r.following);
  check('the playhead does not hop', Math.max(...hops) < 0.25, `max ${(Math.max(...hops) * 1000).toFixed(0)} ms`);
  check('the playhead stays behind the newest row (never waits at the end)', q(behind, 0.01) > 0, `p1 ${q(behind, 0.01).toFixed(3)} s`);
  check('lag stays small', q(behind, 0.5) < r.delay + 1.5, `p50 ${q(behind, 0.5).toFixed(2)} s vs delay ${r.delay.toFixed(2)} s`);
  if (!sw) {
    check('frame p99 under 25 ms', q(dts, 0.99) < 25, `${q(dts, 0.99).toFixed(1)} ms`);
    check('no frame over 50 ms', Math.max(...dts) < 50, `${Math.max(...dts).toFixed(1)} ms`);
  }
  if (argv.includes('--shot')) await page.screenshot({ path: opt('shot', 'live.png') });
} finally {
  await browser.close();
  feed.stop();
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
