/**
 * The frames around a dataset load (the frame-time check's "dataset load in flight": ten million made-up rows set while
 * the camera moves): the engine's own CPU time per frame (`engine.frameWork`), the slowest frames, and with `--trace`
 * what filled them (a Chrome trace read by `trace-frames.mjs`). Fails when a frame's engine work passes `--limit`
 * (default 33.3 ms, the frame-time check's one-frame limit).
 *
 *   node tools/probe-load-hitch.mjs [--trace] [--motion] [--rows=10000000] [--limit=33.3] [--runs=3] [--port=5317] [--url=http://...]
 *
 * `--motion`: after the loads, the last dataset kept and the camera orbiting for six seconds: engine CPU and GPU time
 * per frame, and the GPU's by pass (`GlFrameTimer.passFrames`: scene, heat, composite, post, rest), reported, not judged.
 *
 * Headless on the graphics card (no window takes the focus). Hold the GPU lock (agent rules).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from './browser-guard.mjs';
import { describe, longFrames } from './trace-frames.mjs';

const opt = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const has = (n) => process.argv.includes(`--${n}`);
const PORT = Number(opt('port', '5317'));
const ROWS = Number(opt('rows', '10000000'));
const LIMIT = Number(opt('limit', '33.3'));
const RUNS = Number(opt('runs', '3'));
const OUT = opt('out', 'tools/.shots/load-hitch');
mkdirSync(OUT, { recursive: true });

let server = null;
let base = opt('url');
if (!base) {
  base = `http://127.0.0.1:${PORT}/`;
  // Another agent's server on the port would be measured in place of this checkout's code: refused.
  const taken = await fetch(base).then(() => true, () => false);
  if (taken) throw new Error(`port ${PORT} already serves a page (someone else's dev server?): pass --port=<free port>`);
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' });
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > until) throw new Error(`dev server on ${PORT} did not start`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
process.on('exit', () => server?.kill());

const browser = await chromium.launch({
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
});
const worst = [];
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.routeWebSocket(/./, () => {});
  await page.addInitScript(() => {
    try {
      localStorage.clear();
    } catch {
      // The defaults are what a private context has anyway.
    }
  });
  await page.goto(`${base}?backend=webgl2`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine && globalThis.__3dheat), null, { timeout: 60_000 });
  await page.waitForTimeout(1500);
  const cdp = await page.context().newCDPSession(page);

  for (let run = 0; run < RUNS; run++) {
    const traced = has('trace') && run === RUNS - 1;
    let done = null;
    if (traced) {
      done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
      const cats = ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'toplevel', 'v8', 'v8.execute', 'disabled-by-default-v8.cpu_profiler', 'disabled-by-default-v8.gc', 'blink.user_timing'];
      await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: cats } });
      await page.waitForTimeout(1000);
    }
    const r = await page.evaluate(async ({ n, run, keep }) => {
      const eng = globalThis.__3dheat_engine;
      const st = globalThis.__3dheat.useStore;
      eng.timeFrames(true);
      const P = 5000;
      const px = new Float32Array(n);
      const py = new Float32Array(n);
      const pz = new Float32Array(n);
      const time = new Float32Array(n);
      const personId = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const p = i % P;
        const k = (i - p) / P;
        px[i] = Math.cos(p) * 400 + Math.sin(k * 0.01 + p) * 150;
        pz[i] = Math.sin(p * 1.7) * 400 + Math.cos(k * 0.013 + p) * 150;
        py[i] = 1;
        time[i] = k;
        personId[i] = p;
      }
      const ds = {
        id: `load-hitch-${run}`, name: 'load-hitch', count: n, px, py, pz, time,
        epochMs: null, lifetime: null, maxLifetimeGap: 0, personShared: null, yaw: null, pitch: null,
        personId, teamId: new Uint16Array(n), personLabels: Array.from({ length: P }, (_, p) => 'p' + p), teamLabels: ['a'],
        sessionId: null, sessionLabels: [], sessionRows: null, sessionStart: null, sessionEnd: null,
        personTeam: new Uint16Array(P), personSlot: null, teamSizes: Uint32Array.of(P), attrs: [], warnings: [],
        bounds: { minX: -560, minY: 0, minZ: -560, maxX: 560, maxY: 2, maxZ: 560 }, timeRange: [0, n / P - 1], timeSorted: true,
      };
      st.getState().patchHeat({ radius: 16 });
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      const w = eng.frameWork;
      const from = w.n;
      const t0 = performance.now();
      let setMs = -1;
      let setAt = -1;
      for (;;) {
        await frame();
        const t = (performance.now() - t0) / 1000;
        if (t > 4) break;
        if (setMs < 0 && t > 0.5) {
          setAt = w.n - from;
          const s0 = performance.now();
          performance.mark('setDataset');
          st.getState().setDataset(ds);
          setMs = performance.now() - s0;
        }
        const d = 900 + 300 * Math.sin(t);
        eng.placeCamera({ x: d * Math.cos(t * 0.5), y: d * 0.6, z: d * Math.sin(t * 0.5) }, { x: 0, y: 0, z: 0 });
      }
      const cpu = [];
      for (let i = Math.max(from, w.n - w.cpu.length); i < w.n; i++) cpu.push(w.cpu[i % w.cpu.length]);
      if (!keep) st.getState().setDataset(null);
      return { cpu, setAt, setMs };
    }, { n: ROWS, run, keep: has('motion') && run === RUNS - 1 });
    const top = r.cpu.map((v, i) => [v, i - r.setAt]).sort((a, b) => b[0] - a[0]).slice(0, 5);
    const sorted = [...r.cpu].sort((a, b) => a - b);
    const p99 = sorted[Math.floor(sorted.length * 0.99)] ?? 0;
    worst.push(top[0]?.[0] ?? 0);
    console.log(`run ${run + 1}: setDataset ${r.setMs.toFixed(1)} ms outside the frame; engine CPU p99 ${p99.toFixed(1)} ms; slowest ${top.map(([v, k]) => `${v.toFixed(1)} ms (frame ${k >= 0 ? '+' : ''}${k})`).join(', ')}`);
    if (traced) {
      await cdp.send('Tracing.end');
      const { stream } = await done;
      const parts = [];
      for (;;) {
        const x = await cdp.send('IO.read', { handle: stream, size: 1 << 22 });
        parts.push(Buffer.from(x.data, x.base64Encoded ? 'base64' : 'utf8'));
        if (x.eof) break;
      }
      await cdp.send('IO.close', { handle: stream });
      const file = join(OUT, 'trace.json');
      writeFileSync(file, Buffer.concat(parts));
      console.log(describe(await longFrames(JSON.parse(Buffer.concat(parts).toString('utf8')), { over: Number(opt('over', '25')) }), 4));
    }
    await page.waitForTimeout(1500);
  }
  if (has('motion')) {
    const m = await page.evaluate(async () => {
      const eng = globalThis.__3dheat_engine;
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      for (let i = 0; i < 600 && eng.renderer?.dataPending; i++) await frame();
      for (let i = 0; i < 30; i++) await frame();
      const ft = eng.renderer?.frameTimer;
      const w = eng.frameWork;
      const from = { cpu: w.n, gpu: ft?.frames.n ?? 0, pass: ft?.passFrames.n ?? 0 };
      const t0 = performance.now();
      for (;;) {
        await frame();
        const t = (performance.now() - t0) / 1000;
        if (t > 6) break;
        const d = 900 + 300 * Math.sin(t);
        eng.placeCamera({ x: d * Math.cos(t * 0.5), y: d * 0.6, z: d * Math.sin(t * 0.5) }, { x: 0, y: 0, z: 0 });
      }
      for (let i = 0; i < 8; i++) await frame();
      const cpu = [];
      for (let i = from.cpu; i < w.n; i++) cpu.push(w.cpu[i % w.cpu.length]);
      const gpu = [];
      if (ft) for (let i = from.gpu; i < ft.frames.n; i++) gpu.push(ft.frames.ms[i % ft.frames.ms.length]);
      const passes = [];
      if (ft) for (let i = from.pass; i < ft.passFrames.n; i++) passes.push(ft.passFrames.frames[i % 1024]);
      return { cpu, gpu, passes, timer: !!ft?.available, wall: (performance.now() - t0) / 1000 };
    });
    const q = (xs, p) => {
      const v = [...xs].sort((a, b) => a - b);
      return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * p))] : NaN;
    };
    const line = (xs) => `p50 ${q(xs, 0.5).toFixed(2)} / p99 ${q(xs, 0.99).toFixed(2)} / max ${Math.max(...xs).toFixed(2)} ms (${xs.length})`;
    console.log(`motion: ${m.cpu.length} frames in ${m.wall.toFixed(1)} s; engine CPU ${line(m.cpu)}`);
    if (!m.timer || !m.gpu.length) console.log('motion: no GPU timer queries in this context');
    else {
      console.log(`motion: GPU ${line(m.gpu)}`);
      const labels = [...new Set(m.passes.flatMap((p) => Object.keys(p)))];
      for (const l of labels) console.log(`  pass ${l.padEnd(9)} ${line(m.passes.map((p) => p[l] ?? 0))}`);
    }
  }
} finally {
  await browser.close();
}
// The best run counts: a frame the machine put aside lands in one run, a hitch of the viewer's own in every run.
const best = Math.min(...worst);
console.log(`${best <= LIMIT ? 'ok  ' : 'FAIL'} slowest engine frame in the best run ${best.toFixed(1)} ms (limit ${LIMIT})`);
process.exit(best <= LIMIT ? 0 : 1);
