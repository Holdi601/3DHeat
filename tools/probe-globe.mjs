/**
 * Does the globe work for a first-time user, and does it keep its frames?
 *
 *   node tools/probe-globe.mjs [url] [outDir]
 *   PROBE_CHANNEL=msedge node tools/probe-globe.mjs ...   (Edge = the desktop app's WebView2 engine)
 *
 * Against a running dev server (default http://127.0.0.1:5273/). Opens the
 * Globe tab, waits for the earth, types a place (MGRS), loads a synthetic file
 * of coordinates as heat, then flies a scripted path - space to a city, a
 * tilted turn at street level, a pan - and measures every drawn frame. Tiles
 * stream from the public servers as for a user (docs/globe.md).
 *
 * Pass/fail (exit 1 on fail):
 *   - the globe draws, tiles arrive, the place is reached, the heat shows;
 *   - the tab row marks exactly one tab, the World map one, also after a switch by keys;
 *   - tilting by the real mouse and keys (right drag, Shift+drag, Shift+W,
 *     the 3D button) works at street, city and region height, and a tilt is
 *     not lost by zooming out to space and back (user 2026-12-20: "stuck top-down");
 *   - during the motion: frame work p99 under 12 ms and max under 40 ms (the
 *     globe's own CPU time per frame: tile choice, uploads, draw calls), and
 *     the time between frames p99 under 40 ms (allows the odd late vsync of a
 *     headless browser, never a stall) - once for the flight with the stored
 *     look, once tilted at street level with 3D buildings at High detail.
 * Screenshots go to outDir (default H:/temp/globe) for a human look.
 *
 * Hold E:/projects/3DHeat-Data/work/gpu-bench.lock while it runs (agent rules).
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:5273/';
const out = process.argv[3] ?? 'H:/temp/globe';
mkdirSync(out, { recursive: true });

const LIMITS = { workP99: 12, workMax: 40, gapP99: 40 };
const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

/** A synthetic heat file: three clusters round Paris, random but seeded. */
function syntheticCsv() {
  let s = 1;
  const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  const rows = ['lat,lon,weight'];
  const centres = [
    [48.8584, 2.2945],
    [48.8606, 2.3376],
    [48.853, 2.3499],
  ];
  for (let i = 0; i < 60_000; i++) {
    const [la, lo] = centres[i % 3];
    const r = Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * 0.004;
    const a = rnd() * Math.PI * 2;
    rows.push(`${(la + Math.sin(a) * r).toFixed(6)},${(lo + Math.cos(a) * r * 1.5).toFixed(6)},1`);
  }
  return rows.join('\n');
}

const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN;
};

