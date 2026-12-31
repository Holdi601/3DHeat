/**
 * Two files of the same level side by side in the real page: how their detail steps look and what they cost. The spot
 * where most placed objects of the second file stand is looked at from near (20 m), middle (120 m), far (450 m)
 * and above (1.5 km), the same places for both files, then the camera goes from far to near in small steps with a picture each: where two
 * pictures in a row differ much more than their neighbours do, a shape popped. Last a flight along the same way, timed.
 *
 *   node tools/compare-level-steps.mjs --out=DIR [--backend=webgpu|webgl2] [--port=5318] [--no-time] [--software] installed.glb new.glb
 *
 * Hold the GPU lock (agent-rules) while it runs; not with --software (WebGL2 drawn by the processor: the pictures only).
 */
import { spawn } from 'node:child_process';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { chromium, GUARD_ARGS, guardedEnv } from './browser-guard.mjs';

const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const SOFTWARE = argv.includes('--software');
const BACKEND = SOFTWARE ? 'webgl2' : opt('backend', 'webgpu');
const PORT = Number(opt('port', 5318));
const OUT = resolve(opt('out', 'tools/.shots/level-steps'));
const TIMED = !SOFTWARE && !argv.includes('--no-time');
const [OLD, NEW] = argv.filter((a) => !a.startsWith('--'));
mkdirSync(OUT, { recursive: true });

