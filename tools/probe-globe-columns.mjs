/**
 * Do the World map's columns and countries work for a user, and do they keep
 * their frames?
 *
 *   node tools/probe-globe-columns.mjs [url] [outDir]
 *   PROBE_CHANNEL=msedge node tools/probe-globe-columns.mjs ...   (Edge = the desktop app's WebView2 engine)
 *
 * Against a running dev server or preview (default http://127.0.0.1:5273/).
 * Loads the people of the world as a user does (one button), switches spots
 * and columns, points at a column, shows and picks countries by mouse and by
 * name, checks the totals, then flies from space to a city while the columns
 * split, and turns over about a million visible columns made up on the spot.
 *
 * Pass/fail (exit 1 on fail):
 *   - the example loads; columns, borders, legend, read-out and totals are there and right;
 *   - picking a country changes the total to that country's and back;
 *   - a view at rest draws nothing (no frame after it has settled);
 *   - in every motion the globe's own work per frame stays under 12 ms at the
 *     99th percentile and the time between frames under 40 ms at the 99th
 *     percentile, also with a million columns in view.
 * Pictures go to outDir (default H:/temp/globe-columns) for a human look.
 *
 * Needs the network for the ground (as a user does) and a GPU; the counting
 * and drawing rules themselves are in the static tests (src/globe/*.test.ts).
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:5273/';
const out = process.argv[3] ?? 'H:/temp/globe-columns';
mkdirSync(out, { recursive: true });
const LIMITS = { workP99: 12, gapP99: 40 };
const R = Math.PI / 180;
const failures = [];
const report = {};
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};
const pct = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : NaN;
};

const browser = await chromium.launch({
  headless: true,
  channel: process.env.PROBE_CHANNEL || undefined,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.routeWebSocket(/./, () => {});
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_NAME_NOT_RESOLVED/.test(m.text())) errors.push(m.text());
  });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-usage="ws:globe"]', { timeout: 60_000 });
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.click('[data-usage="ws:globe"]');
  await page.waitForFunction(() => !!globalThis.__globeCamera, null, { timeout: 30_000 });

  const layers = () => page.evaluate(() => globalThis.__globeCamera.layers());
  const cam = (c) => page.evaluate((x) => globalThis.__globeCamera.set(x), c);
  const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
  const settle = async (ms = 45_000) => {
    const t0 = Date.now();
    await page.waitForTimeout(500);
    while (Date.now() - t0 < ms) {
      if (await page.evaluate(() => globalThis.__globeCamera.idle())) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };
  const digits = (s) => Number((s ?? '').replace(/[^0-9]/g, ''));
  const total = async () => digits(await page.locator('.globe-total-value').textContent());
  /** Runs a motion in the page, a step a frame, and measures every drawn frame. */
  const motion = async (name, legs) => {
    const log = await page.evaluate(
      (ls) =>
        new Promise((done) => {
          const f = globalThis.__globeFrames;
          f.work.length = f.gap.length = 0;
          let i = 0;
          let k = 0;
          const c = globalThis.__globeCamera;
          const step = () => {
            const l = ls[i];
            const t = k / l.frames;
            const e = t * t * (3 - 2 * t);
            const o = {};
            for (const key of Object.keys(l.to)) o[key] = key === 'range' ? l.from[key] * (l.to[key] / l.from[key]) ** e : l.from[key] + (l.to[key] - l.from[key]) * e;
            c.set(o);
            if (++k > l.frames) {
              k = 0;
              i++;
            }
            if (i < ls.length) requestAnimationFrame(step);
            else requestAnimationFrame(() => done({ work: f.work.slice(2), gap: f.gap.slice(2) }));
          };
          requestAnimationFrame(step);
        }),
      legs,
    );
    const r = { frames: log.work.length, work50: pct(log.work, 50), work99: pct(log.work, 99), workMax: Math.max(...log.work), gap50: pct(log.gap, 50), gap99: pct(log.gap, 99), gapMax: Math.max(...log.gap), ...(await layers()) };
    for (const k of Object.keys(r)) if (typeof r[k] === 'number') r[k] = Math.round(r[k] * 10) / 10;
    report[name] = r;
    check(r.work99 <= LIMITS.workP99 && r.gap99 <= LIMITS.gapP99, `${name}: ${r.frames} frames, work ${r.work50} / p99 ${r.work99} / max ${r.workMax} ms, between frames ${r.gap50} / p99 ${r.gap99} / max ${r.gapMax} ms, ${r.cells} columns drawn`);
    return r;
  };

  // ---- the example, spots and columns
  await settle();
  const t0 = Date.now();
  await page.click('[data-usage="globe:people"]');
  await page.waitForSelector('.globe-total-value', { timeout: 60_000 });
  report.exampleMs = Date.now() - t0;
  await page.waitForTimeout(3800);
  check(await settle(), 'the people of the world load and the view settles');
  const people = await total();
  check(people > 8.1e9 && people < 8.3e9, `everyone is counted (${people.toLocaleString('en')})`);
  check((await layers()).cells > 1000 && (await page.locator('.globe-legend').isVisible()), 'columns and their legend are there');
  await shot('p1-people');
  await page.click('.globe-bar .seg button:nth-child(1)');
  check(await settle(), 'spots show');
  await shot('p2-spots');
  await page.click('.globe-bar .seg button:nth-child(2)');

  // ---- countries: by mouse, by name, the total follows
  await page.click('[data-usage="globe:countries"]');
  await cam({ lat: 47, lon: 2.5, range: 3_200_000, tilt: 0, heading: 0 });
  check(await settle(), 'borders show');
  check((await layers()).segments > 1000, `borders are drawn (${(await layers()).segments} pieces)`);
  await page.evaluate(() => (globalThis.__globeFrames.work.length = 0));
  await page.waitForTimeout(1200);
  const idleFrames = await page.evaluate(() => globalThis.__globeFrames.work.length);
  check(idleFrames === 0, `a view at rest draws nothing (${idleFrames} frames in 1.2 s)`);
  const box = await page.locator('.globe-canvas').boundingBox();
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(mid.x, mid.y);
  // The place comes a moment after the value ("in a cell" says nothing yet).
  await page.waitForFunction(() => /France/.test(document.querySelector('.globe-hover')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => undefined);
  const said = await page.locator('.globe-hover').textContent().catch(() => '');
  check(/France/.test(said ?? '') && /cell/.test(said ?? ''), `the column under the pointer is read out (${said})`);
  await page.mouse.click(mid.x, mid.y);
  await page.waitForTimeout(900);
  const france = await total();
  check(france > 60e6 && france < 72e6, `a click on France counts France (${france.toLocaleString('en')})`);
  await page.fill('.globe-regions input', 'fin');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(4200);
  await settle();
  const both = await total();
  check(both - france > 5.3e6 && both - france < 5.8e6, `Finland by name adds Finland (${(both - france).toLocaleString('en')})`);
  await shot('p3-picked');
  await page.click('[data-usage="globe:everywhere"]');
  await page.waitForTimeout(700);
  check((await total()) === people, 'letting them go counts everyone again');
  await page.click('.globe-bar .seg:last-child button:nth-child(2)');

  // ---- motion
  const space = { lat: 30, lon: 10, range: 18_000_000, tilt: 0, heading: 0 };
  const europe = { lat: 48, lon: 8, range: 2_500_000, tilt: 50 * R, heading: 0 };
  const city = { lat: 48.85, lon: 2.35, range: 160_000, tilt: 62 * R, heading: 0.6 };
  await cam(space);
  await settle();
  await motion('space to a city and back, columns splitting and joining', [
    { from: space, to: europe, frames: 240 },
    { from: europe, to: city, frames: 240 },
    { from: city, to: { ...city, heading: 0.6 + 2 * Math.PI }, frames: 240 },
    { from: city, to: europe, frames: 200 },
    { from: europe, to: space, frames: 200 },
  ]);
  await cam(europe);
  check(await settle(), 'Europe settles');
  await shot('p4-europe-dark');

  // ---- a million columns in view
  await page.evaluate(async () => {
    let s = 7;
    const rnd = () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
    const parts = ['lat,lon,value\n'];
    for (let k = 0; k < 340; k++) {
      let t = '';
      for (let i = 0; i < 10_000; i++) t += `${((Math.asin(rnd() * 2 - 1) * 180) / Math.PI).toFixed(4)},${(rnd() * 360 - 180).toFixed(4)},${Math.floor(rnd() ** 6 * 1000)}\n`;
      parts.push(t);
      await new Promise((r) => setTimeout(r, 0));
    }
    const d = new DataTransfer();
    d.items.add(new File(parts, 'made-up.csv'));
    const input = document.querySelector('.globe-panel input[type=file]');
    input.files = d.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => /made-up/.test(document.querySelector('.globe-panel')?.textContent ?? '') && !document.querySelector('.globe-panel [role=status]'), null, { timeout: 120_000 });
  await page.evaluate(() => {
    const r = document.querySelector('[data-usage="globe:cell"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(r, '9');
    r.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(4000);
  check(await settle(90_000), '3.4 million rows settle as columns');
  const far = { lat: 20, lon: 20, range: 16_000_000, tilt: 0, heading: 0 };
  const near = { lat: 25, lon: 60, range: 5_000_000, tilt: 0.6, heading: 0.4 };
  await cam(far);
  await settle();
  const m = await motion('a million columns, turning and coming closer', [
    { from: far, to: { ...far, lon: 80 }, frames: 300 },
    { from: { ...far, lon: 80 }, to: near, frames: 300 },
    { from: near, to: { ...near, heading: 2.4 }, frames: 200 },
  ]);
  void m;
  await cam(far);
  await settle();
  const seen = (await layers()).cells;
  report.millionCells = seen;
  check(seen > 900_000, `about a million columns are in view at once (${seen.toLocaleString('en')})`);
  await shot('p5-million');
  check(errors.length === 0, `no errors in the page${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} catch (err) {
  check(false, `the probe ran through: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
} finally {
  await browser.close();
}
writeFileSync(join(out, 'probe-columns.json'), JSON.stringify({ when: new Date().toISOString(), channel: process.env.PROBE_CHANNEL ?? 'chromium', failures, ...report }, null, 2));
console.log(failures.length ? `\n${failures.length} failed` : '\nall good');
process.exit(failures.length ? 1 : 0);