// PROBE_CHANNEL=msedge runs it in Edge, the engine of the desktop app's web view (WebView2).
const browser = await chromium.launch({
  headless: true,
  channel: process.env.PROBE_CHANNEL || undefined,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.routeWebSocket(/./, () => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-usage="ws:globe"]', { timeout: 60_000 });
  // Past a first-run welcome, if any.
  await page.keyboard.press('Escape').catch(() => undefined);
  // The way the user met two marked tabs: a click on one, then the World map by its key.
  await page.click('[data-usage="ws:heat"]');
  await page.keyboard.press('Control+Shift+6');
  await page.waitForFunction(() => !!globalThis.__globeCamera, null, { timeout: 30_000 });
  const tabs = await page.evaluate(() => {
    const bs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')];
    const looksOn = (b) => b.classList.contains('on') || (b.matches(':focus-visible') && getComputedStyle(b).boxShadow !== 'none');
    return { on: bs.filter(looksOn).map((b) => b.textContent.trim()), selected: bs.filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.textContent.trim()) };
  });
  check(tabs.on.length === 1 && tabs.selected.length === 1 && tabs.on[0] === tabs.selected[0] && /World map/.test(tabs.on[0]), `exactly one tab marked, the World map (${JSON.stringify(tabs)})`);
  const settle = async (ms = 45_000) => {
    const t0 = Date.now();
    await page.waitForTimeout(500);
    while (Date.now() - t0 < ms) {
      if (await page.evaluate(() => globalThis.__globeCamera.idle())) return true;
      await page.waitForTimeout(400);
    }
    return false;
  };
  check(await settle(), 'the earth loads from space');
  await page.screenshot({ path: join(out, '1-space.png') });
  check(await page.locator('.globe-tilt').isVisible(), 'the tilt control is on the view');

  // Tilting by the real mouse and keys, at every height where 3D shows.
  const canvas = page.locator('.globe-canvas');
  const cb = await canvas.boundingBox();
  const mid = { x: cb.x + cb.width / 2, y: cb.y + cb.height / 2 };
  const tiltDeg = async () => (await page.evaluate(() => globalThis.__globeCamera.get().tilt)) * (180 / Math.PI);
  const shownDeg = async () => page.evaluate(() => globalThis.__globeCamera.shownTilt());
  const at = (range) => page.evaluate((r) => globalThis.__globeCamera.set({ lat: 48.8584, lon: 2.2945, range: r, tilt: 0, heading: 0 }), range);
  const drag = async (button, shift) => {
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down({ button });
    await page.mouse.move(mid.x, mid.y - 100, { steps: 8 });
    await page.mouse.up({ button });
    if (shift) await page.keyboard.up('Shift');
  };
  for (const [name, range] of [['street', 800], ['city', 15_000], ['region', 120_000]]) {
    await at(range);
    await drag('right', false);
    const right = await tiltDeg();
    await at(range);
    await drag('left', true);
    const shift = await tiltDeg();
    await at(range);
    await canvas.focus();
    await page.keyboard.down('Shift');
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(600);
    await page.keyboard.up('KeyW');
    await page.keyboard.up('Shift');
    const keys = await tiltDeg();
    await at(range);
    await page.locator('.globe-tilt [data-usage="globe:3d"]').click();
    await page.waitForTimeout(100);
    const button = await tiltDeg();
    check(right > 25 && shift > 25 && keys > 10 && button > 50, `tilt at ${name} height: right drag ${right.toFixed(0)}°, Shift+drag ${shift.toFixed(0)}°, Shift+W ${keys.toFixed(0)}°, 3D button ${button.toFixed(0)}°`);
  }
  // Tilted at a city, wheeled out to space and back in: still tilted, never stuck straight down.
  await at(15_000);
  await drag('right', false);
  const before = await tiltDeg();
  await page.mouse.move(mid.x, mid.y);
  for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(200);
  const fromSpace = await shownDeg();
  for (let i = 0; i < 60 && (await page.evaluate(() => globalThis.__globeCamera.get().range)) > 15_000; i++) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(200);
  const back = await shownDeg();
  check(fromSpace < 1 && Math.abs(back - before) < 1, `zoomed out the view looks down (${fromSpace.toFixed(1)}°), back in the tilt returns (${back.toFixed(1)}° of ${before.toFixed(1)}°)`);
  await page.evaluate(() => globalThis.__globeCamera.set({ lat: 30, lon: 10, range: 18_000_000, tilt: 0, heading: 0 }));

  // A user types a place.
  const box = page.locator('.globe-goto input');
  await box.fill('31U DQ 48 11');
  await box.press('Enter');
  await page.waitForTimeout(4000);
  const cam = await page.evaluate(() => globalThis.__globeCamera.get());
  check(Math.abs(cam.lat - 48.84) < 0.1 && Math.abs(cam.lon - 2.3) < 0.15, `MGRS 31U DQ 48 11 flies to Paris (at ${cam.lat.toFixed(3)}, ${cam.lon.toFixed(3)})`);
  await settle();
  await page.screenshot({ path: join(out, '2-paris-map.png') });

  // Close, tilted: buildings.
  await page.evaluate(() => globalThis.__globeCamera.set({ lat: 48.8584, lon: 2.2945, range: 1800, tilt: 1.1, heading: 0.6 }));
  check(await settle(60_000), 'street-level tiles load');
  await page.screenshot({ path: join(out, '3-paris-buildings.png') });

  // Heat from a file of coordinates.
  await page.setInputFiles('aside input[type=file][accept*="geojson"]', {
    name: 'synthetic-places.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(syntheticCsv()),
  });
  await page.waitForFunction(() => document.body.innerText.includes('heat points from'), null, { timeout: 30_000 });
  await page.waitForTimeout(4000);
  const counts = await page.locator('aside').innerText();
  check(/heat points from 60[,.\u202f\u00a0]?000 rows/.test(counts), 'the heat file is read: honest counts shown');
  await settle();
  await page.screenshot({ path: join(out, '4-heat.png') });

  // The motion: space to a city, a turn at street level, a pan.
  const stats = await page.evaluate(async () => {
    const g = globalThis.__globeCamera;
    const log = globalThis.__globeFrames;
    log.work.length = 0;
    log.gap.length = 0;
    const frames = (n, fn) =>
      new Promise((res) => {
        let i = 0;
        const step = () => {
          fn(i / (n - 1));
          if (++i < n) requestAnimationFrame(step);
          else res();
        };
        requestAnimationFrame(step);
      });
    await frames(480, (k) => g.set({ lat: 30 + (48.8584 - 30) * k, lon: 10 + (2.2945 - 10) * k, range: Math.exp(Math.log(18_000_000) + (Math.log(2000) - Math.log(18_000_000)) * k), tilt: 0, heading: 0 }));
    await frames(360, (k) => g.set({ tilt: 1.15 * Math.min(1, k * 3), heading: k * Math.PI * 2 }));
    await frames(300, (k) => g.set({ lat: 48.8584 + 0.05 * k, lon: 2.2945 + 0.25 * k }));
    return { work: [...log.work], gap: [...log.gap].slice(1) };
  });
  const r = {
    frames: stats.work.length,
    workP50: pct(stats.work, 50),
    workP99: pct(stats.work, 99),
    workMax: Math.max(...stats.work),
    gapP50: pct(stats.gap, 50),
    gapP99: pct(stats.gap, 99),
    gapMax: Math.max(...stats.gap),
  };
  console.log(JSON.stringify(r));
  writeFileSync(join(out, 'frames.json'), JSON.stringify({ ...r, limits: LIMITS }, null, 2));
  check(r.frames > 900, `frames drawn during the motion (${r.frames})`);
  check(r.workP99 < LIMITS.workP99, `frame work p99 ${r.workP99.toFixed(2)} ms < ${LIMITS.workP99}`);
  check(r.workMax < LIMITS.workMax, `frame work max ${r.workMax.toFixed(2)} ms < ${LIMITS.workMax}`);
  check(r.gapP99 < LIMITS.gapP99, `time between frames p99 ${r.gapP99.toFixed(2)} ms < ${LIMITS.gapP99}`);
  const sharp = await settle(60_000);
  if (!sharp) console.log('state', JSON.stringify(await page.evaluate(() => globalThis.__globeCamera.state())));
  check(sharp, 'the view sharpens after the motion');
  await page.screenshot({ path: join(out, '5-after-motion.png') });
  // Tilted at street level with 3D buildings at High detail (the user's setting, 2026-12-20): a turn and a pan.
  await page.getByRole('button', { name: '3D buildings' }).click();
  await page.getByRole('button', { name: 'High' }).click();
  await page.evaluate(() => globalThis.__globeCamera.set({ lat: 48.8584, lon: 2.2945, range: 900, tilt: 1.15, heading: 0 }));
  // The heat off for this part, so the screenshot shows the buildings.
  await page.locator('.globe-panel').getByRole('button', { name: 'Hidden', exact: true }).first().click();
  const highLoaded = await settle(120_000);
  if (!highLoaded) console.log('state', JSON.stringify(await page.evaluate(() => globalThis.__globeCamera.state())));
  check(highLoaded, 'street-level buildings load at High');
  await page.screenshot({ path: join(out, '5b-buildings-high-tilted.png') });
  const tilted = await page.evaluate(async () => {
    const g = globalThis.__globeCamera;
    const log = globalThis.__globeFrames;
    log.work.length = 0;
    log.gap.length = 0;
    const frames = (n, fn) =>
      new Promise((res) => {
        let i = 0;
        const step = () => {
          fn(i / (n - 1));
          if (++i < n) requestAnimationFrame(step);
          else res();
        };
        requestAnimationFrame(step);
      });
    await frames(360, (k) => g.set({ tilt: 1.15 + 0.2 * Math.sin(k * Math.PI * 2), heading: k * Math.PI * 2 }));
    await frames(300, (k) => g.set({ lat: 48.8584 + 0.02 * k, lon: 2.2945 + 0.06 * k }));
    return { work: [...log.work], gap: [...log.gap].slice(1) };
  });
  const rt = { frames: tilted.work.length, workP50: pct(tilted.work, 50), workP99: pct(tilted.work, 99), workMax: Math.max(...tilted.work), gapP50: pct(tilted.gap, 50), gapP99: pct(tilted.gap, 99), gapMax: Math.max(...tilted.gap) };
  console.log('tilted buildings high', JSON.stringify(rt));
  writeFileSync(join(out, 'frames-tilted-high.json'), JSON.stringify({ ...rt, limits: LIMITS }, null, 2));
  check(rt.frames > 600, `frames drawn tilted with buildings at High (${rt.frames})`);
  check(rt.workP99 < LIMITS.workP99, `tilted, High: frame work p99 ${rt.workP99.toFixed(2)} ms < ${LIMITS.workP99}`);
  check(rt.workMax < LIMITS.workMax, `tilted, High: frame work max ${rt.workMax.toFixed(2)} ms < ${LIMITS.workMax}`);
  check(rt.gapP99 < LIMITS.gapP99, `tilted, High: time between frames p99 ${rt.gapP99.toFixed(2)} ms < ${LIMITS.gapP99}`);
  await page.getByRole('button', { name: 'Terrain' }).click();
  await page.getByRole('button', { name: 'Normal' }).click();
  await page.locator('.globe-panel').getByRole('button', { name: 'Spots', exact: true }).first().click();
  // Mountains in the terrain look, then the same with satellite pictures.
  await page.evaluate(() => globalThis.__globeCamera.set({ lat: 45.92, lon: 6.87, range: 9000, tilt: 1.2, heading: 2.6 }));
  check(await settle(60_000), 'mountain tiles load');
  const alps = await page.evaluate(() => globalThis.__globeCamera.state());
  console.log('alps', JSON.stringify(alps));
  check(alps.tiles > 0 && alps.triangles > 1000, `mountain tiles are drawn (${alps.tiles} tiles, ${alps.triangles} triangles)`);
  await page.screenshot({ path: join(out, '6-alps-terrain.png') });
  await page.getByLabel(/Satellite pictures/).check();
  const pictures = await settle(60_000);
  if (!pictures) console.log('state', JSON.stringify(await page.evaluate(() => globalThis.__globeCamera.state())));
  check(pictures, 'satellite tiles load');
  await page.screenshot({ path: join(out, '7-alps-imagery.png') });
  await page.getByLabel(/Satellite pictures/).uncheck();
  const readout = await page.locator('.globe-credits').innerText();
  check(/OpenStreetMap/.test(readout), 'the OpenStreetMap credit is on screen');
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} finally {
  await browser.close();
}
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
console.log('all passed');
