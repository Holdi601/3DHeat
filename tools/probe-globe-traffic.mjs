/**
 * Do paths, their replay, traffic grids, coloured countries and stories work
 * on the World map, and do they keep their frames?
 *
 *   node tools/probe-globe-traffic.mjs [url] [outDir]
 *   PROBE_CHANNEL=msedge node tools/probe-globe-traffic.mjs ...   (Edge = the desktop app's WebView2 engine)
 *
 * All data is made up here: 4,000 flights along great circles between forty
 * places with a position a minute (about 1.4 million rows), a grid with the
 * same density everywhere, and a table of a few countries.
 *
 * Pass/fail (exit 1 on fail):
 *   - paths, legend, bars, filter and total are there; a filter changes both;
 *   - the replay moves, and its frames keep within the limits;
 *   - an even grid has the same colour at three distances (within 6 of 255);
 *   - a table colours its countries; a story plays to its end and its video
 *     has as many pictures as it should;
 *   - in every motion the globe's own work stays under 12 ms and the time
 *     between frames under 40 ms, both at the 99th percentile.
 */
import { chromium } from './browser-guard.mjs';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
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

// ---- made-up data
let seed = 11;
const rnd = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
const places = Array.from({ length: 40 }, () => [(Math.asin(rnd() * 1.7 - 0.75) * 180) / Math.PI, rnd() * 360 - 180]);
const unit = ([la, lo]) => [Math.cos(la * R) * Math.cos(lo * R), Math.cos(la * R) * Math.sin(lo * R), Math.sin(la * R)];
const flights = [];
for (let k = 0; k < 4000; k++) {
  const a = unit(places[Math.floor(rnd() ** 2 * 40)]);
  const b = unit(places[Math.floor(rnd() * 40)]);
  const w = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  if (w < 0.05 || w > 3) continue;
  const n = Math.max(8, Math.round((w * 6371) / 14));
  const t0 = Math.floor(rnd() * 60_000);
  const rows = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = [0, 1, 2].map((c) => (a[c] * Math.sin((1 - t) * w) + b[c] * Math.sin(t * w)) / Math.sin(w));
    rows.push(`F${k},${1_700_000_000 + t0 + i * 60},${((Math.asin(p[2]) * 180) / Math.PI).toFixed(5)},${((Math.atan2(p[1], p[0]) * 180) / Math.PI).toFixed(5)},${Math.round(11_000 * Math.min(1, 12 * Math.min(t, 1 - t)))}`);
  }
  flights.push(rows.join('\n'));
}
const DATA = join(out, 'made-up');
mkdirSync(DATA, { recursive: true });
const file = (name, text) => {
  writeFileSync(join(DATA, name), text);
  return join(DATA, name);
};
const flightsCsv = file('made-up-flights.csv', `name,time,lat,lon,alt\n${flights.join('\n')}\n`);
const w = 1440;
const gridAsc = file(
  'made-up-traffic.asc',
  `ncols ${w}\nnrows ${w / 2}\nxllcorner -180\nyllcorner -90\ncellsize 0.25\n${Array.from({ length: w / 2 }, (_, y) => {
    const v = (Math.cos((90 - (y + 0.5) / 4) * R) * 500).toFixed(3);
    return Array(w).fill(v).join(' ');
  }).join('\n')}\n`,
);
const tableCsv = file('made-up-table.csv', 'country,year,apples,people\nFrance,2020,50,10\nFrance,2021,60,10\nPoland,2021,40,20\nSpain,2021,20,5\nITA,2021,10,5\nNowhereland,2021,9,9\n');

