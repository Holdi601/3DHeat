/**
 * Placed structures look as baked ones do (docs/model-levels.md): the made-up town (tools/make-town-level.mjs) drawn
 * twice by the real page, its houses, fences, cell and door once placed (`EXT_mesh_gpu_instancing`) and once ordinary
 * nodes, from the same cameras in the same looks: the see-through shell, solid with its textures, edge lines alone,
 * faces with edges, all of it with no image or colour in the file, and with two of its parts struck in a replay. Two
 * pictures of one look differ in at most `--max-diff` percent of their pixels, or it fails. That the comparison sees
 * something is checked too: the looks must differ from one another, and a struck level from a whole one.
 *
 *   node tools/smoke-placed.mjs [--backends=webgpu,webgl2] [--port=5319] [--max-diff=1] [--out=DIR]
 *
 * Headless Edge on this machine's graphics card: hold the GPU lock (agent-rules) while it runs. Its dev server sees no
 * level or model of this machine.
 */
import { execFileSync, spawn } from 'node:child_process';
import { freemem } from 'node:os';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { townLevel } from './make-town-level.mjs';

const REPO = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const opt = (name, d) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;
const BACKENDS = opt('backends', 'webgpu,webgl2').split(',');
const PORT = Number(opt('port', 5319));
const MAX_DIFF = Number(opt('max-diff', 1));
const SCRATCH = join(REPO, 'tools', '.smoke', 'placed');
const OUT = resolve(opt('out', join(SCRATCH, 'shots')));
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 15);
const BROWSER_LIMIT_GB = Number(process.env.SMOKE_BROWSER_LIMIT_GB ?? 6);
const MARK = `--smoke-placed-${process.pid}`;

if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (SMOKE_NEED_FREE_GB)`);
  process.exit(2);
}
rmSync(SCRATCH, { recursive: true, force: true });
mkdirSync(join(SCRATCH, 'levels'), { recursive: true });
mkdirSync(OUT, { recursive: true });

/** Of the see-through and the solid looks, and what draws. */
const LOOKS = {
  shell: { structureTexture: false, structureOpacity: 0.25, showStructureFaces: true, showStructureWire: false },
  solid: { structureTexture: true, structureOpacity: 1, showStructureFaces: true, showStructureWire: false },
  edges: { structureTexture: false, structureOpacity: 0.6, showStructureFaces: false, showStructureWire: true },
  'faces and edges': { structureTexture: false, structureOpacity: 0.4, showStructureFaces: true, showStructureWire: true },
};
const CAMERAS = {
  town: [[62, 34, 62], [0, 2, 0]],
  close: [[36, 5, 14], [24, 1.5, -1]],
};
/** Struck in a replay: a wall of the cell and the door, before (whole parts taken out of the level) and after (holes). */
const hole = (part, p) => ({ t: 10, kind: 'hole', part, p, r: 0.5 });
const CHANGES = { format: 'heat3d-level-changes', rounds: [{ round: 1, changes: [hole('3000', [21.5, 1.05, 1.5]), hole('900', [30.5, -0.05, 1])] }] };
const LEVELS = ['textured', 'plain'].flatMap((look) =>
  ['placed', 'baked'].map((how) => {
    const b = townLevel({ houses: 9, trees: 6, fences: 9, size: 120, breakables: true, steps: false, plain: look === 'plain', baked: how === 'baked' });
    return { look, how, bytes: Buffer.from(b).toString('base64') };
  }),
);

/** Bytes the probe's browser holds now (its processes carry MARK on their command line); 0 where it cannot tell. */
function browserBytes() {
  if (process.platform !== 'win32') return 0;
  try {
    const ps = `(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${MARK}*' } | Measure-Object -Property PrivatePageCount -Sum).Sum`;
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
  } catch {
    return 0;
  }
}

const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
  env: { ...process.env, BROWSER: 'none', HEAT3D_LEVELS: join(SCRATCH, 'levels'), HEAT3D_FIGURE_PACK: join(SCRATCH, 'none'), HEAT3D_MODEL_PACK: join(SCRATCH, 'none') },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let log = '';
vite.stdout.on('data', (d) => (log += d));
vite.stderr.on('data', (d) => (log += d));
const BASE = `http://127.0.0.1:${PORT}/`;

let failed = 0;
const say = (ok, what) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
};
let browser = null;
let watchdog = null;

/** Percent of the pixels whose colour differs by more than 24 of 255 in a channel. */
const difference = (page, a, b) =>
  page.evaluate(
    async ([x, y]) => {
      const read = async (s) => {
        const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
        const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
        c.drawImage(i, 0, 0);
        return c.getImageData(0, 0, i.width, i.height).data;
      };
      const [p, q] = [await read(x), await read(y)];
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 24) n++;
      return (n / (p.length / 4)) * 100;
    },
    [a.toString('base64'), b.toString('base64')],
  );

