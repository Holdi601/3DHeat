/**
 * Pen and finger on the view (no. 40) in a real browser, without a touch screen: the browser is sent touch and pen
 * input as a screen would (Chrome's own input path, `Input.dispatchTouchEvent` / `Input.dispatchMouseEvent` with a
 * pen), on the 3D view, the Tactics board and the World map:
 *
 * - one finger moves the view; two fingers pinch;
 * - with a drawing tool in hand one finger or the pen draws and the view stays;
 * - a second finger mid-stroke leaves no stroke and moves the map;
 * - a palm resting beside the pen neither draws nor moves the map, and the pen's stroke is kept.
 *
 * Pass/fail, no judging by eye. Synthetic data only (`__3dheat.load`).
 *
 *   node tools/smoke-touch.mjs [port] [--backend webgl2|webgpu]   (default 5333; starts and stops its own dev server)
 */
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { freemem } from 'node:os';
import { chromium, guardedEnv, GUARD_ARGS } from './browser-guard.mjs';

const REPO = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const PORT = Number(args.find((a) => /^\d+$/.test(a)) ?? 5333);
const BACKEND = args.includes('--backend') ? args[args.indexOf('--backend') + 1] : 'webgl2';
const URL_ = `http://127.0.0.1:${PORT}`;
const NEED_FREE_GB = Number(process.env.SMOKE_NEED_FREE_GB ?? 8);
if (freemem() < NEED_FREE_GB * 2 ** 30) {
  console.log(`skipped: ${(freemem() / 2 ** 30).toFixed(1)} GB free, ${NEED_FREE_GB} GB needed (SMOKE_NEED_FREE_GB)`);
  process.exit(2);
}

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

