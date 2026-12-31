/**
 * Level flicker gate: with the camera still, a level's picture does not change from frame to frame.
 *
 * Each level given is loaded the way a shared level is, the camera set at a few places over it (from its bounds:
 * low over the middle looking across, and from above at an angle), and at each one `--frames` frames are read
 * back (`captureFrame`) in two looks: the structures see-through (the default) and solid. Nothing moves, so any
 * pixel that changes by more than 24/255 between two frames is flicker: two surfaces on one depth (a floor placed
 * twice, a sheet lying in a floor) fighting, or a see-through pass whose order changes. A look fails when more
 * than `--max` (default 0.2 %) of the pixels change between any two frames.
 *
 *   node tools/probe-level-flicker.mjs [--backend=webgpu|webgl2] [--frames=12] [--max=0.002] [--cut] [--out=DIR] level.glb ...
 *
 * With `--cut` the level is judged under motion instead, whole and cut to the middle of its height: a slow orbit
 * (0.02 degrees a frame), and for the cut a slow drag of it. A pixel that jumps and comes back within three frames
 * is flicker (`sparkle.mjs`); a cut look fails with more than `--max` (then 0.5 %) over what the whole level has.
 *
 * Starts its own dev server (port 5321), or uses the one `--url=` names. Hold the GPU lock (agent-rules) while it runs. Real levels stay local:
 * give their paths, never commit them.
 */
import { chromium } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { sparkle } from './sparkle.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKEND = opt('backend', 'webgpu');
const FRAMES = Number(opt('frames', 12));
const CUT = argv.includes('--cut');
const MAX = Number(opt('max', CUT ? 0.005 : 0.002));
const OUT = resolve(opt('out', 'level-flicker-results'));
const FILES = argv.filter((a) => !a.startsWith('--'));
if (!FILES.length) {
  console.error('usage: node tools/probe-level-flicker.mjs [--backend=webgpu|webgl2] level.glb ...');
  process.exit(2);
}
mkdirSync(OUT, { recursive: true });

const byName = new Map(FILES.map((f, i) => [`${i}-${basename(f)}`, f]));
const files = createServer((q, r) => {
  const f = byName.get(decodeURIComponent(q.url.slice(1)));
  if (!f) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { 'access-control-allow-origin': '*', 'content-length': statSync(f).size });
  createReadStream(f).pipe(r);
});
await new Promise((res) => files.listen(0, '127.0.0.1', res));
const FP = files.address().port;
// `--url=` a dev server already running (its own start can take minutes while another one builds the same cache).
const GIVEN = opt('url', '');
const server = GIVEN
  ? null
  : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5321', '--strictPort', '--host', '127.0.0.1'], {
      env: { ...process.env, BROWSER: 'none' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
const BASE = GIVEN ? GIVEN.replace(/\/$/, '') : 'http://127.0.0.1:5321';
if (server)
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('no dev server')), 120000);
    server.stdout.on('data', (d) => {
      if (/Local:|ready in/i.test(String(d))) {
        clearTimeout(t);
        res();
      }
    });
  });