try {
  for (const until = Date.now() + 180_000; ; ) {
    try {
      if ((await fetch(BASE)).ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > until || vite.exitCode !== null) throw new Error(`dev server did not start:\n${log.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  browser = await chromium.launch({
    headless: true,
    channel: 'msedge',
    args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND', MARK],
  });
  watchdog = setInterval(() => {
    const b = browserBytes();
    if (b > BROWSER_LIMIT_GB * 2 ** 30) {
      say(false, `the browser held ${(b / 2 ** 30).toFixed(1)} GB (limit ${BROWSER_LIMIT_GB} GB, SMOKE_BROWSER_LIMIT_GB): ended`);
      clearInterval(watchdog);
      browser.close().catch(() => {});
    }
  }, 5000);

  for (const backend of BACKENDS) {
    const shots = new Map();
    let compare = null;
    for (const { look, how, bytes } of LEVELS) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 750 } });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
      await page.routeWebSocket(/./, () => {});
      await page.goto(`${BASE}?backend=${backend}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
      await page.waitForFunction(() => Boolean(globalThis.__3dheat_engine?.live?.backend && globalThis.__3dheat_engine.live.backend !== 'none'), null, { timeout: 180_000 });
      const got = await page.evaluate(
        async ([name, b64]) => {
          const file = new File([await (await fetch(`data:model/gltf-binary;base64,${b64}`)).blob()], name, { type: 'model/gltf-binary' });
          const { loadSharedLevel } = await import('/src/session/sharedLevel.ts');
          await loadSharedLevel(name, [file]);
          const l = globalThis.__3dheat.useStore.getState().level;
          return { backend: globalThis.__3dheat_engine.live.backend, placed: l?.plants?.kinds.slice(l.plants.firstStructure ?? l.plants.kinds.length).length ?? 0 };
        },
        [`town-${look}-${how}.glb`, bytes],
      );
      say(got.backend === backend, `${backend}: ${look} town ${how} drawn by ${got.backend}`);
      say(how === 'placed' ? got.placed === 4 : got.placed === 0, `${backend}: ${look} town ${how} has ${got.placed} placed structure kinds`);
      // Nothing over the picture but the scene.
      await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)){visibility:hidden!important}' });
      const settle = () =>
        page.evaluate(async () => {
          const e = globalThis.__3dheat_engine;
          let quiet = 0;
          for (const until = performance.now() + 60_000; quiet < 12 && performance.now() < until; ) {
            e.invalidate(2);
            await new Promise((r) => requestAnimationFrame(r));
            quiet = e.renderer?.uploadsPending ? 0 : quiet + 1;
          }
        });
      const shoot = async (name, camera) => {
        await page.evaluate(([from, at]) => {
          const v = ([x, y, z]) => ({ x, y, z });
          globalThis.__3dheat_engine.placeCamera(v(from), v(at));
        }, CAMERAS[camera]);
        await settle();
        const png = await page.screenshot();
        const key = `${look}, ${name}, ${camera}`;
        if (!shots.has(key)) shots.set(key, {});
        shots.get(key)[how] = png;
        writeFileSync(join(OUT, `${backend}-${key.replace(/, | /g, '-')}-${how}.png`), png);
      };
      for (const [name, patch] of Object.entries(LOOKS)) {
        await page.evaluate((p) => globalThis.__3dheat.useStore.getState().patchLevel(p), patch);
        for (const camera of Object.keys(CAMERAS)) await shoot(name, camera);
      }
      // A replay struck the cell's wall and the door: the engine's own step, with these changes instead of a file's.
      for (const [when, t] of [['before the hit', 0], ['struck', 11]]) {
        await page.evaluate(
          async ([doc, at]) => {
            const { parseLevelChanges } = await import('/src/world/levelChanges.ts');
            const e = globalThis.__3dheat_engine;
            const changes = (globalThis.__struck ??= parseLevelChanges(doc, 'm'));
            e.stepDamage = function (s) {
              if (this.damage.update(s.level, changes, at, false)) this.invalidate(2);
            };
          },
          [CHANGES, t],
        );
        await page.evaluate((p) => globalThis.__3dheat.useStore.getState().patchLevel(p), LOOKS['faces and edges']);
        await settle();
        const active = await page.evaluate(() => globalThis.__3dheat_engine.damage.tiles.length);
        say(active > 0, `${backend}: ${look} town ${how}, ${when}: ${active} parts stand on their own`);
        await shoot(when, 'close');
      }
      say(!errors.length, `${backend}: ${look} town ${how} without errors${errors.length ? `: ${[...new Set(errors)].slice(0, 4).join(' | ')}` : ''}`);
      if (compare) await page.close();
      else compare = page;
    }
    for (const [key, { placed, baked }] of shots) {
      const d = await difference(compare, placed, baked);
      say(d <= MAX_DIFF, `${backend}: ${key}: ${d.toFixed(2)} % of the pixels differ`);
    }
    // The pictures say something: each look its own, and the hit seen.
    const names = [...Object.keys(LOOKS), 'struck'];
    for (let i = 1; i < names.length; i++) {
      const d = await difference(compare, shots.get(`textured, ${names[i - 1]}, close`).placed, shots.get(`textured, ${names[i]}, close`).placed);
      say(d > 0.3, `${backend}: "${names[i - 1]}" and "${names[i]}" are two pictures (${d.toFixed(2)} %)`);
    }
    await compare.close();
  }
} catch (e) {
  say(false, e instanceof Error ? e.message : String(e));
} finally {
  clearInterval(watchdog);
  await browser?.close().catch(() => {});
  vite.kill();
}
console.log(failed ? `${failed} failed; pictures in ${OUT}` : `all as baked; pictures in ${OUT}`);
process.exitCode = failed ? 1 : 0;
