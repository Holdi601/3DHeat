/**
 * Textured extracted levels in the real page, headless: loads each given .glb the way a shared level is loaded
 * (modelLoader + modelLevelFrom: atlas, cut-outs, colours), orbits the camera about it for a few seconds and reports
 * the load time (the model read, and until all of it is on the GPU), the longest frame while it loaded and the
 * frame gaps (median, p99, max) of the orbit, with a picture of each.
 *
 *   node tools/probe-textured-levels.mjs --out=DIR [--backend=webgpu|webgl2] [--port=5313] [--seconds=8] [--profile] [--user-data=DIR] a.glb b.glb ...
 *
 * --trace records the browser's own trace (all threads) of the load and the orbit and lists, per long frame, the
 * main thread's longest events by name.
 *
 * --profile samples the page's main thread through the load and names the functions inside its long tasks (stretches
 * of 50 ms or more without a pause), with the .cpuprofile beside the pictures.
 *
 * The frames of the few seconds after the level is all on the GPU (`settle`) are watched too (`settleFrameMax`, and
 * `settleLong`: each long one's start and length, ms after the level was all up), with the renderer's milestones in
 * the same clock (`events`: its atlas and surface atlas in place, each slab of a big level touched) and, where the
 * context times whole frames (WebGL2's timer queries), the frames whose GPU time passed 30 ms (`gpuLong`).
 *
 * --software: WebGL2 drawn by the processor (SwiftShader), the graphics card left alone: for --profile, which functions
 * a long frame's own time goes to. Its frame times mean nothing.
 *
 * --long=MS: what counts as a long frame of the load (50).
 *
 * --max-frame=MS: a guard - exits 1 when a level's longest frame while it loads or settles is past MS (a frame drop).
 *
 * --glass: after the orbit, a close look at the level's glass (`ModelLevel.structureGlass`: the pane nearest the
 * level's middle, from a few metres) with a picture, the frame gaps of a slow swing about it, and how many pixels of
 * two pictures of it held still differ (flicker); `--at=x,y,z,tx,ty,tz` puts that camera there instead (the same
 * view in a build without glass, for a before/after).
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const OUT = resolve(opt('out', 'tools/.shots/texlevels'));
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5313));
const SECONDS = Number(opt('seconds', 8));
const SOFTWARE = argv.includes('--software');
const PROFILE = argv.includes('--profile');
// --trace: a browser trace of the load, and per long frame the main thread's longest native events (what the
// profile shows only as "(program)": message decoding, GPU calls, garbage collection, layout).
const TRACE = argv.includes('--trace');
// --paced: frames at the display's rate, as a person sees them (default: unpaced, every frame as fast as it goes).
const PACED = argv.includes('--paced');
const FILES = argv.filter((a) => !a.startsWith('--'));
const AT = opt('at', '') ? opt('at', '').split(',').map(Number) : null;
const GLASS = argv.includes('--glass') || !!AT;
const SETTLE_MS = Number(opt('settle', 4000));
const MAX_FRAME = Number(opt('max-frame', 0));
// Frames of the load longer than this are listed and, with --trace, looked into.
const LONG = Number(opt('long', 50));
mkdirSync(OUT, { recursive: true });

// The levels from a file server of their own, streamed from disk. Not `page.route`: its body goes to the page
// through the DevTools protocol whole, and a level of 100 MB or more took the page down with it - which read as the
// level crashing the viewer when the viewer never saw it.
const byName = new Map(FILES.map((f) => [basename(f), f]));
const files = createServer((q, r) => {
  const f = byName.get(decodeURIComponent(q.url.slice(1)));
  if (!f) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'model/gltf-binary', 'content-length': statSync(f).size });
  createReadStream(f).pipe(r);
});
await new Promise((res) => files.listen(0, '127.0.0.1', res));
const FILE_PORT = files.address().port;

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  env: { ...process.env, BROWSER: 'none' },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (d) => {
    if (/Local:|ready in/i.test(String(d))) {
      clearTimeout(t);
      res();
    }
  });
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});

// Headless Edge: Playwright's own Chromium fails to make a WebGPU device here (dxcompiler.dll does not load).
// --user-data=DIR keeps the browser's profile (its shader caches) between runs, as a returning user's: a fresh one
// compiles the compositor's and the page's shaders on first use, 100-200 ms frames that a returning user never sees.
const USER_DATA = opt('user-data', '');
const launchOptions = {
  headless: true,
  channel: 'msedge',
  args: [
    '--enable-unsafe-webgpu',
    ...(SOFTWARE ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']),
    // Unpaced frames would fill a trace's buffer with hundreds of thousands of frames in seconds.
    ...(TRACE || PACED ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit']),
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
    '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND',
  ],
};
const context = USER_DATA ? await chromium.launchPersistentContext(resolve(USER_DATA), { ...launchOptions, viewport: { width: 1600, height: 900 } }) : null;
/** A kept profile's trace, through the page's DevTools session (`Tracing`): Playwright traces only a browser it launched. */
let traceSession = null;
const cdpTracing = {
  async startTracing(page, { categories }) {
    traceSession = await context.newCDPSession(page);
    await traceSession.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: categories, recordMode: 'recordContinuously' } });
  },
  async stopTracing() {
    const done = new Promise((r) => traceSession.once('Tracing.tracingComplete', r));
    await traceSession.send('Tracing.end');
    const { stream } = await done;
    const parts = [];
    for (;;) {
      const { data, eof, base64Encoded } = await traceSession.send('IO.read', { handle: stream, size: 8 << 20 });
      parts.push(Buffer.from(data, base64Encoded ? 'base64' : 'utf8'));
      if (eof) break;
    }
    await traceSession.send('IO.close', { handle: stream });
    return Buffer.concat(parts);
  },
};
const browser = context ? { newPage: () => context.newPage(), close: () => context.close(), ...cdpTracing } : await chromium.launch(launchOptions);
/**
 * What the page's main thread did in each long frame: `frames` are [start, end] in the page's performance.now(),
 * `mark` the page time at which it ran `__heat3dProbeMark` (a 3 ms busy loop whose samples tie the profile's clock to
 * the page's). Per frame the functions it spent its time in, self and with their callers.
 */
