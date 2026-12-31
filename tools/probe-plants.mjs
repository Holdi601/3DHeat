/**
 * Frame times of a level's plants (src/render/plants.ts) in the real page, headless Edge on this machine's graphics
 * card: a synthetic level of hills with `--trees` trees (tools/make-plants-level.mjs) and the same ground without
 * them, plus any real levels given, each loaded the way a shared level is, then two flights: low over the trees
 * (40 units up, looking ahead: near shapes all round) and a high orbit (most of the map in view, far shapes and
 * patches left out). Prints per level and flight the frame gaps' median, p99 and max and how many trees the last
 * frame drew, and fails (exit 1) when a flight's p99 is over `--max-p99` or its longest frame over `--max-frame`,
 * or when the plants level draws no trees at all.
 *
 *   node tools/probe-plants.mjs [--backend=webgpu|webgl2] [--trees=1000000] [--port=5317 | --url=URL] [--seconds=8]
 *                               [--max-p99=20] [--max-frame=50] [--out=DIR] [real.glb ...]
 *
 * Frames are unpaced (no vsync), so a gap is what a frame costs, not the display's 16.7 ms.
 * --real: the given levels alone, no made ones. After the flights two pictures from fixed places (1.3 and 3 km over the lowest ground,
 * looking to the horizon), the same in every build: a before/after of the far woods.
 *
 * --software: WebGL2 drawn by the processor, the graphics card left alone: for the pictures only.
 *
 * Hold the GPU lock (agent-rules) while it runs.
 */
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { plantsLevel } from './make-plants-level.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5317));
const SECONDS = Number(opt('seconds', 8));
const TREES = Number(opt('trees', 1_000_000));
const MAX_P99 = Number(opt('max-p99', 20));
const MAX_FRAME = Number(opt('max-frame', 50));
const OUT = resolve(opt('out', 'tools/.shots/plants'));
mkdirSync(OUT, { recursive: true });

const made = (argv.includes('--real') ? [] : [
  [`plants-${TREES}.glb`, TREES],
  ['plants-none.glb', 0],
]).map(([name, n]) => {
  const f = join(OUT, name);
  writeFileSync(f, plantsLevel(n));
  return f;
});
const FILES = [...made, ...argv.filter((a) => !a.startsWith('--'))];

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

// `--url=`: a dev server that runs already (Vite 8 allows one dev process per checkout: a second one refuses to start).
const URL_GIVEN = opt('url', '');
const BASE = URL_GIVEN ? URL_GIVEN.replace(/\/?$/, '/') : `http://127.0.0.1:${PORT}/`;
const server = URL_GIVEN
  ? null
  : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
      env: guardedEnv(OUT),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
if (server) await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (d) => {
    if (/Local:|ready in/i.test(String(d))) {
      clearTimeout(t);
      res();
    }
  });
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});

const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: ['--enable-unsafe-webgpu', ...(argv.includes('--software') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']), '--disable-gpu-vsync', '--disable-frame-rate-limit', ...GUARD_ARGS],
  guardGb: Number(opt('browser-limit-gb', 10)),
});

