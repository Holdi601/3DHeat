/**
 * The race tab's cars from a car file, timed: real laps replayed with the
 * camera chasing a car, then pulled back so the cars go through their levels
 * of detail; frame gaps (median, p99, max) and pictures of each step.
 *
 *   RACE_LAPS="a.json;b.json" CARS=forza.h3dcars node tools/probe-race-cars.mjs [url] [seconds=12]
 *
 * RACE_SHOW_ALL=1 shows every lap at once. PROBE_GPU=1 draws on the machine's GPU (headless, no window); otherwise SwiftShader. Pictures in tools/.shots
 * (SHOTS=dir for another place). Close-ups are taken as in the game and again in the laps' colours; the car atlases'
 * state (`figureSkinsState`) is printed with each step.
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:5273/?backend=webgl2';
const seconds = Number(process.argv[3] ?? 12);
const OUT = process.env.SHOTS ?? 'tools/.shots';
mkdirSync(OUT, { recursive: true });
const tag = process.env.RACE_TAG ?? 'cars';
const laps = (process.env.RACE_LAPS ?? '').split(';').filter(Boolean);
if (!laps.length || !process.env.CARS) throw new Error('RACE_LAPS and CARS are needed');

const gpu = process.env.PROBE_GPU === '1';
const browser = await chromium.launch({
  // On the GPU: Edge, whose headless WebGPU works (`?backend=webgpu`).
  ...(gpu ? { channel: 'msedge' } : {}),
  args: [
    // Frames not held to the display's rate, so the gaps are what a frame costs.
    ...(gpu ? ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    '--renderer-process-limit=2',
    '--num-raster-threads=2',
  ],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || /^car /.test(m.text())) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(url);
await page.waitForFunction(() => !!window.__3dheat_engine, null, { timeout: 240000 });
await page.getByRole('tab', { name: 'Race analysis' }).click();
await page.locator('input[type=file][accept*=json]').setInputFiles(laps);
await page.waitForTimeout(1500);
// Through the lap picker, which takes car files too (the view settings' own button may be folded away).
await page.locator('input[type=file][accept*=json]').setInputFiles(process.env.CARS);
await page.waitForTimeout(3000);

const race = () => page.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState());
const info = await page.evaluate(async () => {
  const s = (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState();
  return { laps: s.laps.map((l) => l.id), packs: s.carPacks.map((p) => `${p.game} v${p.version ?? 1}: ${p.cars.length} cars`) };
});
console.log(`laps ${info.laps.length}, car files: ${info.packs.join(', ')}`);
// RACE_SHOW_ALL=1: every lap on the track at once (past 8 laps only those that matter are shown).
if (process.env.RACE_SHOW_ALL === '1') {
  await page.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).useRaceStore.setState({ hidden: {} }));
  await page.waitForTimeout(1000);
}

async function act(fn, arg) {
  await page.evaluate(
    async ([body, a]) => {
      const st = (await window.__3dheat.modules['state/raceStore']()).useRaceStore;
      // eslint-disable-next-line no-new-func
      new Function('st', 'a', body)(st, a);
    },
    [fn, arg],
  );
}

/** Frame gaps over `ms`. */
async function measure(ms) {
  return page.evaluate(
    (ms) =>
      new Promise((resolve) => {
        const gaps = [];
        let last = performance.now();
        const end = last + ms;
        const tick = (t) => {
          gaps.push(t - last);
          last = t;
          if (t < end) requestAnimationFrame(tick);
          else {
            const s = gaps.slice(2).sort((a, b) => a - b);
            resolve({ frames: s.length, median: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1] });
          }
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

async function carState() {
  return page.evaluate(async () => {
    const e = window.__3dheat_engine;
    const b = e.raceCarBatches ?? [];
    const skins = (await window.__3dheat.modules['render/figureSkins']?.())?.figureSkinsState?.();
    return {
      batches: b.length,
      instances: b.reduce((n, x) => n + x.count, 0),
      vertices: b.reduce((n, x) => n + x.mesh.count * x.count, 0),
      textured: b.filter((x) => x.mesh.skin).length,
      busy: e.raceCars.busy,
      ...(skins ? { atlases: `${skins.ready} ready, ${skins.coming} coming, ${skins.mb} MB, ${skins.badImages} bad images` } : {}),
    };
  });
}

const fmt = (r) => `median ${r.median.toFixed(2)} ms, p99 ${r.p99.toFixed(2)} ms, max ${r.max.toFixed(2)} ms over ${r.frames} frames`;
// Chase the first lap and play.
await act("st.getState().setFollow(a); st.getState().patchReplay({ playing: true, mode: 'start', speed: 1 });", info.laps[0]);
await page.waitForTimeout(3000);
await page.screenshot({ path: `${OUT}/race-${tag}-chase.png` });
console.log('chase', JSON.stringify(await carState()));
const chase = await measure(seconds * 1000);
console.log(`chase: ${fmt(chase)}`);
// Close up, paused: the first car from four sides, a few metres off.
await act("st.getState().setFollow(null); st.getState().patchReplay({ playing: false });");
await page.waitForTimeout(500);
const views = [['rear', 0, 7], ['side', Math.PI / 2, 6], ['front', Math.PI, 7], ['quarter', -Math.PI / 4, 5], ['laps-quarter', -Math.PI / 4, 5], ['near', -Math.PI / 3, 3]];
for (const [name, angle, dist] of views) {
  // The same car in the laps' colours, then as in the game again.
  if (name === 'laps-quarter') await act("st.getState().patchView({ carLook: 'laps' });");
  if (name === 'near') await act("st.getState().patchView({ carLook: 'game' });");
  await page.evaluate(
    ([id, angle, dist]) => {
      const e = window.__3dheat_engine;
      const car = e.raceScene.frame.cars.get(id);
      const [mx, my, mz] = e.mirror;
      // Round the car from behind (angle 0) by `angle`, looking at it.
      const h = Math.atan2(Math.sin(car.heading) * mx, Math.cos(car.heading) * mz) + angle;
      const x = car.x * mx - Math.sin(h) * dist;
      const z = car.z * mz - Math.cos(h) * dist;
      e.camera.position.set(x, car.y * my + 1.6, z);
      e.camera.yaw = Math.atan2(-Math.sin(h), -Math.cos(h));
      e.camera.pitch = -0.2;
      e.camera.moved = true;
    },
    [info.laps[0], angle, dist],
  );
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${OUT}/race-${tag}-close-${name}.png`, clip: { x: 336, y: 0, width: 1264, height: 600 } });
  console.log(`close ${name}`, JSON.stringify(await carState()));
}
// Round the first car at 5 m, paused, the camera moving every frame: the finest level drawn each frame.
const orbit = await page.evaluate(
  ([id, ms]) =>
    new Promise((resolve) => {
      const e = window.__3dheat_engine;
      const gaps = [];
      let last = performance.now();
      const start = last;
      const tick = (t) => {
        gaps.push(t - last);
        last = t;
        const car = e.raceScene.frame.cars.get(id);
        const [mx, my, mz] = e.mirror;
        const h = Math.atan2(Math.sin(car.heading) * mx, Math.cos(car.heading) * mz) + (t - start) / 2000;
        e.camera.position.set(car.x * mx - Math.sin(h) * 5, car.y * my + 1.4, car.z * mz - Math.cos(h) * 5);
        e.camera.yaw = Math.atan2(-Math.sin(h), -Math.cos(h));
        e.camera.pitch = -0.2;
        e.camera.moved = true;
        if (t - start < ms) requestAnimationFrame(tick);
        else {
          const s = gaps.slice(2).sort((a, b) => a - b);
          resolve({ frames: s.length, median: s[s.length >> 1], p99: s[Math.floor(s.length * 0.99)], max: s[s.length - 1] });
        }
      };
      requestAnimationFrame(tick);
    }),
  [info.laps[0], seconds * 1000],
);
console.log('orbit', JSON.stringify(await carState()));
console.log(`orbit: ${fmt(orbit)}`);
await act("st.getState().patchReplay({ playing: true });");
// Free camera pulled back: the cars smaller on screen, through their levels.
await act('st.getState().setFollow(null);');
await page.keyboard.press('KeyF');
await page.waitForTimeout(2000);
await page.screenshot({ path: `${OUT}/race-${tag}-overview.png` });
console.log('overview', JSON.stringify(await carState()));
const overview = await measure(seconds * 1000);
console.log(`overview: ${fmt(overview)}`);
if (errors.length) console.log(`errors:\n${errors.slice(0, 10).join('\n')}`);
await browser.close();