// Another tool's server on the port would answer for ours, with its own build: the port must be free.
if (await fetch(URL_).catch(() => null)) {
  console.log(`FAIL port ${PORT} is taken by another server: pick a free one`);
  process.exit(1);
}
const vite = spawn(process.execPath, [join(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  cwd: REPO,
  env: guardedEnv(join(REPO, 'tools', '.smoke', 'touch')),
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let log = '';
for (const s of [vite.stdout, vite.stderr]) s.on('data', (d) => (log += d));
for (const until = Date.now() + 180_000; ;) {
  if ((await fetch(URL_).catch(() => null))?.ok) break;
  if (Date.now() > until || vite.exitCode !== null) {
    vite.kill();
    throw new Error(`dev server did not start:\n${log.slice(-2000)}`);
  }
  await new Promise((r) => setTimeout(r, 500));
}

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...GUARD_ARGS], guardGb: 6 });
try {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, hasTouch: true, locale: 'en-US' });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${URL_}/?backend=${BACKEND}`);
  await page.waitForFunction(() => !!window.__3dheat_engine && !!window.__3dheat?.load, null, { timeout: 120_000 });
  // The page is this checkout's build: its router knows the palm.
  check('the page is this build', (await (await fetch(`${URL_}/src/marks/ink.ts`)).text()).includes('palms'));
  await page.evaluate(() => window.__3dheat.load(20_000));
  await page.waitForTimeout(3000);
  const cdp = await context.newCDPSession(page);

  /** The middle and size of the 3D view's canvas, or of the World map's. */
  const canvasBox = (globe = false) =>
    page.evaluate((g) => {
      const c = g ? document.querySelector('.globe-canvas') : window.__3dheat_engine.canvas;
      const b = c.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height };
    }, globe);
  const wait = (ms = 40) => page.waitForTimeout(ms);
  /** Touches: `points` [{ id, x, y }] down now. */
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 4, radiusY: 4, force: 1 })) });
  const pen = (type, x, y) =>
    cdp.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseMoved' ? 'none' : 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: type === 'mouseMoved' ? 0 : 1,
      pointerType: 'pen',
      force: 0.5,
    });
  /** One finger from `a` by `d` in steps; `extra` (a second finger) comes after `at` steps. */
  async function drag(a, d, steps = 10, second = null) {
    const f = { id: 1, x: a.x, y: a.y };
    await touch('touchStart', [f]);
    for (let i = 1; i <= steps; i++) {
      f.x = a.x + (d.x * i) / steps;
      f.y = a.y + (d.y * i) / steps;
      const pts = [f];
      if (second && i >= second.at) {
        if (i === second.at) await touch('touchStart', [f, { id: 2, x: second.x, y: second.y }]);
        second.x -= 6;
        pts.push({ id: 2, x: second.x, y: second.y });
      }
      await touch('touchMove', pts);
      await wait(16);
    }
    await touch('touchEnd', []);
    await wait(200);
  }
  async function pinch(c, from = 60, to = 180) {
    const steps = 10;
    await touch('touchStart', [
      { id: 1, x: c.x - from, y: c.y },
      { id: 2, x: c.x + from, y: c.y },
    ]);
    for (let i = 1; i <= steps; i++) {
      const r = from + ((to - from) * i) / steps;
      await touch('touchMove', [
        { id: 1, x: c.x - r, y: c.y },
        { id: 2, x: c.x + r, y: c.y },
      ]);
      await wait(16);
    }
    await touch('touchEnd', []);
    await wait(200);
  }
  /** A pen stroke from `a` by `d`; with `palm` a finger resting at that point the whole time. */
  async function penStroke(a, d, palm = null) {
    if (palm) await touch('touchStart', [{ id: 9, ...palm }]);
    await pen('mousePressed', a.x, a.y);
    for (let i = 1; i <= 10; i++) {
      await pen('mouseMoved', a.x + (d.x * i) / 10, a.y + (d.y * i) / 10);
      if (palm) await touch('touchMove', [{ id: 9, x: palm.x - i * 4, y: palm.y + i * 3 }]);
      await wait(16);
    }
    await pen('mouseReleased', a.x + d.x, a.y + d.y);
    if (palm) await touch('touchEnd', []);
    await wait(200);
  }
  const cam = () =>
    page.evaluate(() => {
      const c = window.__3dheat_engine.camera;
      return [c.position.x, c.position.y, c.position.z, c.yaw, c.pitch, c.orthoHeight].map((v) => Math.round(v * 1e4) / 1e4);
    });
  const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-3);
  const marks = () => page.evaluate(async () => (await window.__3dheat.modules['session/marks']()).useMarks.getState().doc.strokes.length);
  const setMarkTool = (tool) => page.evaluate(async (t) => (await window.__3dheat.modules['session/marks']()).useMarks.getState().setTool(t), tool);

  // ---------------------------------------------------------------- the 3D view
  const v = await canvasBox();
  let a = await cam();
  await drag({ x: v.x - 100, y: v.y }, { x: 160, y: 40 });
  let b = await cam();
  check('3D view: one finger moves the view', !same(a, b), `${a} -> ${b}`);
  a = b;
  await pinch(v);
  b = await cam();
  check('3D view: two fingers pinch', !same(a, b), `${a} -> ${b}`);

  await setMarkTool('draw');
  await wait(200);
  let n = await marks();
  a = await cam();
  await drag({ x: v.x - 120, y: v.y + 40 }, { x: 200, y: -30 });
  b = await cam();
  let m = await marks();
  check('3D view: with a marking tool one finger draws a mark', m === n + 1, `${n} -> ${m}`);
  check('3D view: the view stays while the finger draws', same(a, b), `${a} -> ${b}`);
  n = m;
  a = b;
  await drag({ x: v.x - 120, y: v.y - 60 }, { x: 200, y: 30 }, 12, { at: 5, x: v.x + 200, y: v.y + 100 });
  b = await cam();
  m = await marks();
  check('3D view: a second finger mid-stroke leaves no mark', m === n, `${n} -> ${m}`);
  check('3D view: ... and moves the map', !same(a, b), `${a} -> ${b}`);
  n = m;
  a = b;
  await penStroke({ x: v.x - 150, y: v.y + 80 }, { x: 180, y: -20 }, { x: v.x + 250, y: v.y + 150 });
  b = await cam();
  m = await marks();
  check('3D view: the pen draws with a palm resting beside it', m === n + 1, `${n} -> ${m}`);
  check('3D view: the palm moves nothing', same(a, b), `${a} -> ${b}`);
  await setMarkTool('off');

  // ---------------------------------------------------------------- the Tactics board
  await page.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('plan'));
  await wait(1500);
  const plan = () => page.evaluate(async () => (await window.__3dheat.modules['state/planStore']()).usePlanStore.getState().plan.drawings.length);
  await page.evaluate(async () => (await window.__3dheat.modules['state/planStore']()).usePlanStore.getState().setTool('draw'));
  await wait(300);
  const tv = await canvasBox();
  n = await plan();
  a = await cam();
  await drag({ x: tv.x - 120, y: tv.y }, { x: 220, y: 30 });
  b = await cam();
  m = await plan();
  check('Tactics: one finger draws with Draw in hand', m === n + 1, `${n} -> ${m}`);
  check('Tactics: the board stays while the finger draws', same(a, b), `${a} -> ${b}`);
  n = m;
  a = b;
  await drag({ x: tv.x - 120, y: tv.y - 80 }, { x: 220, y: 30 }, 12, { at: 5, x: tv.x + 220, y: tv.y + 120 });
  b = await cam();
  m = await plan();
  check('Tactics: a second finger mid-stroke leaves no drawing', m === n, `${n} -> ${m}`);
  check('Tactics: ... and moves the map', !same(a, b), `${a} -> ${b}`);
  n = m;
  a = b;
  await penStroke({ x: tv.x - 160, y: tv.y + 90 }, { x: 200, y: -10 }, { x: tv.x + 260, y: tv.y + 160 });
  b = await cam();
  m = await plan();
  check('Tactics: the pen draws with a palm resting beside it', m === n + 1, `${n} -> ${m}`);
  check('Tactics: the palm moves nothing', same(a, b), `${a} -> ${b}`);
  a = b;
  await pinch(tv);
  b = await cam();
  check('Tactics: two fingers pinch with Draw in hand', !same(a, b), `${a} -> ${b}`);
  await page.evaluate(async () => (await window.__3dheat.modules['state/planStore']()).usePlanStore.getState().setTool('select'));

  // ---------------------------------------------------------------- the World map
  await page.evaluate(async () => (await window.__3dheat.modules['state/raceStore']()).useRaceStore.getState().setTab('globe'));
  const globe = () =>
    page.evaluate(async () => {
      const r = (await window.__3dheat.modules['globe/store']()).useGlobeStore.getState().readout;
      return r ? [r.lat, r.lon, r.range].map((x) => Math.round(x * 1e5) / 1e5) : null;
    });
  let g0 = null;
  for (let i = 0; i < 60 && !g0; i++) {
    await wait(500);
    g0 = await globe();
  }
  check('World map: it draws (a readout comes)', !!g0);
  if (g0) {
    const gv = await canvasBox(true);
    await drag({ x: gv.x - 100, y: gv.y }, { x: 180, y: 40 });
    await wait(400);
    const g1 = await globe();
    check('World map: one finger pans', !!g1 && (g1[0] !== g0[0] || g1[1] !== g0[1]), `${g0} -> ${g1}`);
    await pinch(gv);
    await wait(400);
    const g2 = await globe();
    check('World map: two fingers zoom', !!g2 && g2[2] !== g1[2], `${g1} -> ${g2}`);
    await penStroke({ x: gv.x - 80, y: gv.y + 40 }, { x: 140, y: 0 }, { x: gv.x + 260, y: gv.y + 160 });
    await wait(400);
    const g3 = await globe();
    check('World map: a palm beside the pen does not zoom', !!g3 && g3[2] === g2[2], `${g2} -> ${g3}`);
  }
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  failed++;
  console.log(`FAIL run: ${e instanceof Error ? e.stack?.slice(0, 800) : e}`);
} finally {
  await browser.close().catch(() => {});
  vite.kill();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