let failed = false;
const results = [];
try {
  for (const file of FILES) {
    const name = basename(file);
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.routeWebSocket(/./, () => {});
    await page.goto(`${BASE}?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
    const load = await page.evaluate(async ([n, port]) => {
      const bytes = await (await fetch(`http://127.0.0.1:${port}/${encodeURIComponent(n)}`)).blob();
      const t0 = performance.now();
      const gaps = [];
      let last = t0;
      let watching = true;
      const tick = (now) => {
        gaps.push(now - last);
        last = now;
        if (watching) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const { loadSharedLevel } = await import('/src/session/sharedLevel.ts');
      await loadSharedLevel(n, [new File([bytes], n, { type: 'model/gltf-binary' })]);
      const rd = globalThis.__3dheat_engine.renderer;
      const tw = performance.now();
      while (performance.now() - tw < 120_000) {
        await new Promise((res) => setTimeout(res, 50));
        if (performance.now() - tw > 300 && !rd?.uploadsPending) break;
      }
      watching = false;
      const lv = globalThis.__3dheat.useStore.getState().level;
      return {
        ms: Math.round(performance.now() - t0),
        loadFrameMax: Math.round(gaps.reduce((a, g) => Math.max(a, g), 0)),
        trees: lv?.plants?.count ?? 0,
        kinds: lv?.plants?.kinds?.length ?? 0,
        bounds: lv?.bounds,
        backend: globalThis.__3dheat_engine.live.backend,
      };
    }, [name, FILE_PORT]);
    // The start screen over the middle of the view hides nothing that matters to the timing, but the pictures want it gone.
    await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' });
    const flights = {};
    for (const flight of ['low', 'orbit']) {
      flights[flight] = await page.evaluate(
        ([seconds, how]) =>
          new Promise((done) => {
            const e = globalThis.__3dheat_engine;
            const b = globalThis.__3dheat.useStore.getState().level.bounds;
            const cx = (b.minX + b.maxX) / 2;
            const cz = (b.minZ + b.maxZ) / 2;
            const w = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
            const s = [];
            const t0 = performance.now();
            let last = t0;
            const tick = (now) => {
              s.push(now - last);
              last = now;
              const k = (now - t0) / 1000;
              if (how === 'low') {
                // Across the map 40 units over its top, turning slowly, looking ahead and a little down.
                const a = k * 0.25;
                const x = cx + Math.cos(a) * w * 0.3;
                const z = cz + Math.sin(a) * w * 0.3;
                const y = b.maxY + 40;
                e.placeCamera({ x, y, z }, { x: x - Math.sin(a) * 200, y: y - 30, z: z + Math.cos(a) * 200 });
              } else {
                const a = k * 0.6;
                const r = w * 0.45;
                e.placeCamera({ x: cx + Math.cos(a) * r, y: (b.minY + b.maxY) / 2 + r * 0.5, z: cz + Math.sin(a) * r }, { x: cx, y: (b.minY + b.maxY) / 2, z: cz });
              }
              if (now - t0 < seconds * 1000) requestAnimationFrame(tick);
              else {
                s.shift();
                s.sort((x, y) => x - y);
                const plan = e.renderer?.plants?.planner;
                done({ frames: s.length, median: +s[s.length >> 1].toFixed(2), p99: +s[Math.floor(s.length * 0.99)].toFixed(2), max: +s[s.length - 1].toFixed(2), drawnTrees: plan?.trees ?? 0, triangles: plan?.triangles ?? 0, draws: plan?.draws ?? 0 });
              }
            };
            requestAnimationFrame(tick);
          }),
        [SECONDS, flight],
      );
      await page.screenshot({ path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}-${flight}.png`) }).catch(() => {});
    }
    for (const up of [1300, 3000]) {
      await page.evaluate(async (h) => {
        const b = globalThis.__3dheat.useStore.getState().level.bounds;
        const w = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
        const [x, y, z] = [(b.minX + b.maxX) / 2 + w * 0.1, b.minY + h, (b.minZ + b.maxZ) / 2 + w * 0.1];
        globalThis.__3dheat_engine.placeCamera({ x, y, z }, { x: x - 2000, y: y - h * 0.4, z: z - 2000 });
        await new Promise((res) => setTimeout(res, 1500));
      }, up);
      await page.screenshot({ path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}-up${up}.png`) }).catch(() => {});
    }
    const r = { name, ...load, ...flights, errors: [...new Set(errors)].slice(0, 5) };
    results.push(r);
    console.log(`${name} (${load.backend}): ${load.trees.toLocaleString()} trees, ${load.kinds} kinds, loaded in ${load.ms} ms (longest frame meanwhile ${load.loadFrameMax} ms)`);
    for (const [f, x] of Object.entries(flights)) {
      const bad = x.p99 > MAX_P99 || x.max > MAX_FRAME;
      if (bad) failed = true;
      console.log(`  ${f.padEnd(5)}: median ${x.median} ms, p99 ${x.p99} ms, max ${x.max} ms over ${x.frames} frames; drew ${x.drawnTrees.toLocaleString()} trees, ${x.triangles.toLocaleString()} triangles, in ${x.draws} draws${bad ? '  FAIL' : ''}`);
    }
    if (load.trees > 0 && !flights.low.drawnTrees && !flights.orbit.drawnTrees) {
      failed = true;
      console.log('  FAIL: a level with trees drew none');
    }
    if (r.errors.length) console.log('  errors:', r.errors.join(' | '));
    await page.close();
  }
} finally {
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await browser.close();
  files.close();
  server?.kill();
}
process.exitCode = failed ? 1 : 0;