function longFrames(profile, frames, mark) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const label = (n) => `${n.callFrame.functionName || '(anon)'} ${basename(n.callFrame.url || '')}:${n.callFrame.lineNumber + 1}`;
  const times = [];
  let t = profile.startTime;
  for (let i = 0; i < profile.samples.length; i++) times.push((t += profile.timeDeltas[i]));
  const isMark = (id) => {
    for (let n = id; n !== undefined; n = parent.get(n)) if (byId.get(n).callFrame.functionName === '__heat3dProbeMark') return true;
    return false;
  };
  const m = profile.samples.findIndex(isMark);
  if (m < 0) return [];
  const toProfile = (now) => times[m] + (now - mark) * 1000;
  return frames.map(([from, to]) => {
    const self = new Map();
    const total = new Map();
    const a = toProfile(from);
    const b = toProfile(to);
    for (let i = 0; i < times.length; i++) {
      if (times[i] < a || times[i] > b) continue;
      const id = profile.samples[i];
      const dt = (times[i + 1] ?? times[i]) - times[i];
      const s = label(byId.get(id));
      self.set(s, (self.get(s) ?? 0) + dt);
      const seen = new Set();
      for (let n = id; n !== undefined; n = parent.get(n)) {
        const l = label(byId.get(n));
        if (seen.has(l)) continue;
        seen.add(l);
        total.set(l, (total.get(l) ?? 0) + dt);
      }
    }
    const top = (map, k) => [...map].sort((x, y) => y[1] - x[1]).slice(0, k).map(([l, us]) => `${Math.round(us / 1000)} ${l}`);
    return { atMs: Math.round(from - mark), ms: Math.round(to - from), self: top(self, 6), total: top(total, 16) };
  });
}

/**
 * The events of the page's main thread and of the GPU process's inside each long frame of a trace, longest first
 * by name (time summed over the frame). The page's clock is tied to the trace's by the `heat3d-probe-t0` mark.
 */
function traceFrames(trace, frames, mark) {
  const ev = trace.traceEvents ?? trace;
  const at = ev.find((e) => e.name === 'heat3d-probe-t0');
  if (!at) return frames.map(() => ['no mark']);
  const thread = (pid, tid) => ev.filter((e) => e.pid === pid && e.tid === tid && e.ph === 'X' && e.dur > 1000 && !/RunTask$/.test(e.name));
  const main = thread(at.pid, at.tid);
  const gpuName = ev.find((e) => e.name === 'thread_name' && e.args?.name === 'CrGpuMain');
  const gpu = gpuName ? thread(gpuName.pid, gpuName.tid) : [];
  const sum = (own, a, b) => {
    const m = new Map();
    for (const e of own) {
      const s = Math.max(a, e.ts);
      const t = Math.min(b, e.ts + e.dur);
      if (t > s) m.set(e.name, (m.get(e.name) ?? 0) + (t - s));
    }
    return [...m].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, us]) => `${Math.round(us / 1000)} ${k}`);
  };
  return frames.map(([from, to]) => {
    const a = at.ts + (from - mark) * 1000;
    const b = at.ts + (to - mark) * 1000;
    return { atMs: Math.round(from - mark), ms: Math.round(to - from), main: sum(main, a, b), gpu: sum(gpu, a, b) };
  });
}