const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
const results = [];
let failed = false;
try {
  for (const [name] of byName) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket(/./, () => {});
    await page.goto(`${BASE}/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180000 });
    await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' });
    const got = await page.evaluate(
      async ([n, port, frames, cut, sparkleText]) => {
        const bytes = await (await fetch(`http://127.0.0.1:${port}/${encodeURIComponent(n)}`)).blob();
        const { loadSharedLevel } = await import('/src/session/sharedLevel.ts');
        await loadSharedLevel(n, [new File([bytes], n, { type: 'model/gltf-binary' })]);
        const eng = globalThis.__3dheat_engine;
        const rd = eng.renderer;
        const t0 = performance.now();
        while (performance.now() - t0 < 120000) {
          await new Promise((r) => setTimeout(r, 50));
          if (performance.now() - t0 > 300 && !rd?.uploadsPending) break;
        }
        const useStore = globalThis.__3dheat.useStore;
        const lv = useStore.getState().level;
        const b = lv?.bounds;
        if (!b) return { error: 'no level' };
        const c = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
        const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
        const raf = () => new Promise((r) => requestAnimationFrame(r));
        const views = [
          { at: [c[0] - span * 0.15, b.minY + (b.maxY - b.minY) * 0.35, c[2] - span * 0.15], look: c },
          { at: [c[0] + span * 0.35, b.maxY + span * 0.25, c[2] + span * 0.35], look: c },
        ];
        const out = [];
        if (cut) {
          const sparkle = new Function(`return (${sparkleText})`)();
          useStore.setState((s) => ({ level: s.level ? { ...s.level, structureOpacity: 1 } : s.level }));
          const tall = b.maxY - b.minY;
          const mid = b.minY + tall * 0.45;
          const band = (y) => useStore.getState().patchSlice(y === null ? { enabled: false } : { enabled: true, axis: 'y', center: y, thickness: tall * 0.3, outsideOpacity: 0, clipLevel: true, clipHeat: true, mapTop: null });
          const far = span * 0.55;
          const place = (deg, up) => {
            const a = (deg * Math.PI) / 180;
            eng.placeCamera({ x: c[0] + Math.sin(a) * far, y: mid + far * up, z: c[2] + Math.cos(a) * far }, { x: c[0], y: mid, z: c[2] });
          };
          const settle = async () => {
            for (let k = 0; k < 200 && (k < 30 || rd?.uploadsPending); k++) {
              await raf();
              await eng.captureFrame();
            }
          };
          const judge = async (move) => {
            const kept = [];
            let worst = 0;
            const series = [];
            let lit = 0;
            for (let f = 0; f < frames; f++) {
              move(f);
              await raf();
              const fr = await eng.captureFrame();
              if (!fr) return null;
              kept.push(fr.rgba.slice());
              if (kept.length > 3) kept.shift();
              if (kept.length === 3) {
                const x = sparkle(...kept);
                worst = Math.max(worst, x);
                series.push(Math.round(x * 1e4) / 1e4);
              }
              if (!f) for (let i = 0; i < fr.rgba.length; i += 4) if (fr.rgba[i] + fr.rgba[i + 1] + fr.rgba[i + 2] > 30) lit++;
            }
            return { worst, series, lit: lit / (kept[0].length / 4) };
          };
          for (const [vi, up] of [0.9, 0.35].entries()) {
            band(null);
            place(30, up);
            await settle();
            const whole = await judge((f) => place(30 + f * 0.02, up));
            band(mid);
            place(30, up);
            await settle();
            const orbit = await judge((f) => place(30 + f * 0.02, up));
            place(30, up);
            await settle();
            const drag = await judge((f) => band(mid + f * tall * 0.0005));
            if (!whole || !orbit || !drag) return { error: 'no frame read back' };
            out.push({ look: 'whole, orbit', view: vi, ...whole, over: 0 }, { look: 'cut, orbit', view: vi, ...orbit, over: orbit.worst - whole.worst }, { look: 'cut, dragged', view: vi, ...drag, over: drag.worst - whole.worst });
          }
          return { looks: out };
        }
        for (const [look, opacity] of [['see-through', 0.25], ['solid', 1], ['see-through again', 0.25]]) {
          useStore.setState((s) => ({ level: s.level ? { ...s.level, structureOpacity: opacity } : s.level }));
          for (const [vi, v] of views.entries()) {
            eng.placeCamera({ x: v.at[0], y: v.at[1], z: v.at[2] }, { x: v.look[0], y: v.look[1], z: v.look[2] });
            // Settled: the camera's move done, every upload and texture in, the frame-time governor at rest.
            // A big level is simplified after it loads (levelSimplify.ts) and handed in anew: settled once the
            // store's level has stayed the same object for 90 frames.
            const t1 = performance.now();
            let same = 0;
            let held = useStore.getState().level;
            for (let i = 0; (i < 90 || same < 90 || rd?.uploadsPending) && performance.now() - t1 < 60000; i++) {
              await raf();
              const now = useStore.getState().level;
              same = now === held ? same + 1 : 0;
              held = now;
            }
            // The engine draws on demand: a frame read back draws one. A level is uploaded, slab by slab, from the
            // first frame that draws it (the first reads showed nothing, then half of it): read frames until no
            // upload is left, so what is judged is the settled picture.
            for (let k = 0; k < 120 && (k < 4 || rd?.uploadsPending); k++) {
              await raf();
              await eng.captureFrame();
            }
            let prev = null;
            let worst = 0;
            let lit = 0;
            const series = [];
            let swaps = 0;
            for (let f = 0; f < frames; f++) {
              await raf();
              if (useStore.getState().level !== held) swaps++, (held = useStore.getState().level);
              const fr = await eng.captureFrame();
              if (!fr) return { error: 'no frame read back' };
              const px = fr.rgba;
              if (prev) {
                let changed = 0;
                for (let i = 0; i < px.length; i += 4) {
                  const d = Math.max(Math.abs(px[i] - prev[i]), Math.abs(px[i + 1] - prev[i + 1]), Math.abs(px[i + 2] - prev[i + 2]));
                  if (d > 24) changed++;
                }
                worst = Math.max(worst, changed / (px.length / 4));
                series.push(Math.round((changed / (px.length / 4)) * 1e4) / 1e4);
              } else for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 30) lit++;
              prev = px.slice();
            }
            out.push({ look, view: vi, worst, lit: lit / (prev.length / 4), series, swaps, settleMs: Math.round(performance.now() - t1) });
          }
        }
        return { looks: out };
      },
      [name, FP, FRAMES, CUT, sparkle.toString()],
    );
    await page.screenshot({ path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.png`) }).catch(() => {});
    await page.close();
    if (got.error) {
      console.log(`${name}: could not judge (${got.error})`);
      failed = true;
      continue;
    }
    for (const l of got.looks) {
      const bad = (CUT ? l.over : l.worst) > MAX;
      failed ||= bad;
      if (CUT) {
        console.log(`${name} ${l.look} view ${l.view}: ${(l.worst * 100).toFixed(3)} % of pixels jump and come back at most (${(l.lit * 100).toFixed(0)} % drawn)${bad ? '  FLICKER ' + l.series.join(' ') : ''}`);
        continue;
      }
      console.log(`${name} ${l.look} view ${l.view}: ${(l.worst * 100).toFixed(3)} % of pixels changed at most between still frames (${(l.lit * 100).toFixed(0)} % drawn, settled in ${l.settleMs} ms, ${l.swaps} level swaps while measured)${bad ? '  FLICKER ' + l.series.join(' ') : ''}`);
    }
    results.push({ name, ...got, errors });
  }
} finally {
  writeFileSync(join(OUT, `level-flicker-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await browser.close();
  files.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