const FILES = { installed: OLD, new: NEW };
const files = createServer((q, r) => {
  const f = FILES[q.url.slice(1)];
  if (!f) return r.writeHead(404).end();
  r.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'model/gltf-binary', 'content-length': statSync(f).size });
  createReadStream(f).pipe(r);
});
await new Promise((res) => files.listen(0, '127.0.0.1', res));
const FILE_PORT = files.address().port;
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { env: guardedEnv(OUT), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('dev server did not start')), 120_000);
  server.stdout.on('data', (d) => /Local:|ready in/i.test(String(d)) && (clearTimeout(t), res()));
  server.on('exit', (c) => rej(new Error(`dev server exited ${c}`)));
});
const browser = await chromium.launch({
  headless: true,
  channel: 'msedge',
  args: ['--enable-unsafe-webgpu', ...(SOFTWARE ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist']), '--disable-gpu-vsync', '--disable-frame-rate-limit', ...GUARD_ARGS],
});
const results = {};
let spot = null;
try {
  for (const which of ['new', 'installed']) {
    const page = await browser.newPage({ viewport: SOFTWARE ? { width: 1120, height: 630 } : { width: 1600, height: 900 } });
    // The processor draws a frame in seconds while the PC has other work.
    if (SOFTWARE) page.setDefaultTimeout(300_000);
    await page.routeWebSocket(/./, () => {});
    await page.goto(`http://127.0.0.1:${PORT}/?backend=${BACKEND}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
    const info = await page.evaluate(async ([w, n, port]) => {
      const blob = await (await fetch(`http://127.0.0.1:${port}/${w}`)).blob();
      const { loadSharedLevel } = await import('/src/session/sharedLevel.ts');
      const t0 = performance.now();
      await loadSharedLevel(n, [new File([blob], n, { type: 'model/gltf-binary' })]);
      while (performance.now() - t0 < 120_000) {
        await new Promise((res) => setTimeout(res, 200));
        if (performance.now() - t0 > 3000 && !globalThis.__3dheat_engine.renderer?.uploadsPending) break;
      }
      const lv = globalThis.__3dheat.useStore.getState().level;
      const p = lv.plants;
      // Where most placed things stand: the fullest 40 m square, at their middle height.
      let best = null;
      if (p) {
        const at = new Map();
        for (let i = 0; i < p.count; i++) {
          const [x, y, z] = [p.instances[i * 12 + 3], p.instances[i * 12 + 7], p.instances[i * 12 + 11]];
          const k = `${Math.floor(x / 40)},${Math.floor(z / 40)}`;
          const c = at.get(k) ?? at.set(k, { n: 0, x: 0, y: 0, z: 0 }).get(k);
          c.n++;
          c.x += x;
          c.y += y;
          c.z += z;
        }
        const m = [...at.values()].sort((a, b) => b.n - a.n)[0];
        best = [m.x / m.n, m.y / m.n, m.z / m.n];
      }
      return { loadMs: Math.round(performance.now() - t0), kinds: p?.kinds.length ?? 0, placed: p?.count ?? 0, own: p?.kinds.filter((k) => !k.madeLods && k.lods.length > 1).length ?? 0, melted: ((lv.indices?.length ?? 0) + (lv.structureIndices?.length ?? 0)) / 3, best };
    }, [which, basename(FILES[which]), FILE_PORT]);
    spot ??= info.best;
    delete info.best;
    await page.addStyleTag({ content: '[data-testid="start-screen"]{display:none!important}' });
    // The picture area alone, without the panels.
    const box = await page.locator('canvas').first().boundingBox();
    // Of the page, not of the element: that waits for two frames alike, which the processor may take minutes for.
    const view = { screenshot: (o) => page.screenshot({ clip: box, animations: 'allow', ...o }) };
    const look = (d) =>
      page.evaluate(async ([c, dist]) => {
        const s = Math.max(0.35, 0.9 - dist / 900);
        globalThis.__3dheat_engine.placeCamera({ x: c[0] + dist * 0.72, y: c[1] + Math.max(6, dist * s * 0.6), z: c[2] + dist * 0.69 }, { x: c[0], y: c[1], z: c[2] });
        for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));
        const q = globalThis.__3dheat_engine.renderer.plants?.planner;
        return { triangles: q?.triangles ?? 0, draws: q?.draws ?? 0 };
      }, [spot, d]);
    const views = {};
    for (const [name, d] of [['near', 20], ['middle', 120], ['far', 450]]) {
      await look(d);
      await page.waitForTimeout(900);
      views[name] = await look(d);
      await view.screenshot({ path: join(OUT, `${name}-${which}.png`) });
    }
    // The ground from above, 1.5 km up.
    await page.evaluate(async (c) => {
      globalThis.__3dheat_engine.placeCamera({ x: c[0], y: c[1] + 1500, z: c[2] + 100 }, { x: c[0], y: c[1], z: c[2] });
      for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r));
    }, spot);
    await page.waitForTimeout(900);
    await view.screenshot({ path: join(OUT, `above-${which}.png`) });
    // Pictures 2 % nearer each time; compared small, in the page.
    const shots = [];
    for (let d = SOFTWARE ? 0 : 450; d > 20; d *= 0.98) {
      await look(d);
      shots.push([d, (await view.screenshot({ type: 'jpeg', quality: 90 })).toString('base64')]);
    }
    const steps = await page.evaluate(async (list) => {
      const read = async (b) => {
        const m = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b}`)).blob());
        const c = new OffscreenCanvas(400, 225).getContext('2d');
        c.drawImage(m, 0, 0, 400, 225);
        return c.getImageData(0, 0, 400, 225).data;
      };
      const out = [];
      let was = null;
      for (const [d, b] of list) {
        const now = await read(b);
        if (was) {
          let sum = 0;
          for (let i = 0; i < now.length; i++) sum += Math.abs(now[i] - was[i]);
          out.push([Math.round(d), +(sum / (now.length * 0.75)).toFixed(3)]);
        }
        was = now;
      }
      return out;
    }, shots);
    const pops = steps.filter(([, v], i) => {
      const near = steps.slice(Math.max(0, i - 4), i + 5).map((s) => s[1]).sort((a, b) => a - b);
      return v > near[near.length >> 1] * 1.5 + 0.15;
    });
    let flight = null;
    if (TIMED)
      flight = await page.evaluate(
        (c) =>
          new Promise((done) => {
            const s = [];
            const t0 = performance.now();
            let last = t0;
            let most = 0;
            const tick = (now) => {
              s.push(now - last);
              last = now;
              const k = (now - t0) / 8000;
              const dist = 450 - 430 * Math.min(1, k);
              const f = Math.max(0.35, 0.9 - dist / 900);
              globalThis.__3dheat_engine.placeCamera({ x: c[0] + dist * 0.72, y: c[1] + Math.max(6, dist * f * 0.6), z: c[2] + dist * 0.69 }, { x: c[0], y: c[1], z: c[2] });
              most = Math.max(most, globalThis.__3dheat_engine.renderer.plants?.planner?.triangles ?? 0);
              if (k < 1) return void requestAnimationFrame(tick);
              s.shift();
              s.sort((a, b) => a - b);
              done({ frames: s.length, median: +s[s.length >> 1].toFixed(2), p99: +s[Math.floor(s.length * 0.99)].toFixed(2), max: +s[s.length - 1].toFixed(2), mostTriangles: most });
            };
            requestAnimationFrame(tick);
          }),
        spot,
      );
    results[which] = { mb: Math.round(statSync(FILES[which]).size / 1e6), ...info, views, meanStep: +(steps.reduce((a, s) => a + s[1], 0) / Math.max(1, steps.length)).toFixed(3), pops, flight };
    console.log(which, JSON.stringify(results[which]));
    await page.close();
  }
} finally {
  writeFileSync(join(OUT, `results-${BACKEND}.json`), JSON.stringify(results, null, 1));
  await browser.close();
  files.close();
  server.kill();
}
