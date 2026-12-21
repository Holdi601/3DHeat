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
 *   node tools/probe-level-flicker.mjs [--backend=webgpu|webgl2] [--frames=12] [--max=0.002] [--out=DIR] level.glb ...
 *
 * Starts its own dev server (port 5321). Hold the GPU lock (agent-rules) while it runs. Real levels stay local:
 * give their paths, never commit them.
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKEND = opt('backend', 'webgpu');
const FRAMES = Number(opt('frames', 12));
const MAX = Number(opt('max', 0.002));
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
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5321', '--strictPort', '--host', '127.0.0.1'], {
  env: { ...process.env, BROWSER: 'none' },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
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
    await page.goto(`http://127.0.0.1:5321/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180000 });
    await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' });
    const got = await page.evaluate(
      async ([n, port, frames]) => {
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
      [name, FP, FRAMES],
    );
    await page.screenshot({ path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.png`) }).catch(() => {});
    await page.close();
    if (got.error) {
      console.log(`${name}: could not judge (${got.error})`);
      failed = true;
      continue;
    }
    for (const l of got.looks) {
      const bad = l.worst > MAX;
      failed ||= bad;
      console.log(`${name} ${l.look} view ${l.view}: ${(l.worst * 100).toFixed(3)} % of pixels changed at most between still frames (${(l.lit * 100).toFixed(0)} % drawn, settled in ${l.settleMs} ms, ${l.swaps} level swaps while measured)${bad ? '  FLICKER ' + l.series.join(' ') : ''}`);
    }
    results.push({ name, ...got, errors });
  }
} finally {
  writeFileSync(join(OUT, `level-flicker-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await browser.close();
  files.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