const results = [];
try {
  for (const file of FILES) {
    const name = basename(file);
    const errors = [];
    const page = await browser.newPage({
      viewport: { width: 1600, height: 900 },
    });
    page.on('crash', () => errors.push('the page crashed'));
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 200)}`);
    });
    await page.routeWebSocket(/./, () => {});
    await page.goto(`http://127.0.0.1:${PORT}/?backend=${BACKEND}`, {
      waitUntil: 'domcontentloaded',
      timeout: 180_000,
    });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, {
      timeout: 180_000,
    });
    // A level that takes the page down is a result too: the next one still runs.
    const failed = (e) => {
      const r = {
        name,
        failed: String(e.message ?? e).split('\n')[0],
        errors: [...new Set(errors)].slice(0, 8),
      };
      console.log(JSON.stringify(r));
      results.push(r);
      return page.close().catch(() => {});
    };
    let load;
    if (TRACE)
      await browser.startTracing(page, {
        categories: ['devtools.timeline', 'blink.user_timing', 'gpu.dawn', 'disabled-by-default-v8.gc', ...(process.env.TRACE_MORE ? process.env.TRACE_MORE.split(',') : [])],
      });
    const cdp = PROFILE ? await page.context().newCDPSession(page) : null;
    if (cdp) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: Number(opt('sample', 1000)) });
      await cdp.send('Profiler.start');
    }
    try {
      load = await page.evaluate(async ([n, port, settleMs, longMs]) => {
        const bytes = await (await fetch(`http://127.0.0.1:${port}/${encodeURIComponent(n)}`)).blob();
        const t0 = performance.now();
        // The renderer's milestones (atlas, surface atlas, a slab touched) and its whole frames' GPU time where it has it.
        const events = [];
        const rd = globalThis.__3dheat_engine.renderer;
        const wrap = (k, what) => {
          const f = rd?.[k];
          if (typeof f !== 'function') return;
          rd[k] = function (...a) {
            const before = what === 'touch' ? (this.levelMeshes ?? []).filter((m) => m.touched).length : 0;
            const out = f.apply(this, a);
            if (what === 'touch') {
              const after = (this.levelMeshes ?? []).filter((m) => m.touched).length;
              if (after > before) events.push([Math.round(performance.now() - t0), `slab ${after} touched`]);
            } else events.push([Math.round(performance.now() - t0), what === 'atlas' ? (a[2] ? 'surface atlas' : 'atlas') : what]);
            return out;
          };
        };
        wrap('putAtlas', 'atlas');
        wrap('touchSlab', 'touch');
        wrap('setLevel', 'level');
        const ft = rd?.frameTimer;
        if (ft?.available) ft.enabled = true;
        const gpuLong = [];
        let gpuSeen = ft?.frames?.n ?? 0;
        globalThis.__heat3dProbeMark = function __heat3dProbeMark() {
          for (const end = performance.now() + 3; performance.now() < end; );
        };
        globalThis.__heat3dProbeMark();
        globalThis.__heat3dProbeT0 = t0;
        performance.mark('heat3d-probe-t0');
        // Every frame gap from here until the level is all on the GPU: a load must not hold a frame.
        const gaps = [];
        let last = t0;
        let watching = true;
        const long = [];
        const settle = [];
        let readyAt = Infinity;
        const tick = (now) => {
          if (now >= readyAt) settle.push([now - readyAt, now - last]);
          else {
            gaps.push(now - last);
            if (now - last > longMs) long.push([last, now]);
          }
          last = now;
          for (const fr = ft?.frames; fr && gpuSeen < fr.n; gpuSeen++) {
            const ms = fr.ms[gpuSeen % fr.ms.length];
            if (ms > 30) gpuLong.push([Math.round(now - t0), Math.round(ms)]);
          }
          if (watching) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        const { loadSharedLevel } = await import('/src/session/sharedLevel.ts');
        const ok = await loadSharedLevel(n, [new File([bytes], n, { type: 'model/gltf-binary' })]);
        const ms = Math.round(performance.now() - t0);
        const renderer = globalThis.__3dheat_engine.renderer;
        const tw = performance.now();
        while (performance.now() - tw < 120_000) {
          await new Promise((res) => setTimeout(res, 50));
          if (performance.now() - tw > 300 && !renderer?.uploadsPending) break;
        }
        const readyMs = Math.round(performance.now() - t0);
        readyAt = performance.now();
        await new Promise((res) => setTimeout(res, settleMs));
        watching = false;
        if (ft) ft.enabled = false;
        const lv = globalThis.__3dheat.useStore.getState().level;
        return {
          ok,
          ms,
          readyMs,
          loadFrameMax: Math.round(Math.max(0, ...gaps)),
          loadFramesOver50: gaps.filter((g) => g > 50).length,
          settleFrameMax: Math.round(Math.max(0, ...settle.map(([, g]) => g))),
          settleLong: settle.filter(([, g]) => g > 34).map(([at, g]) => [Math.round(at - g), Math.round(g)]),
          loadLong: long.map(([a, b]) => [Math.round(a - t0) - readyMs, Math.round(b - a)]),
          events: events.map(([at, what]) => [at - readyMs, what]),
          gpuLong: gpuLong.map(([at, ms]) => [at - readyMs, ms]),
          long,
          mb: +(bytes.size / 1e6).toFixed(1),
          tris: lv?.triangles,
          textured: !!lv?.atlas,
          bounds: lv?.bounds,
          backend: globalThis.__3dheat_engine.live.backend,
        };
      }, [name, FILE_PORT, SETTLE_MS, LONG]);
    } catch (e) {
      await failed(e);
      continue;
    }
    const timing = await page.evaluate(
      (seconds) =>
        new Promise((done) => {
          const e = globalThis.__3dheat_engine;
          const b = globalThis.__3dheat.useStore.getState().level.bounds;
          const c = {
            x: (b.minX + b.maxX) / 2,
            y: (b.minY + b.maxY) / 2,
            z: (b.minZ + b.maxZ) / 2,
          };
          const r = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) * 0.45;
          const s = [];
          const long = [];
          const t0 = performance.now();
          let last = t0;
          const tick = (now) => {
            s.push(now - last);
            if (now - last > 50) long.push([last, now]);
            last = now;
            const a = ((now - t0) / 1000) * 0.6;
            e.placeCamera(
              {
                x: c.x + Math.cos(a) * r,
                y: c.y + r * 0.5,
                z: c.z + Math.sin(a) * r,
              },
              c,
            );
            if (now - t0 < seconds * 1000) requestAnimationFrame(tick);
            else {
              s.shift();
              s.sort((x, y) => x - y);
              done({
                frames: s.length,
                median: s[s.length >> 1],
                p99: s[Math.floor(s.length * 0.99)],
                max: s[s.length - 1],
                long,
              });
            }
          };
          requestAnimationFrame(tick);
        }),
      SECONDS,
    );
    await page
      .screenshot({ path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.png`), timeout: 60_000 })
      .catch((e) => errors.push(`no picture: ${String(e.message).split('\n')[0]}`));
    if (GLASS) load.glass = await glassLook(page, name, errors);
    if (TRACE) {
      const buf = await browser.stopTracing();
      writeFileSync(join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.trace.json`), buf);
      const mark = await page.evaluate(() => globalThis.__heat3dProbeT0);
      const frames = (PROFILE ? [] : [...load.long, ...timing.long]).map((f) => f.slice());
      if (!PROFILE) {
        const named = buf.length < 0x1fffffe8 ? traceFrames(JSON.parse(String(buf)), frames, mark) : frames.map(() => ['trace too big to read here']);
        load.traced = named.slice(0, load.long.length);
        timing.traced = named.slice(load.long.length);
      }
    }
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop');
      writeFileSync(join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.cpuprofile`), JSON.stringify(profile));
      const mark = await page.evaluate(() => globalThis.__heat3dProbeT0);
      load.long = longFrames(profile, load.long, mark);
      timing.orbitLong = longFrames(profile, timing.long, mark);
    } else {
      load.long = load.long.length;
      timing.orbitLong = timing.long.length;
    }
    delete timing.long;
    if (timing.traced) timing.orbitTraced = timing.traced;
    delete timing.traced;
    const r = {
      name,
      ...load,
      ...timing,
      errors: [...new Set(errors)].slice(0, 8),
    };
    console.log(JSON.stringify(r));
    results.push(r);
    await page.close();
  }
} finally {
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await finish();
}
if (MAX_FRAME > 0) {
  const over = results.filter((r) => r.failed || Math.max(r.loadFrameMax ?? 0, r.settleFrameMax ?? 0) > MAX_FRAME);
  for (const r of over) console.log(`FAIL ${r.name}: ${r.failed ?? `longest frame ${Math.max(r.loadFrameMax, r.settleFrameMax)} ms > ${MAX_FRAME}`}`);
  process.exitCode = over.length ? 1 : 0;
}

/** The close look at the glass (see --glass at the top). */
async function glassLook(page, name, errors) {
  const view = await page.evaluate((at) => {
    const e = globalThis.__3dheat_engine;
    const lv = globalThis.__3dheat.useStore.getState().level;
    const si = lv?.structureIndices;
    const glass = Math.min(si?.length ?? 0, lv?.structureGlass ?? 0);
    if (at) {
      const v = { eye: { x: at[0], y: at[1], z: at[2] }, target: { x: at[3], y: at[4], z: at[5] } };
      e.placeCamera(v.eye, v.target);
      return { panes: glass / 3, ...v };
    }
    if (!glass) return { panes: 0 };
    const b = lv.bounds;
    const c = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
    const p = lv.vertices;
    const at3 = (i) => [p[i * 6], p[i * 6 + 1], p[i * 6 + 2]];
    let best = null;
    for (let t = si.length - glass; t + 2 < si.length; t += 3) {
      const [a, q, r] = [at3(si[t]), at3(si[t + 1]), at3(si[t + 2])];
      const m = [0, 1, 2].map((k) => (a[k] + q[k] + r[k]) / 3);
      const u = [0, 1, 2].map((k) => q[k] - a[k]);
      const w = [0, 1, 2].map((k) => r[k] - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const len = Math.hypot(...n);
      // Panes big enough to see from a few metres, and not lying flat (a roof light from above says little).
      if (len < 0.5 || Math.abs(n[1]) / len > 0.7) continue;
      const d = Math.hypot(m[0] - c[0], m[2] - c[2]);
      if (!best || d < best.d) best = { d, m, n: n.map((x) => x / len) };
    }
    if (!best) return { panes: glass / 3 };
    const { m, n } = best;
    const eye = { x: m[0] + n[0] * 7, y: m[1] + 2.5, z: m[2] + n[2] * 7 };
    const target = { x: m[0], y: m[1], z: m[2] };
    e.placeCamera(eye, target);
    return { panes: glass / 3, eye, target };
  }, AT);
  if (!view.eye) return { panes: view.panes };
  // The start screen sits over the middle of the view, where the pane is.
  await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' });
  await page.waitForTimeout(1500);
  const base = name.replace(/\.glb$/i, '');
  const shots = [];
  for (const tag of ['glass', 'glass-again']) {
    await page.waitForTimeout(400);
    const file = join(OUT, `${base}-${BACKEND}-${tag}.png`);
    await page.screenshot({ path: file, timeout: 60_000 }).catch((e) => errors.push(`no glass picture: ${String(e.message).split('\n')[0]}`));
    try {
      shots.push(readFileSync(file).toString('base64'));
    } catch {
      /* no picture, said above */
    }
  }
  const stillDiffPx =
    shots.length === 2
      ? await page.evaluate(async ([a, b]) => {
          const px = async (s) => {
            const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
            const c = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d');
            c.drawImage(bmp, 0, 0);
            return c.getImageData(0, 0, bmp.width, bmp.height).data;
          };
          const [x, y] = [await px(a), await px(b)];
          let n = 0;
          for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 24) n++;
          return n;
        }, shots)
      : null;
  const swing = await page.evaluate(
    ({ eye, target }) =>
      new Promise((done) => {
        const e = globalThis.__3dheat_engine;
        const dx = eye.x - target.x;
        const dz = eye.z - target.z;
        const r = Math.hypot(dx, dz);
        const a0 = Math.atan2(dz, dx);
        const s = [];
        const t0 = performance.now();
        let last = t0;
        const tick = (now) => {
          s.push(now - last);
          last = now;
          const a = a0 + Math.sin(((now - t0) / 1000) * 0.8) * 0.6;
          e.placeCamera({ x: target.x + Math.cos(a) * r, y: eye.y, z: target.z + Math.sin(a) * r }, target);
          if (now - t0 < 8000) requestAnimationFrame(tick);
          else {
            s.shift();
            s.sort((x, y) => x - y);
            done({ frames: s.length, median: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1] });
          }
        };
        requestAnimationFrame(tick);
      }),
    view,
  );
  const r1 = (v) => Math.round(v * 10) / 10;
  const at = [view.eye.x, view.eye.y, view.eye.z, view.target.x, view.target.y, view.target.z].map(r1).join(',');
  return { panes: view.panes, at, stillDiffPx, frames: swing.frames, median: r1(swing.median), p99: r1(swing.p99), max: r1(swing.max) };
}

async function finish() {
  await browser.close();
  server.kill();
  files.close();
}
