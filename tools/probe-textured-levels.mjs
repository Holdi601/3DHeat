/**
 * Textured extracted levels in the real page, headless: loads each given .glb the way a shared level is loaded
 * (modelLoader + modelLevelFrom: atlas, cut-outs, colours), orbits the camera about it for a few seconds and reports
 * the load time (the model read, and until all of it is on the GPU), the longest frame while it loaded and the
 * frame gaps (median, p99, max) of the orbit, with a picture of each.
 *
 *   node tools/probe-textured-levels.mjs --out=DIR [--backend=webgpu|webgl2] [--port=5313] [--seconds=8] a.glb b.glb ...
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const OUT = resolve(opt('out', 'tools/.shots/texlevels'));
const BACKEND = opt('backend', 'webgpu');
const PORT = Number(opt('port', 5313));
const SECONDS = Number(opt('seconds', 8));
const FILES = argv.filter((a) => !a.startsWith('--'));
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
const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: [
    '--enable-unsafe-webgpu',
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-vsync',
    '--disable-frame-rate-limit',
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
  ],
});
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
    try {
      load = await page.evaluate(async ([n, port]) => {
        const bytes = await (await fetch(`http://127.0.0.1:${port}/${encodeURIComponent(n)}`)).blob();
        const t0 = performance.now();
        // Every frame gap from here until the level is all on the GPU: a load must not hold a frame.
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
        const ok = await loadSharedLevel(n, [new File([bytes], n, { type: 'model/gltf-binary' })]);
        const ms = Math.round(performance.now() - t0);
        const renderer = globalThis.__3dheat_engine.renderer;
        const tw = performance.now();
        while (performance.now() - tw < 120_000) {
          await new Promise((res) => setTimeout(res, 50));
          if (performance.now() - tw > 300 && !renderer?.uploadsPending) break;
        }
        const readyMs = Math.round(performance.now() - t0);
        watching = false;
        const lv = globalThis.__3dheat.useStore.getState().level;
        return {
          ok,
          ms,
          readyMs,
          loadFrameMax: Math.round(Math.max(0, ...gaps)),
          loadFramesOver50: gaps.filter((g) => g > 50).length,
          mb: +(bytes.size / 1e6).toFixed(1),
          tris: lv?.triangles,
          textured: !!lv?.atlas,
          bounds: lv?.bounds,
          backend: globalThis.__3dheat_engine.live.backend,
        };
      }, [name, FILE_PORT]);
      await page.waitForTimeout(4000);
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
          const t0 = performance.now();
          let last = t0;
          const tick = (now) => {
            s.push(now - last);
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
              });
            }
          };
          requestAnimationFrame(tick);
        }),
      SECONDS,
    );
    await page.screenshot({
      path: join(OUT, `${name.replace(/\.glb$/i, '')}-${BACKEND}.png`),
    });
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
  await browser.close();
  server.kill();
  files.close();
}
