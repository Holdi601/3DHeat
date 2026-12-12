/**
 * Does the globe work for a first-time user, and does it keep its frames?
 *
 *   node tools/probe-globe.mjs [url] [outDir]
 *
 * Against a running dev server (default http://127.0.0.1:5273/). Opens the
 * Globe tab, waits for the earth, types a place (MGRS), loads a synthetic file
 * of coordinates as heat, then flies a scripted path - space to a city, a
 * tilted turn at street level, a pan - and measures every drawn frame. Tiles
 * stream from the public servers as for a user (docs/globe.md).
 *
 * Pass/fail (exit 1 on fail):
 *   - the globe draws, tiles arrive, the place is reached, the heat shows;
 *   - during the motion: frame work p99 under 12 ms and max under 40 ms (the
 *     globe's own CPU time per frame: tile choice, uploads, draw calls), and
 *     the time between frames p99 under 40 ms (allows the odd late vsync of a
 *     headless browser, never a stall).
 * Screenshots go to outDir (default H:/temp/globe) for a human look.
 *
 * Hold E:/projects/3DHeat-Data/work/gpu-bench.lock while it runs (agent rules).
 */
import { chromium } from 'playwright';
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

const browser = await chromium.launch({
  headless: true,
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
  await page.click('[data-usage="ws:globe"]');
  await page.waitForFunction(() => !!globalThis.__globeCamera, null, { timeout: 30_000 });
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