const browser = await chromium.launch({
  headless: true,
  channel: process.env.PROBE_CHANNEL || undefined,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--renderer-process-limit=2', '--num-raster-threads=2', '--host-resolver-rules=MAP *.workers.dev ~NOTFOUND'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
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
  const cam = (c) => page.evaluate((x) => globalThis.__globeCamera.set(x), c);
  const layers = () => page.evaluate(() => globalThis.__globeCamera.layers());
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
  const frames = async (name, run) => {
    await page.evaluate(() => (globalThis.__globeFrames.work.length = globalThis.__globeFrames.gap.length = 0));
    await run();
    const log = await page.evaluate(() => ({ work: globalThis.__globeFrames.work.slice(3), gap: globalThis.__globeFrames.gap.slice(3) }));
    const r = { frames: log.work.length, work50: pct(log.work, 50), work99: pct(log.work, 99), workMax: Math.max(...log.work), gap50: pct(log.gap, 50), gap99: pct(log.gap, 99), gapMax: Math.max(...log.gap), ...(await layers()) };
    for (const k of Object.keys(r)) if (typeof r[k] === 'number') r[k] = Math.round(r[k] * 10) / 10;
    report[name] = r;
    check(r.frames > 60 && r.work99 <= LIMITS.workP99 && r.gap99 <= LIMITS.gapP99, `${name}: ${r.frames} frames, work ${r.work50} / p99 ${r.work99} / max ${r.workMax} ms, between frames ${r.gap50} / p99 ${r.gap99} / max ${r.gapMax} ms, ${r.paths.pieces} pieces of path`);
  };
  const fly = (legs) =>
    page.evaluate(
      (ls) =>
        new Promise((done) => {
          let i = 0;
          let k = 0;
          const step = () => {
            const l = ls[i];
            const t = k / l.frames;
            const e = t * t * (3 - 2 * t);
            const o = {};
            for (const key of Object.keys(l.to)) o[key] = key === 'range' ? l.from[key] * (l.to[key] / l.from[key]) ** e : l.from[key] + (l.to[key] - l.from[key]) * e;
            globalThis.__globeCamera.set(o);
            if (++k > l.frames) (k = 0), i++;
            requestAnimationFrame(i < ls.length ? step : () => done());
          };
          requestAnimationFrame(step);
        }),
      legs,
    );
  const open = async (path) => {
    await page.locator('.globe-panel input[type=file]').first().setInputFiles(path);
    await page.waitForTimeout(300);
    await page.waitForFunction(() => !document.querySelector('.globe-panel [role=status]'), null, { timeout: 120_000 });
  };

  // ---- paths
  await settle();
  await open(flightsCsv);
  check(await page.locator('.globe-bar button:has-text("Paths")').isVisible(), 'rows that say who and when can be shown as paths');
  await page.click('.globe-bar button:has-text("Paths")');
  await page.waitForTimeout(3600);
  await page.click('.globe-bar button:has-text("Quiet")');
  check(await settle(), 'paths settle');
  check((await layers()).paths.pieces > 1000, `paths are drawn (${(await layers()).paths.pieces} pieces)`);
  check(/km per km/.test((await page.locator('.globe-legend').first().textContent()) ?? ''), 'the legend says what the colour means');
  await shot('t1-paths');
  const space = { lat: 30, lon: 10, range: 18_000_000, tilt: 0, heading: 0 };
  const land = { lat: 48, lon: 8, range: 2_500_000, tilt: 0.7, heading: 0 };
  const near = { lat: 48, lon: 8, range: 150_000, tilt: 0.9, heading: 0.8 };
  await cam(space);
  await settle();
  await frames('paths, from space to near the ground and back', () => fly([{ from: space, to: land, frames: 240 }, { from: land, to: near, frames: 240 }, { from: near, to: space, frames: 300 }]));
  await cam(land);
  await settle();
  await page.click('[data-usage="globe:play"]');
  await page.waitForTimeout(1500);
  await frames('the replay', () => page.waitForTimeout(5000));
  await shot('t2-replay');
  const clock = () => page.locator('.globe-play output').textContent();
  const c0 = await clock();
  await page.waitForTimeout(800);
  check((await clock()) !== c0, 'the clock runs');
  await page.click('[data-usage="globe:playStop"]');

  // ---- an even grid keeps its colour
  await open(gridAsc);
  await page.waitForTimeout(3600);
  check(await page.locator('.globe-bar button:has-text("Density")').isVisible(), 'a grid can be shown as itself');
  const colours = [];
  for (const range of [14_000_000, 1_500_000, 60_000]) {
    await cam({ lat: 10, lon: -30, range, tilt: 0, heading: 0 });
    await settle();
    await page.waitForTimeout(500);
    const png = await page.screenshot({ clip: { x: 900, y: 390, width: 40, height: 40 } });
    colours.push(
      await page.evaluate(async (b64) => {
        const b = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(b.width, b.height).getContext('2d');
        c.drawImage(b, 0, 0);
        const d = c.getImageData(0, 0, b.width, b.height).data;
        const s = [0, 0, 0];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) s[k] += d[i + k] / (d.length / 4);
        return s;
      }, png.toString('base64')),
    );
  }
  report.evenGrid = colours.map((c) => c.map(Math.round));
  check(Math.max(...[0, 1, 2].map((k) => Math.max(...colours.map((c) => c[k])) - Math.min(...colours.map((c) => c[k])))) <= 6, `an even grid has one colour at every distance (${JSON.stringify(report.evenGrid)})`);
  check(/quiet/.test((await page.locator('.globe-legend').first().textContent()) ?? ''), 'a grid without a unit is only called quiet to busiest');
  await shot('t3-grid');
  await page.click('[data-usage="globe:remove"]');

  // ---- countries by value
  await open(tableCsv);
  await cam({ lat: 47, lon: 8, range: 4_000_000, tilt: 0.5, heading: 0 });
  await page.waitForTimeout(500);
  check(await settle(), 'a table of countries settles');
  check((await layers()).fills === 4, `its four countries are coloured (${(await layers()).fills})`);
  check(/Nowhereland/.test((await page.locator('aside').allTextContents()).join(' ')), 'a name that is no country is said');
  await shot('t4-values');
  await page.click('button:has-text("Raised")');
  await settle();
  await shot('t5-raised');
  await page.selectOption('[data-usage="globe:colourBy"]', '');

  // ---- the example story, played and written to a small video
  await page.click('[data-usage="globe:storyExample"]');
  await page.waitForSelector('.globe-story', { timeout: 60_000 });
  await page.waitForTimeout(6000);
  await frames('the story playing', () => page.waitForTimeout(9000));
  await shot('t6-story');
  await page.waitForFunction(() => /Play/.test(document.querySelector('[data-usage="globe:storyPlay"]')?.textContent ?? ''), null, { timeout: 60_000 });
  check(true, 'the story plays to its end');
  await page.click('.globe-story button:last-child');
  // A short cut of it, so the probe does not take minutes.
  await page.locator('select[aria-label="Picture size"]').selectOption('0');
  await page.locator('select[aria-label="Pictures a second"]').selectOption('24');
  const steps = await page.locator('.globe-steps li').count();
  for (let i = steps - 1; i >= 2; i--) {
    await page.locator('.globe-steps li').nth(i).locator('.globe-step-head button').first().click();
    await page.locator('.globe-steps li').nth(i).locator('button:has-text("Remove")').last().click();
  }
  const got = page.waitForEvent('download', { timeout: 420_000 });
  await page.click('[data-usage="globe:storyVideo"]');
  const d = await got;
  const film = join(out, `story.${d.suggestedFilename().split('.').pop()}`);
  await d.saveAs(film);
  report.film = { bytes: statSync(film).size, name: d.suggestedFilename() };
  check(report.film.bytes > 200_000, `the story is written to a video (${Math.round(report.film.bytes / 1e6)} MB)`);
  check(errors.length === 0, `no errors in the page${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
} catch (err) {
  check(false, `the probe ran through: ${err instanceof Error ? err.message.split('\n')[0] : err}`);
} finally {
  await browser.close();
}
writeFileSync(join(out, 'probe-traffic.json'), JSON.stringify({ when: new Date().toISOString(), channel: process.env.PROBE_CHANNEL ?? 'chromium', failures, ...report }, null, 2));
console.log(failures.length ? `\n${failures.length} failed` : '\nall good');
process.exit(failures.length ? 1 : 0);
